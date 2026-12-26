#!/usr/bin/env node
import { runStdioBridge } from './bridge';

const USAGE = `Usage: milewage-mcp [--url <https://your-server>] [--token <mwa_...>]

Bridges local MCP stdio clients (Claude Desktop, Cursor, Antigravity) to a MileWage server's
Streamable HTTP MCP endpoint (/api/v1/mcp), with local file_path / save_to_path support for
receipts, PDF/CSV exports, and encrypted backups.

Environment variables:
  MILEWAGE_URL    Base URL of your MileWage server (or full /api/v1/mcp URL)
  MILEWAGE_TOKEN  Assistant access token (mwa_...) created in Settings > AI assistants
`;

export function parseCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { url: string; token: string } | 'help' {
  let url = env.MILEWAGE_URL ?? '';
  let token = env.MILEWAGE_TOKEN ?? '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') return 'help';
    if (arg === '--url') {
      url = argv[++i] ?? '';
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    } else if (arg === '--token') {
      token = argv[++i] ?? '';
    } else if (arg.startsWith('--token=')) {
      token = arg.slice('--token='.length);
    } else {
      throw new Error(`Unknown argument "${arg}".`);
    }
  }
  return { url, token };
}

async function main() {
  try {
    const parsed = parseCliArgs(process.argv.slice(2), process.env);
    if (parsed === 'help') {
      process.stderr.write(USAGE);
      process.exit(0);
    }
    await runStdioBridge(parsed);
  } catch (e) {
    process.stderr.write(`milewage-mcp: ${(e as Error).message}\n\n${USAGE}`);
    process.exit(1);
  }
}

void main();
