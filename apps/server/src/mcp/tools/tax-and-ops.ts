import { z } from 'zod';
import { WORK_KINDS } from '@milewage/shared';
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

export const taxAndOpsTools: ToolSpec[] = [
  {
    name: 'read_tax',
    title: 'Read tax year estimate, deadlines, jar ledger, and vehicle deduction methods',
    description:
      'Reads the Tax Center estimate, filing deadlines, slip alerts (`GET /tax/{year}`), tax jar set-aside ledger (`GET /tax/{year}/jar`), and per-vehicle deduction methods (`standard_mileage` vs `actual_expenses`). Estimates only, never a tax filing.',
    scope: 'read',
    module: 'tax',
    input: z.object({
      year: zYear.optional().describe('Tax year (defaults to current calendar year).'),
      collected_cents: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Optional sales tax collected in minor units.'),
      vehicle_id: zId
        .optional()
        .describe('Optional single vehicle id to check deduction method for.'),
    }),
    async run(a, ctx) {
      const year = Number(a.year ?? new Date(ctx.now()).getUTCFullYear());
      const [estimate, jar, vehicles] = await Promise.all([
        ok(ctx.api('GET', `/tax/${year}${query(a, ['collected_cents'])}`)),
        ok(ctx.api('GET', `/tax/${year}/jar`)),
        a.vehicle_id
          ? Promise.resolve([{ id: Number(a.vehicle_id) }])
          : ok<Array<{ id: number }>>(ctx.api('GET', '/vehicles')),
      ]);
      const vehicleMethods = await Promise.all(
        vehicles.map((v) => ok(ctx.api('GET', `/vehicles/${v.id}/tax-years/${year}`))),
      );
      return {
        year,
        estimate,
        jar,
        vehicle_deduction_methods: vehicleMethods,
      };
    },
  },
  {
    name: 'manage_tax',
    title: 'Update tax year settings, tax jar set-asides, or vehicle deduction method',
    description:
      'Updates tax settings for a year: `update_tax_year` (`set_aside_bp` basis points where 2500 = 25%, `sales_tax_registered`, `pays_instalments`), `add_jar_entry` (positive to add, negative to withdraw from manual set-aside ledger), or `set_vehicle_method` (`standard_mileage` or `actual_expenses` for a vehicle and year).',
    scope: 'write',
    module: 'tax',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['update_tax_year', 'add_jar_entry', 'set_vehicle_method']),
      year: zYear,
      // update_tax_year
      set_aside_bp: z
        .number()
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe('Set-aside rate in basis points (e.g. 2500 = 25.00%).'),
      sales_tax_registered: z.boolean().optional(),
      pays_instalments: z.boolean().optional(),
      // add_jar_entry
      amount_cents: z
        .number()
        .int()
        .min(-1_000_000_000)
        .max(1_000_000_000)
        .optional()
        .describe('Non-zero signed minor units for `add_jar_entry`.'),
      entered_on: zDay.optional(),
      note: z.string().max(200).nullable().optional(),
      // set_vehicle_method
      vehicle_id: zId.optional(),
      method: z.enum(['standard_mileage', 'actual_expenses']).optional(),
    }),
    target: (_r, a) => `tax:${String(a.year)}`,
    say: async (_r, ctx, a) => {
      if (a.action === 'add_jar_entry' && typeof a.amount_cents === 'number') {
        return `Recorded tax jar entry (${await formatDriverMoney(ctx, a.amount_cents)}) for ${String(a.year)}.`;
      }
      return `Updated tax settings (${String(a.action)}) for ${String(a.year)}.`;
    },
    async run(a, ctx) {
      const year = Number(a.year);
      if (a.action === 'update_tax_year') {
        const body = pickDefined(a, [
          'action',
          'year',
          'amount_cents',
          'entered_on',
          'note',
          'vehicle_id',
          'method',
        ]);
        if (Object.keys(body).length === 0) {
          throw new ToolProblem(
            'Provide at least one tax year setting (`set_aside_bp`, `sales_tax_registered`, `pays_instalments`).',
          );
        }
        return ok(ctx.api('PUT', `/tax/${year}`, body));
      }
      if (a.action === 'add_jar_entry') {
        if (typeof a.amount_cents !== 'number' || a.amount_cents === 0) {
          throw new ToolProblem('Non-zero `amount_cents` is required for `add_jar_entry`.');
        }
        return ok(
          ctx.api('POST', `/tax/${year}/jar`, {
            amount_cents: a.amount_cents,
            ...(a.entered_on ? { entered_on: a.entered_on } : {}),
            ...(a.note !== undefined ? { note: a.note } : {}),
          }),
        );
      }
      if (!a.vehicle_id || !a.method) {
        throw new ToolProblem('`vehicle_id` and `method` are required for `set_vehicle_method`.');
      }
      return ok(
        ctx.api('PUT', `/vehicles/${Number(a.vehicle_id)}/tax-years/${year}`, {
          method: a.method,
        }),
      );
    },
  },
  {
    name: 'delete_tax_item',
    title: 'Delete a tax jar entry or reset a vehicle’s tax deduction method',
    description:
      'Deletes a manual tax jar ledger entry (`delete_jar_entry`) or resets a vehicle’s deduction method for a tax year back to the country default (`reset_vehicle_method`). Requires `admin` token scope.',
    scope: 'admin',
    module: 'tax',
    annotations: { destructiveHint: true, idempotentHint: true },
    input: z.object({
      action: z.enum(['delete_jar_entry', 'reset_vehicle_method']),
      jar_entry_id: zId.optional(),
      vehicle_id: zId.optional(),
      year: zYear.optional(),
    }),
    target: (_r, a) =>
      a.action === 'delete_jar_entry'
        ? `tax_jar:${String(a.jar_entry_id)}`
        : `vehicle_tax:${String(a.vehicle_id)}:${String(a.year)}`,
    say: async (_r, _ctx, a) => `Completed ${String(a.action)}.`,
    async run(a, ctx) {
      if (a.action === 'delete_jar_entry') {
        if (!a.jar_entry_id) throw new ToolProblem('`jar_entry_id` is required.');
        await ok(ctx.api('DELETE', `/tax/jar/${Number(a.jar_entry_id)}`));
        return { deleted: 'tax_jar_entry', id: Number(a.jar_entry_id) };
      }
      if (!a.vehicle_id || !a.year) {
        throw new ToolProblem('`vehicle_id` and `year` are required for `reset_vehicle_method`.');
      }
      await ok(ctx.api('DELETE', `/vehicles/${Number(a.vehicle_id)}/tax-years/${Number(a.year)}`));
      return { reset: 'vehicle_tax_year', vehicle_id: Number(a.vehicle_id), year: Number(a.year) };
    },
  },
  {
    name: 'export_report',
    title: 'Export mileage CSV, expenses report, tax summary, or accountant PDF',
    description:
      'Runs an enabled MileWage exporter (`csv`, `expenses`, `tax_summary`, or `pdf`). Text/CSV/JSON exports return inline; `pdf` returns metadata and base64 bytes (or writes directly to `save_to_path` when using the local `milewage-mcp` stdio CLI).',
    scope: 'read',
    module: 'exporters',
    input: z.object({
      exporter: z
        .enum(['csv', 'pdf', 'expenses', 'tax_summary'])
        .describe(
          'Exporter name (`csv` for shifts/trips, `pdf` for accountant report, `expenses`, or `tax_summary`).',
        ),
      from: zDay.optional(),
      to: zDay.optional(),
      year: zYear.optional(),
      level: z.enum(['shift', 'trip']).optional().describe('For `csv`: row granularity.'),
      vehicle_id: zId.optional(),
      shift_id: zId.optional(),
      category: z.string().max(40).optional().describe('For `expenses`: category filter.'),
      output_format: z
        .enum(['csv', 'json'])
        .optional()
        .describe('For `expenses` or `tax_summary`: output format.'),
      paper: z.enum(['letter', 'a4']).optional().describe('For `pdf`: page size.'),
      include_base64: z
        .boolean()
        .optional()
        .describe('For `pdf`: include base64 bytes in response (default true).'),
      save_to_path: z
        .string()
        .max(500)
        .optional()
        .describe(
          'Handled by local `milewage-mcp` stdio CLI: writes the exported file directly to disk.',
        ),
    }),
    async run(a, ctx) {
      const exporter = String(a.exporter);
      const qs = query(
        {
          from: a.from,
          to: a.to,
          year: a.year,
          level: a.level,
          vehicle_id: a.vehicle_id,
          shift_id: a.shift_id,
          category: a.category,
          format: a.output_format,
          paper: a.paper,
        },
        ['from', 'to', 'year', 'level', 'vehicle_id', 'shift_id', 'category', 'format', 'paper'],
      );
      const res = await okRaw(ctx.api('GET', `/exports/${exporter}${qs}`));
      const disposition = String(res.headers['content-disposition'] ?? '');
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `milewage-${exporter}`;
      if (exporter === 'pdf' || res.contentType.includes('pdf')) {
        const wantBase64 = a.include_base64 !== false || Boolean(a.save_to_path);
        return {
          exporter,
          filename,
          content_type: res.contentType,
          bytes: res.raw.length,
          ...(wantBase64 ? { base64_data: res.raw.toString('base64') } : {}),
        };
      }
      return {
        exporter,
        filename,
        content_type: res.contentType,
        bytes: res.raw.length,
        content: res.contentType.includes('json') ? res.body : res.raw.toString('utf8'),
      };
    },
  },
  {
    name: 'update_settings',
    title: 'Update owner preferences and server-stored settings',
    description:
      'Updates the owner’s preferences (`PATCH /settings`): display_name, country, region, currency, distance_unit, timezone, week_start, time_format, default_vehicle_id, stops_enabled, use_own_mileage_rate, help_enabled, update_check_enabled, diagnostics_level, raw_retention_days, or work_kinds. Requires `admin` token scope.',
    scope: 'admin',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({
      display_name: z.string().max(64).nullable().optional(),
      country: z.string().length(2).optional(),
      region: z.string().min(2).max(3).nullable().optional(),
      distance_unit: z.enum(['km', 'mi']).optional(),
      currency: z.string().length(3).optional(),
      timezone: z.string().min(1).max(64).optional(),
      week_start: z
        .union([z.literal(0), z.literal(1)])
        .optional()
        .describe('0 = Sunday, 1 = Monday.'),
      time_format: z.enum(['12h', '24h']).optional(),
      default_vehicle_id: zId.nullable().optional(),
      stops_enabled: z.boolean().optional(),
      use_own_mileage_rate: z.boolean().optional(),
      help_enabled: z.boolean().optional(),
      update_check_enabled: z.boolean().optional(),
      diagnostics_level: z.enum(['off', 'basic', 'verbose']).optional(),
      raw_retention_days: z.number().int().min(7).optional(),
      work_kinds: z.array(z.enum(WORK_KINDS)).optional(),
    }),
    target: () => 'settings',
    say: async (_r, _ctx, a) =>
      `Updated settings (${Object.keys(a)
        .filter((k) => a[k] !== undefined)
        .join(', ')}).`,
    async run(a, ctx) {
      const body = pickDefined(a);
      if (Object.keys(body).length === 0) {
        throw new ToolProblem('Provide at least one setting to update.');
      }
      const before = await ok(ctx.api('GET', '/settings'));
      const after = await ok(ctx.api('PATCH', '/settings', body));
      return { before, settings: after };
    },
  },
  {
    name: 'inspect_system',
    title:
      'Inspect server health, backups, paired devices, countries, diagnostics, or MCP audit log',
    description:
      'Reads operational status: `overview` (system status + container health checks), `countries` (supported countries and regions), `backups` (backup history), `devices` (paired phones), `diagnostics_health` (per-phone and server tracking health scores), `diagnostic_events`, `debug_bundle` (redacted support bundle), or `mcp_audit` (recent assistant mutations).',
    scope: 'read',
    input: z.object({
      target: z
        .enum([
          'overview',
          'countries',
          'backups',
          'devices',
          'diagnostics_health',
          'diagnostic_events',
          'debug_bundle',
          'mcp_audit',
        ])
        .default('overview'),
      src: z.enum(['phone_native', 'phone_js', 'server', 'web']).optional(),
      level: z.enum(['basic', 'verbose']).optional(),
      device_id: zId.optional(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().max(200).optional(),
    }),
    async run(a, ctx) {
      const target = String(a.target ?? 'overview');
      if (target === 'overview') {
        const [status, health] = await Promise.all([
          ok(ctx.api('GET', '/system/status')),
          ok(ctx.api('GET', '/health/checks')),
        ]);
        return { system_status: status, health_checks: health };
      }
      if (target === 'countries') return ok(ctx.api('GET', '/countries'));
      if (target === 'backups') return ok(ctx.api('GET', '/backups'));
      if (target === 'devices') {
        if (!ctx.on('devices')) throw new ToolProblem('Devices module is disabled.');
        return ok(ctx.api('GET', '/devices'));
      }
      if (target === 'mcp_audit') return ok(ctx.api('GET', '/mcp/audit'));
      if (!ctx.on('diagnostics')) throw new ToolProblem('Diagnostics module is disabled.');
      if (target === 'diagnostics_health') return ok(ctx.api('GET', '/diagnostics/health'));
      if (target === 'debug_bundle') return ok(ctx.api('GET', '/diagnostics/bundle'));
      return ok(
        ctx.api(
          'GET',
          `/diagnostics/events${query({ ...a, limit: a.limit ?? 50 }, ['src', 'level', 'device_id', 'limit', 'cursor'])}`,
        ),
      );
    },
  },
  {
    name: 'manage_system_and_devices',
    title: 'Run/download backups, check updates, or pair/rename/revoke phone devices',
    description:
      'Runs administrative server and device actions: `run_backup` (triggers a verified encrypted backup, max once per 15 min), `download_backup` (fetches encrypted `.db.gz.age` backup; supports `save_to_path` in `milewage-mcp` stdio), `ack_offsite_backup`, `check_updates` (checks GitHub releases now), `create_pairing_code` (mints a 10-minute phone pairing link/token), `rename_device`, or `revoke_device`. Requires `admin` token scope.',
    scope: 'admin',
    annotations: { destructiveHint: true, idempotentHint: false },
    input: z.object({
      action: z.enum([
        'run_backup',
        'download_backup',
        'ack_offsite_backup',
        'check_updates',
        'create_pairing_code',
        'rename_device',
        'revoke_device',
      ]),
      backup_id: zId.optional().describe('Backup id for `download_backup`.'),
      include_base64: z.boolean().optional(),
      save_to_path: z
        .string()
        .max(500)
        .optional()
        .describe(
          'Handled by local `milewage-mcp` stdio CLI: writes encrypted backup file directly to disk.',
        ),
      synced_elsewhere: z.boolean().optional().describe('For `ack_offsite_backup` (default true).'),
      base_url: z
        .string()
        .max(300)
        .optional()
        .describe('Optional server URL override for `create_pairing_code`.'),
      device_id: zId.optional().describe('Device id for `rename_device` or `revoke_device`.'),
      name: z.string().min(1).max(64).optional().describe('New phone name for `rename_device`.'),
    }),
    target: (_r, a) =>
      a.device_id
        ? `device:${String(a.device_id)}`
        : a.backup_id
          ? `backup:${String(a.backup_id)}`
          : `system:${String(a.action)}`,
    say: async (_r, _ctx, a) => `Completed system action "${String(a.action)}".`,
    async run(a, ctx) {
      const action = String(a.action);
      if (action === 'run_backup') return ok(ctx.api('POST', '/backups'));
      if (action === 'download_backup') {
        if (!a.backup_id) throw new ToolProblem('`backup_id` is required for `download_backup`.');
        const res = await okRaw(ctx.api('GET', `/backups/${Number(a.backup_id)}/download`));
        const disposition = String(res.headers['content-disposition'] ?? '');
        const filename =
          /filename="([^"]+)"/.exec(disposition)?.[1] ??
          `milewage-backup-${String(a.backup_id)}.db.gz.age`;
        const wantBase64 = Boolean(a.include_base64) || Boolean(a.save_to_path);
        return {
          backup_id: Number(a.backup_id),
          filename,
          bytes: res.raw.length,
          ...(wantBase64 ? { base64_data: res.raw.toString('base64') } : {}),
        };
      }
      if (action === 'ack_offsite_backup') {
        return ok(
          ctx.api('PUT', '/backups/offsite-ack', {
            synced_elsewhere: a.synced_elsewhere !== false,
          }),
        );
      }
      if (action === 'check_updates') return ok(ctx.api('POST', '/health/update-check'));
      if (!ctx.on('devices')) throw new ToolProblem('Devices module is disabled.');
      if (action === 'create_pairing_code') {
        return ok(ctx.api('POST', '/pairing-tokens', a.base_url ? { base_url: a.base_url } : {}));
      }
      if (!a.device_id) throw new ToolProblem(`\`device_id\` is required for "${action}".`);
      const id = Number(a.device_id);
      if (action === 'rename_device') {
        if (!a.name) throw new ToolProblem('`name` is required for `rename_device`.');
        return ok(ctx.api('PATCH', `/devices/${id}`, { name: a.name }));
      }
      await ok(ctx.api('DELETE', `/devices/${id}`));
      return { revoked: true, device_id: id };
    },
  },
];
