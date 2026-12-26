export const MCP_SCOPES = ['read', 'write', 'admin'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

const RANK: Record<McpScope, number> = {
  read: 1,
  write: 2,
  admin: 3,
};

/** Hierarchical scope expansion: `admin` includes `write` and `read`; `write` includes `read`. */
export function expandScopes(scope: McpScope): McpScope[] {
  if (scope === 'admin') return ['read', 'write', 'admin'];
  if (scope === 'write') return ['read', 'write'];
  return ['read'];
}

export function hasScope(granted: McpScope, required: McpScope): boolean {
  return RANK[granted] >= RANK[required];
}

/** Normalizes a `/api/v1`-relative path (`shifts/1?x=2` -> `/shifts/1`) and checks for traversal. */
export function cleanApiPath(rawPath: string): { pathname: string; full: string } | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const stripped = prefixed.startsWith('/api/v1/')
    ? prefixed.slice('/api/v1'.length)
    : prefixed === '/api/v1'
      ? '/'
      : prefixed;
  let parsed: URL;
  try {
    parsed = new URL(stripped, 'http://milewage.internal');
  } catch {
    return null;
  }
  if (parsed.origin !== 'http://milewage.internal') return null;
  // Reject dot-segments or encoded slash tricks before comparing prefixes.
  const rawPathname = stripped.split('?')[0] ?? '';
  if (/(^|\/)\.\.?(\/|$)|%2f|%5c/i.test(rawPathname)) return null;
  return {
    pathname: parsed.pathname.replace(/\/+$/, '') || '/',
    full: `${parsed.pathname}${parsed.search}`,
  };
}

/**
 * Hard security ceiling: routes that NO assistant token (even `admin`) may ever invoke.
 * Protects owner credentials, age recovery keys, fresh-instance restore, MCP token self-escalation,
 * and phone-only hardware endpoints.
 */
export function isBlockedApiPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (p === '/' || p === '') return true;
  if (p === '/setup' || p.startsWith('/setup/')) return true;
  if (p === '/auth' || p.startsWith('/auth/')) return true;
  if (p === '/backups/recovery-key' || p.startsWith('/backups/recovery-key/')) return true;
  if (p === '/telemetry/batch' || p.startsWith('/telemetry/')) return true;
  if (p === '/pairing/redeem') return true;
  // Block `/mcp` and `/mcp/tokens*` completely; only `GET /mcp/audit` is readable for audit inspection.
  if (p === '/mcp' || (p.startsWith('/mcp/') && p !== '/mcp/audit')) return true;
  return false;
}

/**
 * Minimum scope required for an arbitrary REST route called through the raw `call_api` escape hatch
 * (after `isBlockedApiPath` has confirmed the path is allowed).
 */
export function requiredScopeForApiCall(method: string, pathname: string): McpScope {
  const m = method.toUpperCase();
  const p = pathname.toLowerCase();

  if (p === '/mcp/audit' && m !== 'GET') return 'admin';
  // Encrypted backup archive downloads require admin even though they are GET.
  if (/^\/backups\/[^/]+\/download$/.test(p)) return 'admin';

  if (m === 'GET' || m === 'HEAD') return 'read';
  if (m === 'DELETE') return 'admin';

  // Server settings, manual backup triggers, update checks, and device pairing/management are admin.
  if (
    p === '/settings' ||
    p === '/backups' ||
    p === '/backups/offsite-ack' ||
    p === '/health/update-check' ||
    p === '/pairing-tokens' ||
    p === '/devices' ||
    p.startsWith('/devices/')
  ) {
    return 'admin';
  }
  return 'write';
}

const REDACTED_KEYS = new Set([
  'base64_data',
  'file_base64',
  'password',
  'current_password',
  'new_password',
  'recovery_key',
  'token',
]);

/** Sanitizes tool arguments before storing in `mcp_audit` so binary/base64 payloads never bloat SQLite. */
export function sanitizeAuditArgs(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[truncated]';
  if (typeof value === 'string') {
    return value.length > 512 ? `${value.slice(0, 128)}…[${value.length} chars]` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeAuditArgs(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = typeof v === 'string' ? `[redacted ${v.length} chars]` : '[redacted]';
      } else {
        out[k] = sanitizeAuditArgs(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}
