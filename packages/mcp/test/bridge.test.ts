import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test } from 'vitest';
import { assembleServer, loadConfig, openAndMigrate } from '../../../apps/server/src/index';
import { detectReceiptMime, forwardMcpMessage, resolveMcpEndpoint, runStdioBridge } from '../src';

// Minimal valid 1x1 PNG (67 bytes) for receipt upload testing.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('@milewage/mcp stdio-to-HTTP bridge', () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'mw-mcp-bridge-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  test('resolves base server URLs and detects receipt MIME types', () => {
    expect(resolveMcpEndpoint('https://box.tail1234.ts.net')).toBe(
      'https://box.tail1234.ts.net/api/v1/mcp',
    );
    expect(resolveMcpEndpoint('http://127.0.0.1:8080/api/v1/mcp')).toBe(
      'http://127.0.0.1:8080/api/v1/mcp',
    );
    expect(detectReceiptMime(TINY_PNG, 'receipt.bin')).toBe('image/png');
    expect(detectReceiptMime(Buffer.from('%PDF-1.7 test'), 'x.bin')).toBe('application/pdf');
  });

  test('bridges stdio JSON-RPC, uploads local receipt file_path, and saves PDF/CSV exports to save_to_path without base64 bloat', async () => {
    const dir = tempDir();
    const db = openAndMigrate(join(dir, 'milewage.db'));
    const config = loadConfig({
      MILEWAGE_DATA_DIR: dir,
      MILEWAGE_CONFIG_DIR: join(dir, 'config'),
      MILEWAGE_BACKUP_DIR: join(dir, 'backups'),
    });
    const { fastify } = assembleServer({ db, config, now: () => 1_765_000_000_000 });
    await fastify.ready();

    try {
      // 1. Setup owner account and confirm recovery key.
      const setup = await fastify.inject({
        method: 'POST',
        url: '/api/v1/setup',
        payload: {
          username: 'driver',
          password: 'correct-horse-battery',
          country: 'CA',
          distance_unit: 'km',
          currency: 'CAD',
          timezone: 'America/Toronto',
        },
      });
      expect(setup.statusCode).toBe(201);
      const cookie = setup.headers['set-cookie']!.toString().split(';')[0]!;
      const recoveryKey = (setup.json() as { recovery_key: string }).recovery_key;
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/setup/confirm',
        headers: { cookie, host: 'localhost', origin: 'http://localhost' },
        payload: { last6: recoveryKey.slice(-6) },
      });

      // 2. Create a write/admin MCP token via web session.
      const createdToken = await fastify.inject({
        method: 'POST',
        url: '/api/v1/mcp/tokens',
        headers: { cookie, host: 'localhost', origin: 'http://localhost' },
        payload: { name: 'Local CLI', scope: 'admin', expires_in_days: 90 },
      });
      expect(createdToken.statusCode).toBe(201);
      const token = (createdToken.json() as { token: string }).token;

      // Custom fetch routed directly through fastify.inject.
      const fetchImpl: typeof fetch = async (input, init) => {
        const u = new URL(String(input));
        const headers: Record<string, string> = { host: u.host };
        new Headers(init?.headers).forEach((v, k) => {
          headers[k] = v;
        });
        const res = await fastify.inject({
          method: (init?.method ?? 'POST') as 'POST',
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

      // 3. Create an expense over forwardMcpMessage.
      const [expReply] = await forwardMcpMessage(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'manage_expense',
            arguments: {
              action: 'create',
              spent_on: '2025-12-06',
              category: 'fuel',
              amount_cents: 5420,
              merchant: 'Esso',
            },
          },
        },
        { url: 'http://localhost', token, fetchImpl },
      );
      expect(expReply?.result?.isError).toBeUndefined();
      const expenseId = (expReply?.result?.structuredContent?.result as { id: number }).id;
      expect(expenseId).toBeGreaterThan(0);

      // 4. Write a local PNG file and attach it using `file_path` (no base64 sent by the AI!).
      const localPng = join(dir, 'esso-receipt.png');
      writeFileSync(localPng, TINY_PNG);
      const [attachReply] = await forwardMcpMessage(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'attach_receipt',
            arguments: { expense_id: expenseId, file_path: localPng },
          },
        },
        { url: 'http://localhost', token, fetchImpl },
      );
      expect(attachReply?.result?.isError).toBeUndefined();
      expect((attachReply?.result?.structuredContent?.result as { mime: string }).mime).toBe(
        'image/png',
      );

      // 5. Download receipt via `save_to_path` and verify base64_data is stripped from output.
      const savedReceipt = join(dir, 'out', 'downloaded.png');
      const [readReceiptReply] = await forwardMcpMessage(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'read_receipt',
            arguments: { expense_id: expenseId, save_to_path: savedReceipt },
          },
        },
        { url: 'http://localhost', token, fetchImpl },
      );
      const readInner = readReceiptReply?.result?.structuredContent?.result as Record<
        string,
        unknown
      >;
      expect(readInner.base64_data).toBeUndefined();
      expect(readInner.saved_to_path).toBe(savedReceipt);
      expect(readFileSync(savedReceipt).subarray(0, 8)).toEqual(TINY_PNG.subarray(0, 8));

      // 6. Export accountant PDF via `runStdioBridge` stream with `save_to_path`.
      const savedPdf = join(dir, 'out', 'report-2025.pdf');
      const input = new PassThrough();
      const output = new PassThrough();
      let stdoutText = '';
      output.on('data', (chunk: Buffer) => {
        stdoutText += chunk.toString('utf8');
      });
      input.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'export_report',
            arguments: { exporter: 'pdf', year: 2025, save_to_path: savedPdf },
          },
        }) + '\n',
      );
      await runStdioBridge({ url: 'http://localhost', token, fetchImpl }, { input, output });
      const pdfReply = JSON.parse(stdoutText.trim()) as {
        result: { structuredContent: { result: Record<string, unknown> } };
      };
      expect(pdfReply.result.structuredContent.result.base64_data).toBeUndefined();
      expect(pdfReply.result.structuredContent.result.saved_to_path).toBe(savedPdf);
      expect(readFileSync(savedPdf).subarray(0, 5).toString('ascii')).toBe('%PDF-');
    } finally {
      await fastify.close();
      db.close();
    }
  });
});
