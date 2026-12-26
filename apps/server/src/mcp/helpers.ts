import { z } from 'zod';
import type { Db } from '../db';
import { localDate, localInstant } from '../time';
import { ToolProblem } from './audit';
import type { McpScope } from './security';

export { ToolProblem } from './audit';

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiResponse {
  status: number;
  headers: Record<string, string | number | string[] | undefined>;
  contentType: string;
  body: unknown;
  raw: Buffer;
}

/** One in-process REST call made as the owner via a single-use method+URL grant. */
export type Api = (
  method: HttpMethod,
  path: string,
  body?: object | Buffer | string,
  options?: { contentType?: string; headers?: Record<string, string> },
) => Promise<ApiResponse>;

export interface ToolContext {
  db: Db;
  api: Api;
  scope: McpScope;
  /** Whether a server module is switched on. */
  on: (module: string) => boolean;
  /** Cached `GET /settings` for this MCP request. */
  settings: () => Promise<Record<string, unknown>>;
  now: () => number;
}

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  /** Listed only when this module is on (`stops` also checks `settings.stops_enabled` via routes). */
  module?: string;
  input: z.ZodObject;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
  /** Optional custom predicate deciding whether this call is a mutation that should be rate-limited & audited. */
  isMutation?: (args: Record<string, unknown>) => boolean;
  /** Record identifier for `mcp_audit`, e.g. `expense:42` or `shift:17`. */
  target?: (result: unknown, args: Record<string, unknown>) => string | null;
  /** Human confirmation sentence returned alongside structured JSON on mutations. */
  say?: (result: unknown, ctx: ToolContext, args: Record<string, unknown>) => Promise<string>;
}

/** Unwraps a JSON REST response or throws a `ToolProblem` with RFC 9457 detail and field errors. */
export async function ok<T = unknown>(resPromise: Promise<ApiResponse>): Promise<T> {
  const res = await resPromise;
  if (res.status < 400) return res.body as T;
  throw problemFromResponse(res);
}

/** Unwraps a raw/binary REST response or throws a `ToolProblem`. */
export async function okRaw(resPromise: Promise<ApiResponse>): Promise<ApiResponse> {
  const res = await resPromise;
  if (res.status < 400) return res;
  throw problemFromResponse(res);
}

export function problemFromResponse(res: ApiResponse): ToolProblem {
  const p = (res.body && typeof res.body === 'object' ? res.body : {}) as {
    title?: string;
    detail?: string;
    code?: string;
    errors?: { path: string; message: string }[];
  };
  const title = p.title ?? `HTTP ${res.status}`;
  const detail = p.detail ?? (typeof res.body === 'string' ? res.body : '');
  const fields = (p.errors ?? []).map((e) => `${e.path} ${e.message}`);
  const lines = [`${title}${detail && detail !== title ? `: ${detail}` : ''}`, ...fields].filter(
    Boolean,
  );
  return new ToolProblem(lines.join('\n') || title, title);
}

