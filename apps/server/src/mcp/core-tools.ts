import { z } from 'zod';
import operationsJson from '@milewage/shared/generated/operations.json';
import schemasJson from '@milewage/shared/generated/schemas.json';
import { localDate } from '../time';
import {
  formatLocalIso,
  minorDigits,
  ok,
  query,
  ToolProblem,
  zDay,
  zPlatformSlug,
  type HttpMethod,
  type ToolSpec,
} from './helpers';
import { cleanApiPath, hasScope, isBlockedApiPath, requiredScopeForApiCall } from './security';

interface GeneratedOp {
  operationId: string;
  method: string;
  path: string;
  module: string;
  tags: string[];
  summary: string;
  parameters: unknown[];
  requestBody: unknown;
}

const OPERATIONS = operationsJson as GeneratedOp[];
const SCHEMAS = (schemasJson as { $defs?: Record<string, unknown> }).$defs ?? {};

export const coreTools: ToolSpec[] = [
  {
    name: 'get_context',
    title: 'Driver profile, units, and active context',
    description:
      'Call this first. Returns the driver’s profile, today’s date and local clock time, timezone, currency (with minor-unit digits), distance unit (km/mi), active module flags, vehicles, platforms, expense categories, own mileage rates, any currently running shift, and due recurring expenses.',
    scope: 'read',
    input: z.object({}),
    async run(_args, ctx) {
      const s = await ctx.settings();
      const tz = String(s.timezone ?? 'UTC');
      const currency = String(s.currency ?? 'CAD').toUpperCase();
      const [vehicles, platforms, categories, ownRates, activeShifts, dueExpenses] =
        await Promise.all([
          ok(ctx.api('GET', '/vehicles?include_archived=true')),
          ctx.on('platforms') ? ok(ctx.api('GET', '/platforms')) : null,
          ctx.on('expenses') ? ok(ctx.api('GET', '/expenses/categories')) : null,
          ok(ctx.api('GET', '/own-mileage-rates')),
          ok<{ items: unknown[] }>(ctx.api('GET', '/shifts?status=active&limit=5')),
          ctx.on('expenses') ? ok<unknown[]>(ctx.api('GET', '/expenses/due')) : null,
        ]);
      return {
        today: localDate(ctx.now(), tz),
        local_now: formatLocalIso(ctx.now(), tz),
        display_name: s.display_name,
        country: s.country,
        region: s.region,
        currency,
        minor_digits: minorDigits(currency),
        distance_unit: s.distance_unit,
        timezone: tz,
        week_start: s.week_start,
        time_format: s.time_format,
        default_vehicle_id: s.default_vehicle_id,
        stops_enabled: s.stops_enabled,
        mileage_rate: s.mileage_rate,
        use_own_mileage_rate: s.use_own_mileage_rate,
        own_mileage_rate_today: s.own_mileage_rate,
        own_mileage_rates: ownRates,
        work_kinds: s.work_kinds,
        modules: s.modules,
        active_shift: activeShifts.items[0] ?? null,
        due_recurring_expenses: dueExpenses,
        vehicles,
        platforms,
        expense_categories: categories,
      };
    },
  },
  {
    name: 'get_summary',
    title: 'Period summary and daily/monthly series',
    description:
      'Returns aggregated shift count, hours, earnings, tips, total/business/active/deadhead/personal distance, mileage deduction, and effective hourly pay for a date range (default: current month). Set `series_by` ("day" or "month") to also include bucketed chart/trend series.',
    scope: 'read',
    input: z.object({
      from: zDay.optional(),
      to: zDay.optional(),
      platform: zPlatformSlug.optional(),
      series_by: z
        .enum(['day', 'month'])
        .optional()
        .describe('Include daily (up to 366 days) or monthly (up to 2 years) time-series buckets.'),
    }),
    async run(a, ctx) {
      const summary = await ok(ctx.api('GET', `/summary${query(a, ['from', 'to', 'platform'])}`));
      if (!a.series_by) return { summary };
      const tz = String((await ctx.settings()).timezone ?? 'UTC');
      const today = localDate(ctx.now(), tz);
      const from = (a.from as string | undefined) ?? `${today.slice(0, 7)}-01`;
      const to = (a.to as string | undefined) ?? today;
      const series = await ok(
        ctx.api(
          'GET',
          `/summary/series${query({ from, to, bucket: a.series_by }, ['from', 'to', 'bucket'])}`,
        ),
      );
      return { summary, series };
    },
  },
  {
    name: 'inspect_api',
    title: 'Inspect MileWage OpenAPI routes and schemas',
    description:
      'Searches or inspects MileWage’s live OpenAPI 3.1 contract (operations, parameters, request bodies, and JSON Schemas). Use before calling `call_api` for low-level or newly added endpoints.',
    scope: 'read',
    input: z.object({
      search: z
        .string()
        .max(100)
        .optional()
        .describe('Substring filter matching path, operationId, tag, or summary.'),
      operation_id: z
        .string()
        .max(80)
        .optional()
        .describe('Exact operationId to return full parameter and requestBody schemas for.'),
      tag: z.string().max(40).optional().describe('Filter by OpenAPI tag (e.g. shifts, tax).'),
      schema_name: z
        .string()
        .max(80)
        .optional()
        .describe('Component schema name from $defs (e.g. Shift, Expense, TaxYear).'),
    }),
    async run(a, ctx) {
      const allowed = OPERATIONS.filter(
        (op) =>
          !isBlockedApiPath(op.path) &&
          (op.module === 'core' || op.module === 'backup' || ctx.on(op.module)),
      );
      if (a.schema_name) {
        const name = String(a.schema_name);
        const schema = SCHEMAS[name];
        if (!schema) {
          return {
            found: false,
            available_schemas: Object.keys(SCHEMAS).sort(),
          };
        }
        return { found: true, schema_name: name, schema };
      }
      if (a.operation_id) {
        const op = allowed.find((o) => o.operationId === a.operation_id);
        if (!op) throw new ToolProblem(`No accessible operation "${String(a.operation_id)}".`);
        return {
          ...op,
          required_scope: requiredScopeForApiCall(op.method, op.path),
        };
      }
      const q = String(a.search ?? '').toLowerCase();
      const tag = a.tag ? String(a.tag).toLowerCase() : null;
      const matches = allowed
        .filter((op) => !tag || op.tags.some((t) => t.toLowerCase() === tag))
        .filter(
          (op) =>
            !q ||
            op.path.toLowerCase().includes(q) ||
            op.operationId.toLowerCase().includes(q) ||
            op.summary.toLowerCase().includes(q) ||
            op.tags.some((t) => t.toLowerCase().includes(q)),
        )
        .map((op) => ({
          operationId: op.operationId,
          method: op.method,
          path: op.path,
          module: op.module,
          tags: op.tags,
          required_scope: requiredScopeForApiCall(op.method, op.path),
          summary: op.summary,
        }));
      return {
        count: matches.length,
        operations: matches,
        available_schemas: q ? undefined : Object.keys(SCHEMAS).sort(),
      };
    },
  },
  {
    name: 'call_api',
    title: 'Call any allowed MileWage REST endpoint',
    description:
      'Direct OpenAPI escape hatch for `/api/v1/*`. Respects token scopes (`read` allows GET/HEAD; `write` allows non-admin POST/PUT/PATCH; `admin` allows DELETE and system/settings routes) and blocks credentials, recovery keys, setup/restore, and MCP token routes.',
    scope: 'read',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    isMutation: (a) => !['GET', 'HEAD'].includes(String(a.method ?? 'GET').toUpperCase()),
    input: z.object({
      method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z
        .string()
        .min(1)
        .max(300)
        .describe('Path under /api/v1, e.g. "/shifts" or "/tax/2026".'),
      query: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe('Optional query parameters.'),
      body: z.record(z.string(), z.unknown()).optional().describe('Optional JSON request body.'),
      include_base64: z
        .boolean()
        .optional()
        .describe('For binary downloads (PDF, receipts), include base64 bytes in the response.'),
    }),
    target: (_r, a) => `${String(a.method)} ${String(a.path)}`,
    say: async (_r, _ctx, a) => `Executed ${String(a.method)} ${String(a.path)}.`,
    async run(a, ctx) {
      const method = String(a.method).toUpperCase() as HttpMethod;
      const cleaned = cleanApiPath(String(a.path));
      if (!cleaned) throw new ToolProblem('Invalid API path.', 'Validation failed');
      if (isBlockedApiPath(cleaned.pathname)) {
        throw new ToolProblem(
          `Path "${cleaned.pathname}" is restricted to human browser/CLI access for security.`,
          'Forbidden',
        );
      }
      const needed = requiredScopeForApiCall(method, cleaned.pathname);
      if (!hasScope(ctx.scope, needed)) {
        throw new ToolProblem(
          `${method} ${cleaned.pathname} requires "${needed}" token scope (current token scope is "${ctx.scope}").`,
          'Insufficient scope',
        );
      }
      let fullPath = cleaned.full;
      if (a.query && typeof a.query === 'object') {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(a.query as Record<string, unknown>)) {
          if (v !== undefined && v !== null) qs.set(k, String(v));
        }
        const extra = qs.toString();
        if (extra) fullPath += (fullPath.includes('?') ? '&' : '?') + extra;
      }
      const res = await ctx.api(method, fullPath, a.body as object | undefined);
      if (res.status >= 400) await ok(Promise.resolve(res));
      const isJson = res.contentType.includes('json');
      const isText =
        isJson ||
        res.contentType.startsWith('text/') ||
        res.contentType.includes('csv') ||
        res.contentType.includes('xml');
      return {
        status: res.status,
        content_type: res.contentType,
        bytes: res.raw.length,
        data: isJson ? res.body : isText ? res.raw.toString('utf8') : null,
        base64: !isText && a.include_base64 ? res.raw.toString('base64') : undefined,
      };
    },
  },
];
