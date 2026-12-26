import { z } from 'zod';
import {
  formatDriverMoney,
  ok,
  okRaw,
  pickDefined,
  query,
  ToolProblem,
  zDay,
  zId,
  zYear,
  type ToolSpec,
} from '../helpers';

const RECEIPT_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

const expenseInputFields = {
  spent_on: zDay,
  category: z.string().min(1).max(40).describe('Expense category slug from `get_context`.'),
  amount_cents: z
    .number()
    .int()
    .min(1)
    .max(1_000_000_000)
    .describe('Amount paid in integer minor units of the driver’s currency.'),
  merchant: z.string().max(120).optional(),
  deductible: z.boolean().optional(),
  business_pct: z.number().int().min(0).max(100).optional(),
  tax_credit_cents: z.number().int().min(0).optional(),
  vehicle_id: zId.nullable().optional(),
  shift_id: zId.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  recurrence: z.enum(['weekly', 'monthly', 'yearly']).nullable().optional(),
  next_due: zDay.nullable().optional(),
};

export const expenseTools: ToolSpec[] = [
  {
    name: 'read_expenses',
    title: 'List expenses, recurring reminders, totals, categories, or merchants',
    description:
      'Reads expense records: `list` (expenses or `templates: true` recurring reminders), `get` (single expense by `id`), `totals` (calendar-year spend vs deductible total per category), `due` (due recurring expenses), `categories`, or `merchants` (autocomplete).',
    scope: 'read',
    module: 'expenses',
    input: z.object({
      action: z.enum(['list', 'get', 'totals', 'due', 'categories', 'merchants']).default('list'),
      id: zId.optional().describe('Expense id for `get`.'),
      from: zDay.optional(),
      to: zDay.optional(),
      year: zYear.optional().describe('Calendar year for `totals` (defaults to current year).'),
      category: z.string().max(40).optional(),
      deductible: z.boolean().optional(),
      vehicle_id: zId.optional(),
      shift_id: zId.optional(),
      templates: z
        .boolean()
        .optional()
        .describe('Set true on `list` to list recurring expense templates instead of occurrences.'),
      q: z.string().max(120).optional().describe('Prefix query for `merchants`.'),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().max(200).optional(),
    }),
    async run(a, ctx) {
      const action = String(a.action ?? 'list');
      if (action === 'get') {
        if (!a.id) throw new ToolProblem('`id` is required for `get`.');
        return ok(ctx.api('GET', `/expenses/${Number(a.id)}`));
      }
      if (action === 'totals') {
        const year = a.year ?? new Date(ctx.now()).getUTCFullYear();
        return ok(ctx.api('GET', `/expenses/totals${query({ year }, ['year'])}`));
      }
      if (action === 'due') return ok(ctx.api('GET', '/expenses/due'));
      if (action === 'categories') return ok(ctx.api('GET', '/expenses/categories'));
      if (action === 'merchants') {
        return ok(ctx.api('GET', `/expenses/merchants${query(a, ['q'])}`));
      }
      return ok(
        ctx.api(
          'GET',
          `/expenses${query({ ...a, limit: a.limit ?? 25 }, ['from', 'to', 'category', 'deductible', 'vehicle_id', 'shift_id', 'templates', 'limit', 'cursor'])}`,
        ),
      );
    },
  },
  {
    name: 'manage_expense',
    title: 'Create, update, confirm due, or snooze an expense',
    description:
      'Creates or modifies expenses: `create` (one-off expense or recurring template when `recurrence` is set), `update` (patches an expense by `id`), `confirm_due` (records an occurrence of a due recurring template and advances `next_due`), or `snooze_due` (snoozes a recurring template until `until`).',
    scope: 'write',
    module: 'expenses',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['create', 'update', 'confirm_due', 'snooze_due']),
      id: zId
        .optional()
        .describe('Expense or template id (required for update, confirm_due, snooze_due).'),
      ...z.object(expenseInputFields).partial().shape,
      until: zDay.optional().describe('Snooze date YYYY-MM-DD for `snooze_due`.'),
    }),
    target: (r, a) => {
      const id =
        (r as { id?: number; after?: { id?: number } } | null)?.id ??
        (r as { after?: { id?: number } } | null)?.after?.id ??
        a.id;
      return id ? `expense:${String(id)}` : null;
    },
    say: async (r, ctx, a) => {
      const exp = ((r as { after?: unknown })?.after ?? r) as {
        id?: number;
        category?: string;
        amount_cents?: number;
        spent_on?: string;
      };
      if (exp?.amount_cents !== undefined) {
        return `Expense #${exp.id ?? a.id} (${a.action}): ${exp.category ?? ''} ${await formatDriverMoney(ctx, exp.amount_cents)} on ${exp.spent_on ?? '—'}.`;
      }
      return `Expense #${a.id} (${a.action}) updated.`;
    },
    async run(a, ctx) {
      const action = String(a.action);
      if (action === 'create') {
        if (!a.spent_on || !a.category || typeof a.amount_cents !== 'number') {
          throw new ToolProblem(
            '`spent_on`, `category`, and `amount_cents` are required for `create`.',
          );
        }
        const body = pickDefined(a, ['action', 'id', 'until']);
        return ok(ctx.api('POST', '/expenses', body));
      }
      if (!a.id) throw new ToolProblem(`\`id\` is required for "${action}".`);
      const id = Number(a.id);
      if (action === 'update') {
        const body = pickDefined(a, ['action', 'id', 'until']);
        if (Object.keys(body).length === 0) {
          throw new ToolProblem('Provide at least one expense field to update.');
        }
        const before = await ok(ctx.api('GET', `/expenses/${id}`));
        const after = await ok(ctx.api('PATCH', `/expenses/${id}`, body));
        return { before, after };
      }
      if (action === 'confirm_due') {
        if (!a.spent_on) throw new ToolProblem('`spent_on` is required for `confirm_due`.');
        return ok(
          ctx.api('POST', `/expenses/${id}/occurrences`, {
            spent_on: a.spent_on,
            ...(a.amount_cents !== undefined ? { amount_cents: a.amount_cents } : {}),
          }),
        );
      }
      if (!a.until) throw new ToolProblem('`until` (YYYY-MM-DD) is required for `snooze_due`.');
      return ok(ctx.api('PUT', `/expenses/${id}/snooze`, { until: a.until }));
    },
  },
  {
    name: 'read_receipt',
    title: 'Inspect or download an expense receipt',
    description:
      'Reads the receipt attached to an expense (`GET /expenses/{id}/receipt`). Returns MIME type and byte size; set `include_base64: true` to receive base64 bytes over HTTP, or pass `save_to_path` when connected through the local `milewage-mcp` stdio CLI.',
    scope: 'read',
    module: 'receipts',
    input: z.object({
      expense_id: zId,
      include_base64: z
        .boolean()
        .optional()
        .describe('Include base64-encoded file bytes in the JSON result (default false).'),
      save_to_path: z
        .string()
        .max(500)
        .optional()
        .describe(
          'Handled by local `milewage-mcp` stdio CLI: saves receipt bytes directly to this local path.',
        ),
    }),
    async run(a, ctx) {
      const res = await okRaw(ctx.api('GET', `/expenses/${Number(a.expense_id)}/receipt`));
      const wantBase64 = Boolean(a.include_base64) || Boolean(a.save_to_path);
      return {
        expense_id: Number(a.expense_id),
        mime_type: res.contentType.split(';')[0]?.trim() ?? 'application/octet-stream',
        bytes: res.raw.length,
        ...(wantBase64 ? { base64_data: res.raw.toString('base64') } : {}),
      };
    },
  },
  {
    name: 'attach_receipt',
    title: 'Attach or replace an expense receipt photo or PDF',
    description:
      'Uploads or replaces the receipt on an expense (JPEG, PNG, WebP, or PDF up to 10 MB; GPS EXIF metadata is stripped automatically). Pass `base64_data` (raw base64 or `data:<mime>;base64,...`), or pass `file_path` when connected via the local `milewage-mcp` stdio CLI.',
    scope: 'write',
    module: 'receipts',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({
      expense_id: zId,
      mime_type: z
        .enum(RECEIPT_MIMES)
        .optional()
        .describe(
          'Receipt MIME type (required with raw `base64_data`; inferred from data URI or `file_path`).',
        ),
      base64_data: z.string().optional().describe('Base64-encoded receipt bytes (or data URI).'),
      file_path: z
        .string()
        .max(500)
        .optional()
        .describe(
          'Local file path (resolved automatically when running through `milewage-mcp` stdio CLI).',
        ),
    }),
    target: (_r, a) => `expense:${String(a.expense_id)}/receipt`,
    say: async (r, _ctx, a) => {
      const meta = r as { mime?: string; bytes?: number };
      return `Attached receipt (${meta.mime ?? 'file'}, ${meta.bytes ?? 0} bytes) to expense #${String(a.expense_id)}.`;
    },
    async run(a, ctx) {
      if (!a.base64_data) {
        throw new ToolProblem(
          a.file_path
            ? '`file_path` requires the local `milewage-mcp` stdio wrapper; over direct HTTP, send `base64_data` and `mime_type`.'
            : 'Provide `base64_data` (and `mime_type`) or use `file_path` via `milewage-mcp`.',
        );
      }
      let rawBase64 = String(a.base64_data).trim();
      let mime = a.mime_type as string | undefined;
      const dataUri = /^data:([^;]+);base64,(.+)$/s.exec(rawBase64);
      if (dataUri) {
        mime = mime ?? dataUri[1]!.trim();
        rawBase64 = dataUri[2]!.trim();
      }
      if (!mime || !RECEIPT_MIMES.includes(mime as never)) {
        throw new ToolProblem(
          '`mime_type` must be one of image/jpeg, image/png, image/webp, application/pdf.',
        );
      }
      const bytes = Buffer.from(rawBase64, 'base64');
      if (bytes.length === 0) throw new ToolProblem('Decoded receipt bytes are empty.');
      return ok(
        ctx.api('PUT', `/expenses/${Number(a.expense_id)}/receipt`, bytes, { contentType: mime }),
      );
    },
  },
  {
    name: 'delete_expense_or_receipt',
    title: 'Delete an expense or its receipt',
    description:
      'Permanently deletes an expense (`delete_expense`) or removes only the receipt attached to an expense (`delete_receipt`). Requires `admin` token scope.',
    scope: 'admin',
    module: 'expenses',
    annotations: { destructiveHint: true, idempotentHint: true },
    input: z.object({
      action: z.enum(['delete_expense', 'delete_receipt']),
      expense_id: zId,
    }),
    target: (_r, a) =>
      a.action === 'delete_receipt'
        ? `expense:${String(a.expense_id)}/receipt`
        : `expense:${String(a.expense_id)}`,
    say: async (_r, _ctx, a) =>
      a.action === 'delete_receipt'
        ? `Deleted receipt from expense #${String(a.expense_id)}.`
        : `Deleted expense #${String(a.expense_id)}.`,
    async run(a, ctx) {
      const id = Number(a.expense_id);
      if (a.action === 'delete_receipt') {
        if (!ctx.on('receipts')) throw new ToolProblem('Receipts module is disabled.');
        await ok(ctx.api('DELETE', `/expenses/${id}/receipt`));
        return { deleted: 'receipt', expense_id: id };
      }
      await ok(ctx.api('DELETE', `/expenses/${id}`));
      return { deleted: 'expense', expense_id: id };
    },
  },
];
