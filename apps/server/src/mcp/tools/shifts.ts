import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { recalcReport } from '../../processing/recalc-report';
import {
  formatDistance,
  ok,
  parseTimeInput,
  query,
  toMetres,
  ToolProblem,
  zDay,
  zId,
  zLocalTime,
  zPlatformSlug,
  zShiftRef,
  type ToolSpec,
} from '../helpers';

const tripKind = z.enum(['active', 'deadhead', 'personal']);

export const shiftTools: ToolSpec[] = [
  {
    name: 'read_shifts',
    title: 'List, inspect, map, or dry-run recalculate shifts',
    description:
      'Reads shift data: `list` (filtered, cursor-paginated shifts), `get` (one shift hydrated with trips, detected stops, platform earnings, odometer readings, flags, and deduction), `route` (compact map route coordinates), or `preview_recalc` (dry-run comparison of stored totals vs current track-engine version, changing nothing).',
    scope: 'read',
    input: z.object({
      action: z.enum(['list', 'get', 'route', 'preview_recalc']).default('list'),
      shift: zShiftRef.optional().describe('Required for `get` and `route`.'),
      from: zDay
        .optional()
        .describe('Filter start date (`list`) or `since` date (`preview_recalc`).'),
      to: zDay.optional(),
      status: z.enum(['active', 'ended', 'finalized']).optional(),
      vehicle_id: zId.optional(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().max(200).optional(),
    }),
    async run(a, ctx) {
      const action = String(a.action ?? 'list');
      if (action === 'list') {
        return ok(
          ctx.api(
            'GET',
            `/shifts${query({ ...a, limit: a.limit ?? 25 }, ['from', 'to', 'status', 'vehicle_id', 'limit', 'cursor'])}`,
          ),
        );
      }
      if (action === 'preview_recalc') {
        const rows = recalcReport(ctx.db, { since: a.from as string | undefined });
        const compared = rows.filter((r) => !r.skipped);
        const differing = compared.filter((r) => r.changed);
        return {
          since: (a.from as string | undefined) ?? null,
          changed_nothing: true,
          compared_count: compared.length,
          differing_count: differing.length,
          skipped_count: rows.length - compared.length,
          shifts: rows,
        };
      }
      if (!a.shift) throw new ToolProblem('`shift` is required for this action.');
      const ref = encodeURIComponent(String(a.shift));
      if (action === 'route') {
        if (!ctx.on('tracking')) throw new ToolProblem('Tracking module is off.');
        return ok(ctx.api('GET', `/shifts/${ref}/route`));
      }
      const s = await ctx.settings();
      const stopsOn = Boolean(s.stops_enabled) && ctx.on('stops');
      const [shift, trips, stops, earnings, odometer] = await Promise.all([
        ok<{ id: number }>(ctx.api('GET', `/shifts/${ref}`)),
        ok(ctx.api('GET', `/shifts/${ref}/trips`)),
        stopsOn ? ok(ctx.api('GET', `/shifts/${ref}/stops`)) : null,
        ctx.on('earnings') ? ok(ctx.api('GET', `/shifts/${ref}/earnings`)) : null,
        ok<Array<{ shift_id: number | null }>>(ctx.api('GET', '/odometer')),
      ]);
      return {
        shift,
        trips,
        stops,
        earnings,
        odometer_readings: odometer.filter((r) => r.shift_id === shift.id),
      };
    },
  },
  {
    name: 'manage_shift',
    title: 'Start, end, log missed, edit, finalize, or recalculate a shift',
    description:
      'Creates or updates a shift: `start` (begins a running shift), `end` (ends a running shift), `create_missed` (one-step helper that creates an ended shift in the past and optionally attaches a manual trip with distance in the driver’s km/mi unit), `update` (notes, vehicle_id, or started_at/ended_at times), `finalize` (marks reviewed), or `recalculate` (re-runs current track engine on raw fixes).',
    scope: 'write',
    annotations: { destructiveHint: false, idempotentHint: false },
    input: z.object({
      action: z.enum(['start', 'end', 'create_missed', 'update', 'finalize', 'recalculate']),
      shift: zShiftRef
        .optional()
        .describe('Shift id or client_id (required for end, update, finalize, recalculate).'),
      vehicle_id: zId
        .optional()
        .describe('Vehicle id (defaults to default_vehicle_id when starting).'),
      started_at: zLocalTime.optional(),
      ended_at: zLocalTime.optional(),
      segmenter: z.enum(['stops', 'whole_shift']).optional(),
      notes: z.string().max(2000).nullable().optional(),
      distance: z
        .number()
        .positive()
        .optional()
        .describe('For `create_missed`: trip distance in the driver’s unit (km or mi).'),
      trip_kind: tripKind.optional().describe('For `create_missed`: defaults to "active".'),
      purpose: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('For `create_missed`: trip purpose (defaults to "Recorded shift").'),
      client_id: z.string().uuid().optional().describe('Optional idempotency UUID.'),
    }),
    target: (r, a) => {
      const id =
        (r as { id?: number; shift?: { id?: number } } | null)?.id ??
        (r as { shift?: { id?: number } } | null)?.shift?.id ??
        a.shift;
      return id ? `shift:${String(id)}` : null;
    },
    say: async (r, ctx, a) => {
      const s = await ctx.settings();
      const unit = String(s.distance_unit ?? 'km');
      const shift = ((r as { shift?: unknown })?.shift ?? r) as {
        id?: number;
        status?: string;
        total_m?: number | null;
        local_date?: string;
      };
      return `Shift #${shift.id ?? a.shift} (${a.action}): status=${shift.status ?? 'ok'}, date=${shift.local_date ?? '—'}, total=${formatDistance(shift.total_m, unit)}.`;
    },
    async run(a, ctx) {
      const s = await ctx.settings();
      const tz = String(s.timezone ?? 'UTC');
      const unit = String(s.distance_unit ?? 'km');
      const action = String(a.action);

      const resolveVehicleId = async (): Promise<number> => {
        if (a.vehicle_id) return Number(a.vehicle_id);
        if (typeof s.default_vehicle_id === 'number') return s.default_vehicle_id;
        const list = await ok<Array<{ id: number }>>(ctx.api('GET', '/vehicles'));
        if (list[0]) return list[0].id;
        throw new ToolProblem(
          'No active vehicle found. Create a vehicle first (`manage_vehicle`).',
        );
      };

      if (action === 'start') {
        const vehicleId = await resolveVehicleId();
        const startedAt = a.started_at
          ? parseTimeInput(a.started_at as string | number, tz)
          : ctx.now();
        return ok(
          ctx.api('POST', '/shifts', {
            client_id: (a.client_id as string | undefined) ?? randomUUID(),
            vehicle_id: vehicleId,
            started_at: startedAt,
            ...(a.segmenter ? { segmenter: a.segmenter } : {}),
            ...(typeof a.notes === 'string' ? { notes: a.notes } : {}),
          }),
        );
      }

      if (action === 'create_missed') {
        if (!a.started_at || !a.ended_at) {
          throw new ToolProblem('`started_at` and `ended_at` are required for `create_missed`.');
        }
        const vehicleId = await resolveVehicleId();
        const startedAt = parseTimeInput(a.started_at as string | number, tz);
        const endedAt = parseTimeInput(a.ended_at as string | number, tz);
        const started = await ok<{ id: number }>(
          ctx.api('POST', '/shifts', {
            client_id: (a.client_id as string | undefined) ?? randomUUID(),
            vehicle_id: vehicleId,
            started_at: startedAt,
            segmenter: (a.segmenter as string | undefined) ?? 'whole_shift',
            ...(typeof a.notes === 'string' ? { notes: a.notes } : {}),
          }),
        );
        let latestShift: unknown = await ok(
          ctx.api('POST', `/shifts/${started.id}/end`, { ended_at: endedAt }),
        );
        let manualTrip: unknown = null;
        if (typeof a.distance === 'number' && a.distance > 0) {
          const tripRes = await ok<{ trip: unknown; shift: unknown }>(
            ctx.api('PUT', `/shifts/${started.id}/trips/${randomUUID()}`, {
              kind: (a.trip_kind as string | undefined) ?? 'active',
              started_at: startedAt,
              ended_at: endedAt,
              distance_m: Math.max(1, toMetres(a.distance, unit)),
              purpose: (a.purpose as string | undefined) ?? 'Recorded shift',
              edited_at: ctx.now(),
            }),
          );
          manualTrip = tripRes.trip;
          latestShift = tripRes.shift;
        }
        return { shift: latestShift, manual_trip: manualTrip };
      }

      if (!a.shift) throw new ToolProblem(`\`shift\` is required for action "${action}".`);
      const ref = encodeURIComponent(String(a.shift));

      if (action === 'end') {
        const endedAt = a.ended_at ? parseTimeInput(a.ended_at as string | number, tz) : ctx.now();
        return ok(ctx.api('POST', `/shifts/${ref}/end`, { ended_at: endedAt }));
      }
      if (action === 'finalize') {
        return ok(ctx.api('POST', `/shifts/${ref}/finalize`));
      }
      if (action === 'recalculate') {
        return ok(ctx.api('POST', `/shifts/${ref}/recalculate`));
      }
      // action === 'update'
      const body: Record<string, unknown> = {};
      if (a.notes !== undefined) body.notes = a.notes;
      if (a.vehicle_id !== undefined) body.vehicle_id = Number(a.vehicle_id);
      if (a.started_at !== undefined)
        body.started_at = parseTimeInput(a.started_at as string | number, tz);
      if (a.ended_at !== undefined)
        body.ended_at = parseTimeInput(a.ended_at as string | number, tz);
      if (Object.keys(body).length === 0) {
        throw new ToolProblem(
          'Provide at least one field to update (`notes`, `vehicle_id`, `started_at`, `ended_at`).',
        );
      }
      const before = await ok(ctx.api('GET', `/shifts/${ref}`));
      const after = await ok(ctx.api('PATCH', `/shifts/${ref}`, body));
      return { before, shift: after };
    },
  },
  {
    name: 'manage_trips_and_stops',
    title: 'Add/edit manual trips, reclassify trips, or label detected stops',
    description:
      'Edits trips and detected stops inside an unfinalized shift: `add_manual_trip` (distance in driver’s km/mi unit), `update_manual_trip` (change distance/times/kind/purpose of a manual trip), `reclassify_trip` (change kind/purpose of any manual or auto trip by `trip_id` or `trip_key`), `label_stop` (mark a detected stop as pickup/dropoff/other with optional platform, place, payout_cents, tip_cents), or `clear_stop_label`.',
    scope: 'write',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({
      action: z.enum([
        'add_manual_trip',
        'update_manual_trip',
        'reclassify_trip',
        'label_stop',
        'clear_stop_label',
      ]),
      shift: zShiftRef
        .optional()
        .describe('Shift id or client_id (required except when `reclassify_trip` uses `trip_id`).'),
      trip_id: zId.optional().describe('Numeric trip id from `read_shifts`.'),
      trip_key: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('Deterministic `trip_key` (or manual trip UUID `client_id`).'),
      kind: tripKind.optional(),
      started_at: zLocalTime.optional(),
      ended_at: zLocalTime.optional(),
      distance: z
        .number()
        .positive()
        .optional()
        .describe('Manual trip distance in the driver’s unit (km or mi).'),
      purpose: z.string().min(1).max(200).optional(),
      stop_key: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('Detected `stop_key` from `read_shifts`.'),
      role: z.enum(['pickup', 'dropoff', 'other']).optional(),
      platform: zPlatformSlug.nullable().optional(),
      place: z.string().max(120).nullable().optional(),
      payout_cents: z.number().int().min(0).optional(),
      tip_cents: z.number().int().min(0).optional(),
      notes: z.string().max(2000).nullable().optional(),
    }),
    target: (_r, a) =>
      a.trip_id ? `trip:${String(a.trip_id)}` : a.shift ? `shift:${String(a.shift)}` : null,
    say: async (_r, _ctx, a) =>
      `Completed ${String(a.action)}${a.shift ? ` on shift ${String(a.shift)}` : ''}.`,
    async run(a, ctx) {
      const s = await ctx.settings();
      const tz = String(s.timezone ?? 'UTC');
      const unit = String(s.distance_unit ?? 'km');
      const action = String(a.action);

      if (action === 'add_manual_trip') {
        if (
          !a.shift ||
          !a.kind ||
          !a.started_at ||
          !a.ended_at ||
          typeof a.distance !== 'number' ||
          !a.purpose
        ) {
          throw new ToolProblem(
            '`shift`, `kind`, `started_at`, `ended_at`, `distance`, and `purpose` are required for `add_manual_trip`.',
          );
        }
        const ref = encodeURIComponent(String(a.shift));
        const clientId = a.trip_key ? String(a.trip_key) : randomUUID();
        return ok(
          ctx.api('PUT', `/shifts/${ref}/trips/${encodeURIComponent(clientId)}`, {
            kind: a.kind,
            started_at: parseTimeInput(a.started_at as string | number, tz),
            ended_at: parseTimeInput(a.ended_at as string | number, tz),
            distance_m: Math.max(1, toMetres(a.distance, unit)),
            purpose: a.purpose,
            edited_at: ctx.now(),
          }),
        );
      }

      if (action === 'update_manual_trip') {
        if (!a.shift) throw new ToolProblem('`shift` is required for `update_manual_trip`.');
        const ref = encodeURIComponent(String(a.shift));
        const trips = await ok<
          Array<{
            id: number;
            trip_key: string;
            source: string;
            kind: string;
            started_at: number;
            ended_at: number;
            distance_m: number;
            purpose: string;
            edited_at: number | null;
          }>
        >(ctx.api('GET', `/shifts/${ref}/trips`));
        const existing = trips.find(
          (t) =>
            (a.trip_id && t.id === Number(a.trip_id)) || (a.trip_key && t.trip_key === a.trip_key),
        );
        if (!existing)
          throw new ToolProblem('Manual trip not found on that shift (`trip_id` or `trip_key`).');
        if (existing.source !== 'manual') {
          throw new ToolProblem(
            'Auto-recorded trips cannot have their distance or times edited; use `reclassify_trip` to change `kind` or `purpose`.',
          );
        }
        const editedAt = Math.max(ctx.now(), (existing.edited_at ?? 0) + 1);
        return ok(
          ctx.api('PUT', `/shifts/${ref}/trips/${encodeURIComponent(existing.trip_key)}`, {
            kind: (a.kind as string | undefined) ?? existing.kind,
            started_at: a.started_at
              ? parseTimeInput(a.started_at as string | number, tz)
              : existing.started_at,
            ended_at: a.ended_at
              ? parseTimeInput(a.ended_at as string | number, tz)
              : existing.ended_at,
            distance_m:
              typeof a.distance === 'number'
                ? Math.max(1, toMetres(a.distance, unit))
                : existing.distance_m,
            purpose: (a.purpose as string | undefined) ?? existing.purpose,
            edited_at: editedAt,
          }),
        );
      }

      if (action === 'reclassify_trip') {
        if (!a.kind && !a.purpose) {
          throw new ToolProblem('Provide `kind` and/or `purpose` for `reclassify_trip`.');
        }
        if (a.trip_id) {
          const patch: Record<string, unknown> = {};
          if (a.kind) patch.kind = a.kind;
          if (a.purpose) patch.purpose = a.purpose;
          return ok(ctx.api('PATCH', `/trips/${Number(a.trip_id)}`, patch));
        }
        if (!a.shift || !a.trip_key || !a.kind || !a.purpose) {
          throw new ToolProblem(
            'Provide either `trip_id` (with `kind` and/or `purpose`) OR `shift` + `trip_key` + `kind` + `purpose`.',
          );
        }
        const ref = encodeURIComponent(String(a.shift));
        return ok(
          ctx.api(
            'PUT',
            `/shifts/${ref}/trip-overrides/${encodeURIComponent(String(a.trip_key))}`,
            {
              kind: a.kind,
              purpose: a.purpose,
              edited_at: ctx.now(),
            },
          ),
        );
      }

      if (!ctx.on('stops')) throw new ToolProblem('The stops module is disabled on this server.');
      if (!a.shift || !a.stop_key) {
        throw new ToolProblem('`shift` and `stop_key` are required for stop label actions.');
      }
      const ref = encodeURIComponent(String(a.shift));
      const stopKey = encodeURIComponent(String(a.stop_key));
      if (action === 'clear_stop_label') {
        return ok(ctx.api('DELETE', `/shifts/${ref}/stop-labels/${stopKey}`));
      }
      if (!a.role)
        throw new ToolProblem(
          '`role` ("pickup" | "dropoff" | "other") is required for `label_stop`.',
        );
      return ok(
        ctx.api('PUT', `/shifts/${ref}/stop-labels/${stopKey}`, {
          role: a.role,
          ...(a.platform !== undefined ? { platform: a.platform } : {}),
          ...(a.place !== undefined ? { place: a.place } : {}),
          ...(a.payout_cents !== undefined ? { payout_cents: a.payout_cents } : {}),
          ...(a.tip_cents !== undefined ? { tip_cents: a.tip_cents } : {}),
          ...(a.notes !== undefined ? { notes: a.notes } : {}),
          edited_at: ctx.now(),
        }),
      );
    },
  },
  {
    name: 'delete_shift_or_trip',
    title: 'Delete a shift or a manual trip',
    description:
      'Permanently deletes an ended/finalized shift (`delete_shift`, requires `confirm_recent: true` for shifts under 7 years old) or deletes a manual trip (`delete_manual_trip`). Requires `admin` token scope.',
    scope: 'admin',
    annotations: { destructiveHint: true, idempotentHint: true },
    input: z.object({
      action: z.enum(['delete_shift', 'delete_manual_trip']),
      shift: zShiftRef.optional().describe('Shift id or client_id for `delete_shift`.'),
      confirm_recent: z
        .boolean()
        .optional()
        .describe('Must be `true` to permanently delete a shift under 7 years old.'),
      trip_id: zId.optional().describe('Manual trip numeric id for `delete_manual_trip`.'),
    }),
    target: (_r, a) =>
      a.action === 'delete_shift' ? `shift:${String(a.shift)}` : `trip:${String(a.trip_id)}`,
    say: async (_r, _ctx, a) =>
      a.action === 'delete_shift'
        ? `Permanently deleted shift ${String(a.shift)}.`
        : `Deleted manual trip #${String(a.trip_id)}.`,
    async run(a, ctx) {
      if (a.action === 'delete_shift') {
        if (!a.shift) throw new ToolProblem('`shift` is required for `delete_shift`.');
        const ref = encodeURIComponent(String(a.shift));
        const qs = a.confirm_recent ? '?confirm_recent=true' : '';
        await ok(ctx.api('DELETE', `/shifts/${ref}${qs}`));
        return { deleted: 'shift', shift: a.shift };
      }
      if (!a.trip_id) throw new ToolProblem('`trip_id` is required for `delete_manual_trip`.');
      await ok(ctx.api('DELETE', `/trips/${Number(a.trip_id)}`));
      return { deleted: 'manual_trip', trip_id: a.trip_id };
    },
  },
];
