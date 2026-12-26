import { z } from 'zod';
import { ENTRY_TYPES } from '../../db';
import {
  formatDriverMoney,
  ok,
  pickDefined,
  ToolProblem,
  zId,
  zPlatformSlug,
  zShiftRef,
  type ToolSpec,
} from '../helpers';

export const earningsTools: ToolSpec[] = [
  {
    name: 'read_earnings_and_platforms',
    title: 'List platforms or inspect shift earnings',
    description:
      'Reads the driver’s configured platforms (`GET /platforms`) and/or a specific shift’s earnings breakdown across platforms, ledger entries, and stop labels (`GET /shifts/{ref}/earnings`).',
    scope: 'read',
    input: z.object({
      shift: zShiftRef
        .optional()
        .describe('Optional shift id or client_id to read shift earnings for.'),
      include_inactive_platforms: z
        .boolean()
        .optional()
        .describe('Include deactivated platforms in the platforms list (default true).'),
    }),
    async run(a, ctx) {
      const includeInactive = a.include_inactive_platforms !== false;
      const [platforms, shiftEarnings] = await Promise.all([
        ctx.on('platforms')
          ? ok(ctx.api('GET', `/platforms?include_inactive=${String(includeInactive)}`))
          : null,
        a.shift && ctx.on('earnings')
          ? ok(ctx.api('GET', `/shifts/${encodeURIComponent(String(a.shift))}/earnings`))
          : null,
      ]);
      return { platforms, shift_earnings: shiftEarnings };
    },
  },
  {
    name: 'manage_earnings',
    title: 'Set shift platform totals or add an earning ledger entry',
    description:
      'Records earnings on an ended or finalized shift: `set_platform_total` sets gross/tips/bonus/orders/online_min for one platform; `add_entry` appends a signed ledger entry (`fare`, `tip`, `bonus`, `top_up` must be > 0; `commission`, `platform_fee`, `tax_withheld`, `cash_collected`, `payout` must be < 0; `adjustment` may be positive or negative) in minor currency units.',
    scope: 'write',
    module: 'earnings',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['set_platform_total', 'add_entry']),
      shift: zShiftRef,
      platform: zPlatformSlug,
      // set_platform_total fields
      gross_cents: z.number().int().min(0).max(1_000_000_000).optional(),
      tips_cents: z.number().int().min(0).max(1_000_000_000).optional(),
      bonus_cents: z.number().int().min(0).max(1_000_000_000).optional(),
      orders: z.number().int().min(0).max(10_000).nullable().optional(),
      online_min: z.number().int().min(0).max(1440).nullable().optional(),
      notes: z.string().max(2000).nullable().optional(),
      // add_entry fields
      type: z.enum(ENTRY_TYPES).optional().describe('Required for `add_entry`.'),
      amount_cents: z
        .number()
        .int()
        .min(-1_000_000_000)
        .max(1_000_000_000)
        .optional()
        .describe(
          'Signed integer minor units for `add_entry` (negative for fees/commissions/payouts).',
        ),
      note: z.string().max(2000).nullable().optional(),
    }),
    target: (_r, a) => `shift:${String(a.shift)}/earnings:${String(a.platform)}`,
    say: async (_r, ctx, a) => {
      if (a.action === 'add_entry' && typeof a.amount_cents === 'number') {
        return `Added ${String(a.type)} (${await formatDriverMoney(ctx, a.amount_cents)}) on ${String(a.platform)} for shift ${String(a.shift)}.`;
      }
      return `Updated ${String(a.platform)} earnings total on shift ${String(a.shift)}.`;
    },
    async run(a, ctx) {
      const ref = encodeURIComponent(String(a.shift));
      const platform = encodeURIComponent(String(a.platform));
      if (a.action === 'set_platform_total') {
        const body = pickDefined(a, [
          'action',
          'shift',
          'platform',
          'type',
          'amount_cents',
          'note',
        ]);
        return ok(ctx.api('PUT', `/shifts/${ref}/earnings/${platform}`, body));
      }
      if (!a.type || typeof a.amount_cents !== 'number') {
        throw new ToolProblem('`type` and `amount_cents` are required for `add_entry`.');
      }
      return ok(
        ctx.api('POST', `/shifts/${ref}/earnings/${platform}/entries`, {
          type: a.type,
          amount_cents: a.amount_cents,
          ...(a.note !== undefined ? { note: a.note } : {}),
        }),
      );
    },
  },
  {
    name: 'manage_platform',
    title: 'Create a custom platform or configure a built-in platform',
    description:
      'Creates a custom platform (`label` allowed only on custom slugs) or updates a built-in/custom platform’s `active`, `sort`, `color` (#rrggbb lowercase), `emoji`, and `hourly_target_cents`.',
    scope: 'write',
    module: 'platforms',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({
      slug: zPlatformSlug,
      label: z
        .string()
        .min(1)
        .max(40)
        .optional()
        .describe(
          'Display label (custom platforms only; built-in platforms keep their official label).',
        ),
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/)
        .nullable()
        .optional()
        .describe('Lowercase hex colour like "#16a34a", or null.'),
      emoji: z.string().max(8).nullable().optional(),
      active: z.boolean().optional(),
      sort: z.number().int().min(0).max(10000).optional(),
      hourly_target_cents: z.number().int().min(0).nullable().optional(),
    }),
    target: (_r, a) => `platform:${String(a.slug)}`,
    say: async (_r, _ctx, a) => `Saved platform "${String(a.slug)}".`,
    async run(a, ctx) {
      const slug = encodeURIComponent(String(a.slug));
      const body = pickDefined(a, ['slug']);
      return ok(ctx.api('PUT', `/platforms/${slug}`, body));
    },
  },
  {
    name: 'delete_earnings_or_platform',
    title: 'Delete an earning entry, platform shift total, or custom platform',
    description:
      'Removes a single earning ledger entry (`delete_entry`), clears a platform’s typed row on a shift (`clear_platform_total`), or deletes an unused custom platform / resets a built-in platform override (`delete_platform`). Requires `admin` token scope.',
    scope: 'admin',
    annotations: { destructiveHint: true, idempotentHint: true },
    input: z.object({
      action: z.enum(['delete_entry', 'clear_platform_total', 'delete_platform']),
      shift: zShiftRef.optional(),
      platform: zPlatformSlug,
      entry_id: zId.optional().describe('Ledger entry id for `delete_entry`.'),
    }),
    target: (_r, a) =>
      a.action === 'delete_platform'
        ? `platform:${String(a.platform)}`
        : `shift:${String(a.shift)}/earnings:${String(a.platform)}`,
    say: async (_r, _ctx, a) => `Completed ${String(a.action)} for ${String(a.platform)}.`,
    async run(a, ctx) {
      const platform = encodeURIComponent(String(a.platform));
      if (a.action === 'delete_platform') {
        if (!ctx.on('platforms')) throw new ToolProblem('Platforms module is disabled.');
        await ok(ctx.api('DELETE', `/platforms/${platform}`));
        return { deleted: 'platform', platform: a.platform };
      }
      if (!ctx.on('earnings')) throw new ToolProblem('Earnings module is disabled.');
      if (!a.shift) throw new ToolProblem('`shift` is required.');
      const ref = encodeURIComponent(String(a.shift));
      if (a.action === 'clear_platform_total') {
        return ok(ctx.api('DELETE', `/shifts/${ref}/earnings/${platform}`));
      }
      if (!a.entry_id) throw new ToolProblem('`entry_id` is required for `delete_entry`.');
      return ok(
        ctx.api('DELETE', `/shifts/${ref}/earnings/${platform}/entries/${Number(a.entry_id)}`),
      );
    },
  },
];
