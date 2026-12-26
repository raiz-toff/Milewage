# Full-domain MCP server with hierarchical tokens and local stdio file bridge

The driver wanted an AI assistant (Claude Code, Antigravity, Claude Desktop, Cursor) to be able to operate the entire MileWage product—from reviewing shifts, deadhead splits, expenses and tax estimates to logging missed shifts, classifying trips and stops, attaching receipts, recording odometer readings, managing rates and platforms, exporting accountant PDFs and CSVs, and running backups—without risking credentials or duplicating business rules. An earlier 16-tool MCP module (`plan 26`, removed in `fec06b5`) covered only basic reads and six writes, shipped a 400-line OAuth server that Tailscale-only setups did not need, and required an environment switch before appearing in Settings.

We decided to build a **two-part MCP architecture**:

1. **In-process Streamable HTTP server (`POST /api/v1/mcp`)** inside `apps/server` (`module: mcp`, `defaultEnabled: true`, locked `401` until an owner mints an `mwa_...` token in **Settings → AI assistants**). Every tool executes through `fastify.inject()` using a single-use, method-and-URL-bound internal grant (`mwi_...`), reusing 100% of MileWage's Ajv schemas, `user_id` isolation, event bus, and `overwrite_log`.
2. **Zero-dependency `stdio` CLI bridge (`packages/mcp`, bundled as `dist/milewage-mcp.mjs`)** for local desktop clients, adding direct local `file_path` receipt reading and `save_to_path` writing for receipts, PDF/CSV exports, and encrypted backups so binary files never bloat the model's context window.

Tokens carry three hierarchical scopes (`read`, `write`, `admin`). Instead of exposing ~65 separate REST endpoints as 65 tool definitions, the server exposes **27 unit-and-timezone-aware domain tools** (split cleanly by `read` / `write` / `admin` so client `readOnlyHint` and `destructiveHint` prompts stay accurate) plus **`inspect_api` and `call_api`** backed by generated OpenAPI metadata (`operations.json` and `schemas.json`). A hard blocklist inside both the grant minter and `call_api` forbids `/auth/*`, `/setup*`, `/backups/recovery-key*`, `/mcp/tokens*`, `/telemetry/batch`, and `/pairing/redeem` even for an `admin` token.

## Considered options

- **One tool per REST route (~65 tools)**: rejected. Sixty-five schemas consume ~20,000 prompt tokens per turn and require the model to convert UTC epoch milliseconds and integer metres by hand.
- **Standalone external MCP server only (no `/api/v1/mcp` route)**: rejected. Remote or HTTP-native clients on the tailnet (Claude Code, Antigravity, Cursor) connect with a single URL and Bearer header when the server speaks Streamable HTTP directly, and in-process `fastify.inject()` needs no extra container.
- **Built-in OAuth 2.1 authorization server**: rejected for now. MileWage runs on a private network or Tailscale tailnet rather than the public internet; static `mwa_` bearer tokens with SHA-256 storage, scopes, expiry, secret rotation, instant revocation, a 60/min mutation limiter, and `mcp_audit` logging cover private clients with far less attack surface.

## Consequences

- `migrations/mcp/0006_mcp_tokens_and_audit.sql` recreates `mcp_tokens` (with `'read' | 'write' | 'admin'`) and `mcp_audit` cleanly on top of databases that previously applied `0001..0005_drop_mcp.sql`.
- `/api/v1/mcp` and `/api/v1/expenses/*/receipt` allow up to 16 MiB request bodies in Fastify and Caddy so 10 MiB receipt photos and PDFs succeed over both direct HTTP and the Web UI.
- `scripts/openapi-generate.mjs` emits `packages/shared/generated/operations.json` alongside `api-types.ts` and `schemas.json`, keeping `inspect_api` automatically synchronized with `openapi.yaml` and checked for drift in CI.
