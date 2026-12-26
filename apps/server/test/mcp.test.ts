import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, test } from 'vitest';
import {
  assembleServer,
  createServerState,
  loadConfig,
  openAndMigrate,
  type McpScope,
} from '../src/index';
import { AUDIT_KEPT_MS, createAuditPrune, WRITES_PER_MINUTE } from '../src/mcp/audit';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('MileWage MCP server (/api/v1/mcp and /api/v1/mcp/tokens)', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'mw-mcp-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  async function boot(opts: { mcpOn?: boolean; now?: () => number; readOnly?: boolean } = {}) {
    const dir = makeDir();
    let clock = 1_765_000_000_000;
    const now = opts.now ?? (() => clock);
    const db = openAndMigrate(join(dir, 'milewage.db'));
    const env: Record<string, string> = {
      MILEWAGE_DATA_DIR: dir,
      MILEWAGE_CONFIG_DIR: join(dir, 'config'),
      MILEWAGE_BACKUP_DIR: join(dir, 'backups'),
      ...(opts.mcpOn === false ? { MILEWAGE_MODULE_MCP: '0' } : {}),
    };
    const config = loadConfig(env);
    const state = createServerState();
    const app = assembleServer({ db, config, env, now, state });
    await app.fastify.ready();

    const setup = await app.fastify.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: {
        username: 'owner',
        password: 'correct-horse-battery',
        country: 'CA',
        distance_unit: 'km',
        currency: 'CAD',
        timezone: 'America/Toronto',
      },
    });
    const cookie = setup.headers['set-cookie']!.toString().split(';')[0]!;
    const recoveryKey = (setup.json() as { recovery_key: string }).recovery_key;
    await app.fastify.inject({
      method: 'POST',
      url: '/api/v1/setup/confirm',
      headers: { cookie, host: 'localhost', origin: 'http://localhost' },
      payload: { last6: recoveryKey.slice(-6) },
    });

    if (opts.readOnly) {
      state.set('read_only', 'Maintenance test');
    }

    async function mintToken(
      scope: McpScope,
      name = `${scope}-token`,
      expiresInDays: 30 | 90 | 365 | null = 90,
    ) {
      const res = await app.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp/tokens',
        headers: { cookie, host: 'localhost', origin: 'http://localhost' },
        payload: { name, scope, expires_in_days: expiresInDays },
      });
      expect(res.statusCode).toBe(201);
      return res.json() as { id: number; token: string; scope: McpScope };
    }

    async function connectClient(token: string) {
      const fetchImpl: typeof fetch = async (input, init) => {
        const u = new URL(String(input));
        const headers: Record<string, string> = { host: u.host };
        new Headers(init?.headers).forEach((v, k) => {
          headers[k] = v;
        });
        const res = await app.fastify.inject({
          method: (init?.method ?? 'POST') as 'GET' | 'POST' | 'DELETE',
          url: u.pathname + u.search,
          headers,
          payload: init?.body ? String(init.body) : undefined,
        });
        const resHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) resHeaders.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        }
        return new Response(res.rawPayload, { status: res.statusCode, headers: resHeaders });
      };
      const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/v1/mcp'), {
        fetch: fetchImpl,
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      const client = new Client({ name: 'test-ai', version: '1.0.0' });
      await client.connect(transport);
      return { client, transport };
    }

    return {
      dir,
      db,
      state,
      fastify: app.fastify,
      cookie,
      advance: (ms: number) => {
        clock += ms;
      },
      mintToken,
      connectClient,
      close: async () => {
        await app.fastify.close();
        db.close();
      },
    };
  }

  test('module off returns 404 on /api/v1/mcp and /api/v1/mcp/tokens', async () => {
    const h = await boot({ mcpOn: false });
    try {
      const r1 = await h.fastify.inject({ method: 'POST', url: '/api/v1/mcp', payload: {} });
      const r2 = await h.fastify.inject({
        method: 'GET',
        url: '/api/v1/mcp/tokens',
        headers: { cookie: h.cookie },
      });
      expect(r1.statusCode).toBe(404);
      expect(r2.statusCode).toBe(404);
    } finally {
      await h.close();
    }
  });

  test('token auth, Origin rebinding defense, secret rotation, revocation, expiry, and 20-token cap', async () => {
    const h = await boot();
    try {
      // Missing / wrong token -> 401 with WWW-Authenticate.
      const unauth = await h.fastify.inject({ method: 'POST', url: '/api/v1/mcp', payload: {} });
      expect(unauth.statusCode).toBe(401);
      expect(unauth.headers['www-authenticate']).toContain('Bearer');

      const { id, token } = await h.mintToken('read', 'Test Reader', 30);

      // Foreign Origin -> 403 origin_mismatch.
      const badOrigin = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: {
          host: 'localhost',
          origin: 'https://evil.example',
          authorization: `Bearer ${token}`,
        },
        payload: {},
      });
      expect(badOrigin.statusCode).toBe(403);

      // An mwa_ token cannot call REST endpoints directly.
      const directRest = await h.fastify.inject({
        method: 'GET',
        url: '/api/v1/settings',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(directRest.statusCode).toBe(401);

      // Rotate secret: old token fails immediately, new token connects.
      const rotated = await h.fastify.inject({
        method: 'POST',
        url: `/api/v1/mcp/tokens/${id}/replace`,
        headers: { cookie: h.cookie, host: 'localhost', origin: 'http://localhost' },
      });
      expect(rotated.statusCode).toBe(200);
      const nextToken = (rotated.json() as { token: string }).token;
      expect(nextToken).not.toBe(token);

      const oldTry = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: { host: 'localhost', authorization: `Bearer ${token}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
      expect(oldTry.statusCode).toBe(401);

      const { client } = await h.connectClient(nextToken);
      const listed = await client.listTools();
      expect(listed.tools.length).toBeGreaterThan(0);
      await client.close();

      // Revoke token -> immediate 401.
      const del = await h.fastify.inject({
        method: 'DELETE',
        url: `/api/v1/mcp/tokens/${id}`,
        headers: { cookie: h.cookie, host: 'localhost', origin: 'http://localhost' },
      });
      expect(del.statusCode).toBe(204);
      const revokedTry = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: { host: 'localhost', authorization: `Bearer ${nextToken}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
      expect(revokedTry.statusCode).toBe(401);

      // 20 live token limit (checked before advancing past the 30-day web session window).
      const exp = await h.mintToken('read', 'Expiring', 30);
      for (let i = 0; i < 19; i++) await h.mintToken('read', `T-${i}`, null);
      const overCap = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp/tokens',
        headers: { cookie: h.cookie, host: 'localhost', origin: 'http://localhost' },
        payload: { name: 'T-21', scope: 'read', expires_in_days: null },
      });
      expect(overCap.statusCode).toBe(422);

      // Expiry check: advance 31 days -> the 30-day token returns 401.
      h.advance(31 * 24 * 60 * 60 * 1000);
      const expiredTry = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: { host: 'localhost', authorization: `Bearer ${exp.token}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
      expect(expiredTry.statusCode).toBe(401);
    } finally {
      await h.close();
    }
  });

  test('scope hierarchy (read < write < admin), insufficient_scope 403, and hard security blocklist', async () => {
    const h = await boot();
    try {
      const readTok = await h.mintToken('read');
      const writeTok = await h.mintToken('write');
      const adminTok = await h.mintToken('admin');

      const rClient = await h.connectClient(readTok.token);
      const wClient = await h.connectClient(writeTok.token);
      const aClient = await h.connectClient(adminTok.token);

      const rTools = (await rClient.client.listTools()).tools.map((t) => t.name);
      const wTools = (await wClient.client.listTools()).tools.map((t) => t.name);
      const aTools = (await aClient.client.listTools()).tools.map((t) => t.name);

      expect(rTools).toHaveLength(12); // 10 read domain tools + inspect_api + call_api
      expect(rTools).not.toContain('manage_expense');
      expect(wTools).toContain('manage_expense');
      expect(wTools).not.toContain('delete_shift_or_trip');
      expect(aTools).toHaveLength(29);
      expect(aTools).toContain('delete_shift_or_trip');
      expect(aTools).toContain('update_settings');

      // Read token attempting a write tool directly gets 403 insufficient_scope.
      const forbiddenWrite = await h.fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp',
        headers: { host: 'localhost', authorization: `Bearer ${readTok.token}` },
        payload: {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'manage_expense', arguments: { action: 'create' } },
        },
      });
      expect(forbiddenWrite.statusCode).toBe(403);
      expect(forbiddenWrite.headers['www-authenticate']).toContain('scope="write"');

      // Read token attempting POST through call_api is refused as ToolProblem (isError: true).
      const rawWriteOnRead = await rClient.client.callTool({
        name: 'call_api',
        arguments: { method: 'POST', path: '/vehicles', body: { name: 'Car', kind: 'car' } },
      });
      expect(rawWriteOnRead.isError).toBe(true);

      // Even an ADMIN token is strictly blocked from passwords, recovery keys, setup/restore, and MCP tokens!
      for (const blockedPath of [
        '/auth/password',
        '/auth/reset-password',
        '/setup',
        '/setup/restore',
        '/backups/recovery-key',
        '/mcp/tokens',
        '/telemetry/batch',
        '/pairing/redeem',
      ]) {
        const res = await aClient.client.callTool({
          name: 'call_api',
          arguments: { method: 'POST', path: blockedPath, body: {} },
        });
        expect(res.isError, `expected ${blockedPath} to be blocked`).toBe(true);
      }

      await rClient.client.close();
      await wClient.client.close();
      await aClient.client.close();
    } finally {
      await h.close();
    }
  });

  test('end-to-end AI workflow across vehicles, missed shifts, trips, earnings, platforms, expenses, receipts, odometer, rates, tax, exports, settings, prompts, and audit', async () => {
    const h = await boot();
    try {
      const adminTok = await h.mintToken('admin', 'Full Assistant');
      const { client } = await h.connectClient(adminTok.token);

      const call = async <T = Record<string, unknown>>(
        name: string,
        args: Record<string, unknown> = {},
      ): Promise<T> => {
        const res = await client.callTool({ name, arguments: args });
        expect(res.isError, `${name} failed: ${JSON.stringify(res.content)}`).toBeFalsy();
        return (res.structuredContent as { result: T }).result;
      };

      // Prompts list & get.
      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name)).toEqual([
        'weekly-review',
        'tax-checkup',
        'log-work',
      ]);
      const promptMsg = await client.getPrompt({
        name: 'weekly-review',
        arguments: { from: '2025-12-01', to: '2025-12-07' },
      });
      expect(promptMsg.messages[0]?.content.type).toBe('text');

      // 1. Orientation context.
      const ctx = await call<{ currency: string; distance_unit: string }>('get_context');
      expect(ctx.currency).toBe('CAD');
      expect(ctx.distance_unit).toBe('km');

      // 2. Create vehicle & year-start odometer reading (in km -> stored as metres).
      const vehicle = await call<{ id: number }>('manage_vehicle', {
        action: 'create',
        name: 'Prius',
        kind: 'car',
        power: 'hybrid',
        ownership: 'owned',
      });
      const odo = await call<{ id: number; reading_m: number }>('manage_odometer', {
        action: 'create_year_reading',
        vehicle_id: vehicle.id,
        kind: 'year_start',
        reading: 42500.5,
        recorded_at: '2025-01-01T08:00',
      });
      expect(odo.reading_m).toBe(42_500_500);

      // 3. Log a missed shift with 38.4 km active distance, then add a 4.6 km deadhead manual trip.
      const missed = await call<{ shift: { id: number; total_m: number } }>('manage_shift', {
        action: 'create_missed',
        vehicle_id: vehicle.id,
        started_at: '2025-12-05T17:00',
        ended_at: '2025-12-05T21:00',
        distance: 38.4,
        purpose: 'Evening dinner rush',
        notes: 'Logged via MCP',
      });
      const shiftId = missed.shift.id;
      expect(missed.shift.total_m).toBe(38_400);

      const addedTrip = await call<{ trip: { id: number }; shift: { total_m: number } }>(
        'manage_trips_and_stops',
        {
          action: 'add_manual_trip',
          shift: shiftId,
          kind: 'deadhead',
          started_at: '2025-12-05T20:30',
          ended_at: '2025-12-05T20:55',
          distance: 4.6,
          purpose: 'Drive home toward zone',
        },
      );
      expect(addedTrip.shift.total_m).toBe(43_000);

      // 4. Custom platform + shift earnings entries.
      await call('manage_platform', {
        slug: 'local_courier',
        label: 'Local Courier',
        color: '#2563eb',
        active: true,
      });
      await call('manage_earnings', {
        action: 'add_entry',
        shift: shiftId,
        platform: 'local_courier',
        type: 'fare',
        amount_cents: 8200,
      });
      await call('manage_earnings', {
        action: 'add_entry',
        shift: shiftId,
        platform: 'local_courier',
        type: 'tip',
        amount_cents: 1850,
      });

      // Hydrated shift read & summary with daily series.
      const fullShift = await call<{
        shift: { total_m: number };
        trips: unknown[];
      }>('read_shifts', { action: 'get', shift: shiftId });
      expect(fullShift.shift.total_m).toBe(43_000);
      expect(fullShift.trips).toHaveLength(2);

      const summary = await call<{
        summary: { earnings_cents: number; total_m: number };
        series: { buckets: unknown[] };
      }>('get_summary', {
        from: '2025-12-01',
        to: '2025-12-07',
        series_by: 'day',
      });
      expect(summary.summary.earnings_cents).toBe(10_050);
      expect(summary.summary.total_m).toBe(43_000);
      expect(summary.series.buckets.length).toBe(7);

      // 5. Expense + PNG receipt upload + receipt read.
      const expense = await call<{ id: number }>('manage_expense', {
        action: 'create',
        spent_on: '2025-12-05',
        category: 'parking',
        amount_cents: 650,
        merchant: 'Green P',
        shift_id: shiftId,
        vehicle_id: vehicle.id,
      });
      await call('attach_receipt', {
        expense_id: expense.id,
        mime_type: 'image/png',
        base64_data: TINY_PNG_BASE64,
      });
      const rec = await call<{ mime_type: string; bytes: number }>('read_receipt', {
        expense_id: expense.id,
      });
      expect(rec.mime_type).toBe('image/png');
      expect(rec.bytes).toBeGreaterThan(0);

      // 6. Own two-step mileage rate + settings switch + tax jar + exports.
      const ownRate = await call<{ id: number }>('manage_own_mileage_rate', {
        action: 'create',
        effective_from: '2025-01-01',
        cents_per_unit: 72,
        unit: 'km',
        threshold_units: 5000,
        cents_per_unit_after: 66,
      });
      expect(ownRate.id).toBeGreaterThan(0);

      await call('update_settings', { display_name: 'Raj', region: 'ON' });
      await call('manage_tax', {
        action: 'add_jar_entry',
        year: 2025,
        amount_cents: 2500,
        entered_on: '2025-12-05',
        note: 'Weekly set-aside',
      });
      const tax = await call<{ jar: { balance_cents: number } }>('read_tax', { year: 2025 });
      expect(tax.jar.balance_cents).toBe(2500);

      const csv = await call<{ content: string }>('export_report', {
        exporter: 'csv',
        from: '2025-12-01',
        to: '2025-12-07',
      });
      expect(csv.content).toContain('2025-12-05');

      // 7. OpenAPI inspection & audit log verification.
      const apiSearch = await call<{ count: number }>('inspect_api', { search: 'odometer' });
      expect(apiSearch.count).toBeGreaterThan(0);

      const auditRows = await call<Array<{ tool: string; outcome: string }>>('inspect_system', {
        target: 'mcp_audit',
      });
      expect(auditRows.length).toBeGreaterThanOrEqual(8);
      expect(auditRows.some((a) => a.tool === 'attach_receipt' && a.outcome === 'ok')).toBe(true);

      // 8. Delete manual trip cleanly.
      await call('delete_shift_or_trip', {
        action: 'delete_manual_trip',
        trip_id: addedTrip.trip.id,
      });

      await client.close();
    } finally {
      await h.close();
    }
  });

  test('read-only server mode lets read tools run while write tools return read_only_mode errors; write rate limit and 1-year audit prune work', async () => {
    const h = await boot();
    try {
      const roTok = await h.mintToken('admin');
      h.state.set('read_only', 'Maintenance window');
      const { client: roClient } = await h.connectClient(roTok.token);
      const readRes = await roClient.callTool({ name: 'get_context', arguments: {} });
      expect(readRes.isError).toBeFalsy();
      const writeRes = await roClient.callTool({
        name: 'update_settings',
        arguments: { display_name: 'Blocked in RO' },
      });
      expect(writeRes.isError).toBe(true);
      expect(JSON.stringify(writeRes.content)).toContain('read-only mode');
      await roClient.close();
    } finally {
      await h.close();
    }

    const h2 = await boot();
    try {
      const adminTok = await h2.mintToken('admin');
      const { client } = await h2.connectClient(adminTok.token);

      // Hit the per-minute mutation cap (WRITES_PER_MINUTE = 60).
      for (let i = 0; i < WRITES_PER_MINUTE; i++) {
        const r = await client.callTool({
          name: 'update_settings',
          arguments: { display_name: `Driver ${i}` },
        });
        expect(r.isError).toBeFalsy();
      }
      const capped = await client.callTool({
        name: 'update_settings',
        arguments: { display_name: 'Too many' },
      });
      expect(capped.isError).toBe(true);

      // Old audit rows (> 365 days) are pruned while recent ones stay.
      h2.db
        .prepare(
          "INSERT INTO mcp_audit (user_id, token_id, at, tool, scope, outcome, target, args) VALUES (1, ?, ?, 'old_tool', 'write', 'ok', null, '{}')",
        )
        .run(adminTok.id, 1_765_000_000_000 - AUDIT_KEPT_MS - 1000);
      const pruner = createAuditPrune(h2.db, () => 1_765_000_000_000);
      expect(pruner.prune()).toBe(1);

      await client.close();
    } finally {
      await h2.close();
    }
  });
});
