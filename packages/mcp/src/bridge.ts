import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, extname, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';

const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

export interface BridgeConfig {
  /** Base MileWage URL (e.g. `https://box.tail1234.ts.net`) or full `/api/v1/mcp` endpoint URL. */
  url: string;
  /** Assistant bearer token (`mwa_...`). */
  token: string;
  /** Custom `fetch` implementation (used by tests with `fastify.inject`). */
  fetchImpl?: typeof fetch;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    [k: string]: unknown;
  };
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: {
      result?: Record<string, unknown>;
      units?: unknown;
    };
    isError?: boolean;
  };
  error?: { code: number; message: string; data?: unknown };
}

/** Normalizes any server base URL or `/api/v1/mcp` URL into the exact MCP POST endpoint. */
export function resolveMcpEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed)
    throw new Error('MILEWAGE_URL is required (e.g. https://milewage.tail1234.ts.net).');
  const parsed = new URL(trimmed);
  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = '/api/v1/mcp';
  } else if (parsed.pathname === '/api/v1') {
    parsed.pathname = '/api/v1/mcp';
  } else if (!parsed.pathname.endsWith('/mcp')) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/api/v1/mcp`;
  }
  return parsed.toString();
}

/** Sniffs JPEG, PNG, WebP, or PDF MIME type from file header bytes, falling back to extension. */
export function detectReceiptMime(bytes: Buffer, filePath: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  const ext = extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.pdf') return 'application/pdf';
  throw new Error(
    `Unsupported receipt file type "${ext || filePath}". Use JPEG, PNG, WebP, or PDF.`,
  );
}

function writeAtomic(targetPath: string, data: Buffer | string) {
  const abs = resolve(targetPath);
  mkdirSync(dirname(abs), { recursive: true });
  const temp = `${abs}.part-${process.pid}-${Date.now()}`;
  writeFileSync(temp, data);
  renameSync(temp, abs);
  return abs;
}

/** Pre-processes outgoing `tools/call` requests (e.g. reading `attach_receipt.file_path` locally). */
function prepareOutgoingCall(msg: JsonRpcMessage): {
  wire: JsonRpcMessage;
  saveToPath?: string;
} {
  if (msg.method !== 'tools/call' || !msg.params?.arguments) return { wire: msg };
  const toolName = msg.params.name;
  const args = { ...msg.params.arguments };

  if (toolName === 'attach_receipt' && typeof args.file_path === 'string' && !args.base64_data) {
    const abs = resolve(args.file_path);
    const st = statSync(abs);
    if (!st.isFile()) throw new Error(`"${abs}" is not a regular file.`);
    if (st.size === 0 || st.size > MAX_RECEIPT_BYTES) {
      throw new Error(`Receipt file "${abs}" must be between 1 byte and 10 MiB (got ${st.size}).`);
    }
    const bytes = readFileSync(abs);
    args.mime_type = (args.mime_type as string | undefined) ?? detectReceiptMime(bytes, abs);
    args.base64_data = bytes.toString('base64');
    delete args.file_path;
    return {
      wire: { ...msg, params: { ...msg.params, arguments: args } },
    };
  }

  if (
    (toolName === 'read_receipt' ||
      toolName === 'export_report' ||
      toolName === 'manage_system_and_devices') &&
    typeof args.save_to_path === 'string' &&
    args.save_to_path.trim()
  ) {
    const saveToPath = args.save_to_path.trim();
    // Ask the server to include base64 bytes so we can write them locally and strip them before stdout.
    args.include_base64 = true;
    return {
      wire: { ...msg, params: { ...msg.params, arguments: args } },
      saveToPath,
    };
  }

  return { wire: msg };
}

/** Post-processes tool responses when `saveToPath` was requested, saving bytes locally and stripping base64. */
function finalizeIncomingResult(resp: JsonRpcMessage, saveToPath?: string): JsonRpcMessage {
  if (!saveToPath || !resp.result || resp.result.isError) return resp;
  const structured = resp.result.structuredContent;
  const inner = structured?.result;
  if (!inner || typeof inner !== 'object') return resp;

  let savedAbs: string | null = null;
  let savedBytes = 0;

  if (typeof inner.base64_data === 'string') {
    const buf = Buffer.from(inner.base64_data, 'base64');
    savedAbs = writeAtomic(saveToPath, buf);
    savedBytes = buf.length;
    delete inner.base64_data;
  } else if (inner.content !== undefined) {
    const text =
      typeof inner.content === 'string' ? inner.content : JSON.stringify(inner.content, null, 2);
    const buf = Buffer.from(text, 'utf8');
    savedAbs = writeAtomic(saveToPath, buf);
    savedBytes = buf.length;
  }

  if (!savedAbs) return resp;

  inner.saved_to_path = savedAbs;
  inner.saved_bytes = savedBytes;

  const updatedStructured = { ...structured, result: inner };
  const updatedContent = (resp.result.content ?? []).map((item) => {
    if (item.type !== 'text' || typeof item.text !== 'string') return item;
    try {
      const parsed = JSON.parse(item.text) as { result?: unknown };
      if (parsed && typeof parsed === 'object' && 'result' in parsed) {
        return { type: 'text', text: JSON.stringify(updatedStructured) };
      }
    } catch {
      // Keep human confirmation sentence intact.
    }
    return item;
  });

  return {
    ...resp,
    result: {
      ...resp.result,
      structuredContent: updatedStructured,
      content: updatedContent,
    },
  };
}

/** Extracts JSON-RPC messages from a `text/event-stream` response body. */
function parseSseFrames(sseText: string): JsonRpcMessage[] {
  const frames: JsonRpcMessage[] = [];
  let dataLines: string[] = [];
  for (const rawLine of sseText.split(/\r?\n/)) {
    if (rawLine === '') {
      if (dataLines.length > 0) {
        const joined = dataLines.join('\n').trim();
        dataLines = [];
        if (joined) frames.push(JSON.parse(joined) as JsonRpcMessage);
      }
      continue;
    }
    if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }
  if (dataLines.length > 0) {
    const joined = dataLines.join('\n').trim();
    if (joined) frames.push(JSON.parse(joined) as JsonRpcMessage);
  }
  return frames;
}

/** Forwards a single JSON-RPC object to the MileWage Streamable HTTP MCP endpoint. */
export async function forwardMcpMessage(
  rawMsg: JsonRpcMessage,
  cfg: BridgeConfig,
): Promise<JsonRpcMessage[]> {
  const endpoint = resolveMcpEndpoint(cfg.url);
  const doFetch = cfg.fetchImpl ?? globalThis.fetch;

  let wire = rawMsg;
  let saveToPath: string | undefined;
  try {
    const prepared = prepareOutgoingCall(rawMsg);
    wire = prepared.wire;
    saveToPath = prepared.saveToPath;
  } catch (e) {
    if (rawMsg.id === undefined) return [];
    return [
      {
        jsonrpc: '2.0',
        id: rawMsg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Local file error: ${(e as Error).message}` }],
        },
      },
    ];
  }

  let res: Response;
  try {
    res = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify(wire),
    });
  } catch (e) {
    if (rawMsg.id === undefined) return [];
    return [
      {
        jsonrpc: '2.0',
        id: rawMsg.id,
        error: {
          code: -32000,
          message: `Cannot reach MileWage MCP endpoint (${endpoint}): ${(e as Error).message}`,
        },
      },
    ];
  }

  if (res.status === 202 || res.status === 204) return [];

  const text = await res.text();
  const ct = res.headers.get('content-type') ?? '';

  if (res.status >= 400) {
    if (rawMsg.id === undefined) return [];
    let detail = `HTTP ${res.status}`;
    try {
      const p = JSON.parse(text) as { title?: string; detail?: string };
      detail = [p.title, p.detail].filter(Boolean).join(': ') || detail;
    } catch {
      if (text) detail = `${detail}: ${text.slice(0, 200)}`;
    }
    return [
      {
        jsonrpc: '2.0',
        id: rawMsg.id,
        error: { code: -32001, message: detail },
      },
    ];
  }

  if (!text.trim()) return [];
  const messages = ct.includes('text/event-stream')
    ? parseSseFrames(text)
    : [JSON.parse(text) as JsonRpcMessage];

  return messages.map((m) => finalizeIncomingResult(m, saveToPath));
}

/** Runs the newline-delimited JSON-RPC stdio bridge until `input` closes. */
export async function runStdioBridge(
  cfg: BridgeConfig,
  io: { input: Readable; output: Writable; error?: Writable } = {
    input: process.stdin,
    output: process.stdout,
    error: process.stderr,
  },
): Promise<void> {
  // Validate URL upfront so misconfiguration fails fast on startup.
  resolveMcpEndpoint(cfg.url);
  if (!cfg.token.trim()) {
    throw new Error(
      'MILEWAGE_TOKEN is required (create an mwa_... token in Settings > AI assistants).',
    );
  }

  const rl = createInterface({ input: io.input, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const task = (async () => {
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(trimmed) as JsonRpcMessage;
      } catch {
        io.output.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          }) + '\n',
        );
        return;
      }
      const replies = await forwardMcpMessage(msg, cfg);
      for (const reply of replies) {
        io.output.write(JSON.stringify(reply) + '\n');
      }
    })().catch((e: Error) => {
      io.error?.write(`milewage-mcp bridge error: ${e.message}\n`);
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  }
  await Promise.all(pending);
}