/** Builds `?k=v` query string from defined keys. */
export function query(args: Record<string, unknown>, keys: readonly string[]): string {
  const q = new URLSearchParams();
  for (const k of keys) {
    const v = args[k];
    if (v !== undefined && v !== null) q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Picks defined properties (excluding listed keys) for PATCH/POST JSON payloads. */
export function pickDefined(
  args: Record<string, unknown>,
  exclude: readonly string[] = [],
): Record<string, unknown> {
  const skip = new Set(exclude);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (!skip.has(k) && v !== undefined) out[k] = v;
  }
  return out;
}

export type DistanceUnit = 'km' | 'mi';
export const metresPerUnit = (unit: string): number => (unit === 'mi' ? 1609.344 : 1000);
export const toMetres = (distanceInDriverUnit: number, unit: string): number =>
  Math.round(distanceInDriverUnit * metresPerUnit(unit));
export const fromMetres = (metres: number, unit: string): number =>
  Number((metres / metresPerUnit(unit)).toFixed(3));
export const formatDistance = (metres: number | null | undefined, unit: string): string =>
  metres == null ? '—' : `${(metres / metresPerUnit(unit)).toFixed(1)} ${unit}`;

/** Minor-unit fraction digits for ISO 4217 currencies (JPY -> 0, CAD/USD/GBP -> 2, KWD -> 3). */
export function minorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en-CA', {
        style: 'currency',
        currency: currency.toUpperCase(),
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function formatMoney(minorUnits: number, currency: string, country = 'CA'): string {
  const code = currency.toUpperCase();
  const digits = minorDigits(code);
  try {
    return new Intl.NumberFormat(`en-${country.toUpperCase()}`, {
      style: 'currency',
      currency: code,
    }).format(minorUnits / 10 ** digits);
  } catch {
    return `${(minorUnits / 10 ** digits).toFixed(digits)} ${code}`;
  }
}

export async function formatDriverMoney(ctx: ToolContext, minorUnits: number): Promise<string> {
  const s = await ctx.settings();
  return formatMoney(minorUnits, String(s.currency ?? 'CAD'), String(s.country ?? 'CA'));
}

/**
 * Parses a human or ISO time into UTC epoch ms:
 * - Integer or numeric string -> epoch ms directly
 * - `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD HH:mm` (optional `:ss`) -> wall-clock in `timeZone`
 * - Full ISO string with `Z` or `±HH:MM` offset -> `Date.parse`
 */
export function parseTimeInput(input: string | number, timeZone: string): number {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.round(input);
  const s = String(input).trim();
  if (/^\d{11,15}$/.test(s)) return Number(s);
  const localMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (localMatch) {
    const [, d, hh, mm, ss] = localMatch;
    const mins = Number(hh) * 60 + Number(mm);
    return localInstant(d!, mins, timeZone) + (ss ? Number(ss) * 1000 : 0);
  }
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) return parsed;
  throw new ToolProblem(
    `Invalid timestamp "${s}". Use local time YYYY-MM-DDTHH:mm (in ${timeZone}), ISO-8601, or epoch ms.`,
    'Validation failed',
  );
}

/** Formats UTC epoch ms as `YYYY-MM-DDTHH:mm` in the owner's IANA time zone. */
export function formatLocalIso(ms: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export async function unitsOf(ctx: ToolContext) {
  const s = await ctx.settings();
  const currency = String(s.currency ?? 'CAD').toUpperCase();
  const digits = minorDigits(currency);
  const sample = (12.5 * 10 ** digits).toFixed(0);
  const unit = String(s.distance_unit ?? 'km');
  const tz = String(s.timezone ?? 'UTC');
  return {
    currency,
    minor_digits: digits,
    money: `integer minor units of ${currency} (12.50 is ${sample})`,
    distance_unit: unit,
    distance: `API fields ending in _m are integer metres; driver reads ${unit} (write tools accept ${unit})`,
    timezone: tz,
    today: localDate(ctx.now(), tz),
    local_now: formatLocalIso(ctx.now(), tz),
    time: `API instants are UTC epoch ms; days are YYYY-MM-DD in ${tz} (write tools accept YYYY-MM-DDTHH:mm in ${tz})`,
  };
}

// Reusable Zod field schemas across domain tools.
export const zDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('Calendar date YYYY-MM-DD in the driver’s time zone.');
export const zLocalTime = z
  .union([z.string().min(1), z.number().int().nonnegative()])
  .describe(
    'Local timestamp YYYY-MM-DDTHH:mm in the driver’s time zone (or ISO-8601 with offset / UTC epoch ms).',
  );
export const zId = z.number().int().min(1);
export const zShiftRef = z
  .union([z.number().int().min(1), z.string().min(1).max(64)])
  .transform((v) => String(v))
  .describe('Shift numeric id or UUID client_id.');
export const zYear = z.number().int().min(2000).max(2100).describe('Four-digit year, e.g. 2026.');
export const zPlatformSlug = z
  .string()
  .regex(/^[a-z0-9_]{1,32}$/)
  .describe('Platform slug (e.g. uber_eats, doordash, or a custom slug from get_context).');
