import type { ModuleJob } from '@milewage/shared';
import type { Db } from '../db';
import { sanitizeAuditArgs, type McpScope } from './security';

/** Mutating tool calls one token may make per minute, on top of the HTTP request limit. */
export const WRITES_PER_MINUTE = 60;

const DAY = 24 * 60 * 60 * 1000;
/** Audit retention: one year, pruned by daily housekeeping. */
export const AUDIT_KEPT_MS = 365 * DAY;

/** Error raised by a tool when an operation is refused so the model receives `isError: true`. */
export class ToolProblem extends Error {
  constructor(
    message: string,
    readonly title = 'Refused',
  ) {
    super(message);
  }
}

/** Per-token minute rate guard and `mcp_audit` recorder for all `write` and `admin` tool calls. */
export function createWriteGuard(db: Db, now: () => number) {
  const recent = new Map<number, number[]>();
  const insert = db.prepare(
    'INSERT INTO mcp_audit (user_id, token_id, at, tool, scope, outcome, target, args) VALUES (@userId, @tokenId, @at, @tool, @scope, @outcome, @target, @args)',
  );
  return {
    take(tokenId: number) {
      const t = now();
      const times = (recent.get(tokenId) ?? []).filter((at) => t - at < 60_000);
      if (times.length >= WRITES_PER_MINUTE) {
        throw new ToolProblem(
          `Too many changes: at most ${WRITES_PER_MINUTE} changes per minute. Wait a minute and try again.`,
          'Too many requests',
        );
      }
      recent.set(tokenId, [...times, t]);
    },
    record(row: {
      userId: number;
      tokenId: number;
      tool: string;
      scope: McpScope;
      outcome: string;
      target: string | null;
      args: object;
    }) {
      const args = JSON.stringify(sanitizeAuditArgs(row.args)).slice(0, 4096);
      insert.run({ ...row, at: now(), args });
    },
  };
}

/** Daily housekeeping job that prunes `mcp_audit` rows older than `AUDIT_KEPT_MS`. */
export function createAuditPrune(
  db: Db,
  now: () => number,
  everyMs = DAY,
  log?: (message: string, fields?: object) => void,
) {
  const prune = () =>
    db.prepare('DELETE FROM mcp_audit WHERE at < ?').run(now() - AUDIT_KEPT_MS).changes;
  const run = () => {
    try {
      const rows = prune();
      if (rows > 0) log?.('mcp audit pruned', { rows });
    } catch (e) {
      log?.('mcp audit prune failed', { error: (e as Error).message });
    }
  };
  const job: ModuleJob = {
    name: 'mcp-audit-prune',
    start() {
      const first = setTimeout(run, Math.min(60_000, everyMs));
      const timer = setInterval(run, everyMs);
      first.unref();
      timer.unref();
      return () => {
        clearTimeout(first);
        clearInterval(timer);
      };
    },
  };
  return { prune, job };
}
