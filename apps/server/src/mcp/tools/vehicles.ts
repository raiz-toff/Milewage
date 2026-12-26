import { z } from 'zod';
import {
  formatDistance,
  ok,
  parseTimeInput,
  pickDefined,
  query,
  toMetres,
  ToolProblem,
  zDay,
  zId,
  zLocalTime,
  zShiftRef,
  type ToolSpec,
} from '../helpers';

const vehicleKind = z.enum(['car', 'motorcycle', 'van', 'bicycle', 'ebike', 'scooter', 'walking']);
const vehiclePower = z.enum(['gas', 'hybrid', 'ev', 'other']).nullable();
const vehicleOwnership = z.enum(['owned', 'financed', 'leased', 'rented']);

export const vehicleTools: ToolSpec[] = [
  {
    name: 'read_vehicles_and_rates',
    title: 'List vehicles, odometer readings, and own mileage rates',
    description:
      'Reads the driver’s vehicles (`include_archived` optional), odometer logbook readings (`shift_start`, `shift_end`, `year_start`, `year_end`), and dated own mileage rates.',
    scope: 'read',
    input: z.object({
      include_archived_vehicles: z.boolean().optional().default(true),
      vehicle_id: zId.optional().describe('Optional filter for odometer readings.'),
      odometer_kind: z.enum(['shift_start', 'shift_end', 'year_start', 'year_end']).optional(),
      from: zDay.optional().describe('Optional start date filter for odometer readings.'),
      to: zDay.optional().describe('Optional end date filter for odometer readings.'),
    }),
    async run(a, ctx) {
      const [vehicles, odometerReadings, ownRates] = await Promise.all([
        ok(
          ctx.api(
            'GET',
            `/vehicles?include_archived=${String(a.include_archived_vehicles !== false)}`,
          ),
        ),
        ok(
          ctx.api(
            'GET',
            `/odometer${query({ vehicle_id: a.vehicle_id, kind: a.odometer_kind, from: a.from, to: a.to }, ['vehicle_id', 'kind', 'from', 'to'])}`,
          ),
        ),
        ok(ctx.api('GET', '/own-mileage-rates')),
      ]);
      return {
        vehicles,
        odometer_readings: odometerReadings,
        own_mileage_rates: ownRates,
      };
    },
  },
  {
    name: 'manage_vehicle',
    title: 'Create, edit, archive, or unarchive a vehicle',
    description:
      'Creates a new vehicle (`create`) or updates/archives/unarchives an existing vehicle (`update`). Vehicles are archived rather than deleted so historical shifts stay intact.',
    scope: 'write',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['create', 'update']),
      id: zId.optional().describe('Vehicle id (required for `update`).'),
      name: z.string().min(1).max(64).optional(),
      kind: vehicleKind.optional(),
      make: z.string().max(64).nullable().optional(),
      model: z.string().max(64).nullable().optional(),
      year: z.number().int().min(1900).max(2100).nullable().optional(),
      plate: z.string().max(16).nullable().optional(),
      power: vehiclePower.optional(),
      ownership: vehicleOwnership.optional(),
      archived: z
        .boolean()
        .optional()
        .describe('For `update`: archive (`true`) or unarchive (`false`).'),
    }),
    target: (r, a) => {
      const id = (r as { id?: number } | null)?.id ?? a.id;
      return id ? `vehicle:${String(id)}` : null;
    },
    say: async (r, _ctx, a) => {
      const v = r as { id?: number; name?: string; kind?: string };
      return `Vehicle #${v.id ?? a.id} (${a.action}): ${v.name ?? ''} (${v.kind ?? ''}).`;
    },
    async run(a, ctx) {
      if (a.action === 'create') {
        if (!a.name || !a.kind)
          throw new ToolProblem('`name` and `kind` are required for `create`.');
        return ok(ctx.api('POST', '/vehicles', pickDefined(a, ['action', 'id', 'archived'])));
      }
      if (!a.id) throw new ToolProblem('`id` is required for `update`.');
      const body = pickDefined(a, ['action', 'id']);
      if (Object.keys(body).length === 0) {
        throw new ToolProblem('Provide at least one vehicle field to update.');
      }
      return ok(ctx.api('PATCH', `/vehicles/${Number(a.id)}`, body));
    },
  },
  {
    name: 'manage_odometer',
    title: 'Record or update shift and fiscal-year odometer readings',
    description:
      'Records or edits odometer readings with `reading` given in the driver’s configured distance unit (`km` or `mi`): `set_shift_reading` (`shift_start` or `shift_end` on a shift), `create_year_reading` (`year_start` or `year_end` on a vehicle), or `update_reading` (corrects an existing reading by `id`).',
    scope: 'write',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({
      action: z.enum(['set_shift_reading', 'create_year_reading', 'update_reading']),
      id: zId.optional().describe('Odometer reading id for `update_reading`.'),
      shift: zShiftRef.optional().describe('Shift id or client_id for `set_shift_reading`.'),
      vehicle_id: zId.optional().describe('Vehicle id for `create_year_reading`.'),
      kind: z.enum(['shift_start', 'shift_end', 'year_start', 'year_end']).optional(),
      reading: z
        .number()
        .nonnegative()
        .optional()
        .describe('Odometer reading in the driver’s unit (km or mi).'),
      recorded_at: zLocalTime.optional().describe('When read (defaults to now).'),
    }),
    target: (r, a) => {
      const id = (r as { id?: number } | null)?.id ?? a.id;
      return id ? `odometer:${String(id)}` : null;
    },
    say: async (r, ctx, a) => {
      const unit = String((await ctx.settings()).distance_unit ?? 'km');
      const row = r as { id?: number; kind?: string; reading_m?: number };
      return `Odometer #${row.id ?? a.id ?? ''} (${row.kind ?? a.action}): ${formatDistance(row.reading_m, unit)}.`;
    },
    async run(a, ctx) {
      const s = await ctx.settings();
      const tz = String(s.timezone ?? 'UTC');
      const unit = String(s.distance_unit ?? 'km');
      const action = String(a.action);

      if (action === 'set_shift_reading') {
        if (
          !a.shift ||
          (a.kind !== 'shift_start' && a.kind !== 'shift_end') ||
          typeof a.reading !== 'number'
        ) {
          throw new ToolProblem(
            '`shift`, `kind` ("shift_start" | "shift_end"), and `reading` are required for `set_shift_reading`.',
          );
        }
        const recordedAt = a.recorded_at
          ? parseTimeInput(a.recorded_at as string | number, tz)
          : ctx.now();
        return ok(
          ctx.api('PUT', `/shifts/${encodeURIComponent(String(a.shift))}/odometer/${a.kind}`, {
            reading_m: toMetres(a.reading, unit),
            recorded_at: recordedAt,
          }),
        );
      }

      if (action === 'create_year_reading') {
        if (
          !a.vehicle_id ||
          (a.kind !== 'year_start' && a.kind !== 'year_end') ||
          typeof a.reading !== 'number'
        ) {
          throw new ToolProblem(
            '`vehicle_id`, `kind` ("year_start" | "year_end"), and `reading` are required for `create_year_reading`.',
          );
        }
        const recordedAt = a.recorded_at
          ? parseTimeInput(a.recorded_at as string | number, tz)
          : ctx.now();
        return ok(
          ctx.api('POST', '/odometer', {
            vehicle_id: Number(a.vehicle_id),
            kind: a.kind,
            reading_m: toMetres(a.reading, unit),
            recorded_at: recordedAt,
          }),
        );
      }

      if (!a.id) throw new ToolProblem('`id` is required for `update_reading`.');
      const body: Record<string, unknown> = {};
      if (typeof a.reading === 'number') body.reading_m = toMetres(a.reading, unit);
      if (a.recorded_at !== undefined) {
        body.recorded_at = parseTimeInput(a.recorded_at as string | number, tz);
      }
      if (Object.keys(body).length === 0) {
        throw new ToolProblem('Provide `reading` and/or `recorded_at` for `update_reading`.');
      }
      return ok(ctx.api('PATCH', `/odometer/${Number(a.id)}`, body));
    },
  },
  {
    name: 'manage_own_mileage_rate',
    title: 'Create or update a dated own mileage rate',
    description:
      'Creates (`create`) or updates (`update`) one of the driver’s dated mileage rates (`cents_per_unit`, e.g. 70 for $0.70/km or 72.5 for $0.725/mi, with optional two-step tier `threshold_units` and `cents_per_unit_after`). Note: to activate own rates over official country rates, `use_own_mileage_rate` in `update_settings` must be true.',
    scope: 'write',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['create', 'update']),
      id: zId.optional().describe('Rate id (required for `update`).'),
      effective_from: zDay
        .nullable()
        .optional()
        .describe('YYYY-MM-DD when this rate starts, or `null` for "from the start".'),
      cents_per_unit: z
        .number()
        .positive()
        .max(100_000)
        .optional()
        .describe('Minor currency units per km or mi (e.g. 72 for 72 cents, 72.5 for 72.5 cents).'),
      unit: z.enum(['km', 'mi']).optional(),
      note: z.string().max(200).nullable().optional(),
      threshold_units: z
        .number()
        .int()
        .min(1)
        .max(1_000_000)
        .nullable()
        .optional()
        .describe('Optional tier threshold in `unit` (e.g. 5000 for first 5,000 km).'),
      cents_per_unit_after: z
        .number()
        .positive()
        .max(100_000)
        .nullable()
        .optional()
        .describe('Minor currency units per km or mi after `threshold_units`.'),
    }),
    target: (r, a) => {
      const id = (r as { id?: number } | null)?.id ?? a.id;
      return id ? `own_rate:${String(id)}` : null;
    },
    say: async (r, _ctx, a) => {
      const row = r as {
        id?: number;
        cents_per_unit?: number;
        unit?: string;
        effective_from?: string | null;
      };
      return `Saved own mileage rate #${row.id ?? a.id}: ${row.cents_per_unit ?? ''} minor/${row.unit ?? ''} (from ${row.effective_from ?? 'start'}).`;
    },
    async run(a, ctx) {
      if (a.action === 'create') {
        if (typeof a.cents_per_unit !== 'number') {
          throw new ToolProblem('`cents_per_unit` is required for `create`.');
        }
        const defaultUnit = String((await ctx.settings()).distance_unit ?? 'km');
        return ok(
          ctx.api('POST', '/own-mileage-rates', {
            effective_from: a.effective_from === undefined ? null : a.effective_from,
            cents_per_unit: a.cents_per_unit,
            unit: (a.unit as string | undefined) ?? defaultUnit,
            ...(a.note !== undefined ? { note: a.note } : {}),
            ...(a.threshold_units !== undefined ? { threshold_units: a.threshold_units } : {}),
            ...(a.cents_per_unit_after !== undefined
              ? { cents_per_unit_after: a.cents_per_unit_after }
              : {}),
          }),
        );
      }
      if (!a.id) throw new ToolProblem('`id` is required for `update`.');
      const body = pickDefined(a, ['action', 'id']);
      if (Object.keys(body).length === 0) {
        throw new ToolProblem('Provide at least one rate field to update.');
      }
      return ok(ctx.api('PATCH', `/own-mileage-rates/${Number(a.id)}`, body));
    },
  },
  {
    name: 'delete_odometer_or_rate',
    title: 'Delete an odometer reading or an own mileage rate',
    description:
      'Deletes an odometer reading (`delete_odometer_reading`, refused if its shift is finalized) or deletes a dated own mileage rate (`delete_own_mileage_rate`). Requires `admin` token scope.',
    scope: 'admin',
    annotations: { destructiveHint: true, idempotentHint: true },
    input: z.object({
      action: z.enum(['delete_odometer_reading', 'delete_own_mileage_rate']),
      id: zId,
    }),
    target: (_r, a) =>
      a.action === 'delete_odometer_reading'
        ? `odometer:${String(a.id)}`
        : `own_rate:${String(a.id)}`,
    say: async (_r, _ctx, a) =>
      a.action === 'delete_odometer_reading'
        ? `Deleted odometer reading #${String(a.id)}.`
        : `Deleted own mileage rate #${String(a.id)}.`,
    async run(a, ctx) {
      const id = Number(a.id);
      if (a.action === 'delete_odometer_reading') {
        await ok(ctx.api('DELETE', `/odometer/${id}`));
        return { deleted: 'odometer_reading', id };
      }
      await ok(ctx.api('DELETE', `/own-mileage-rates/${id}`));
      return { deleted: 'own_mileage_rate', id };
    },
  },
];
