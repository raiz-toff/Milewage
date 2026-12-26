import { useState } from 'react';
import { Section } from '../ui/layout';
import { Button as UiButton } from '@/components/ui/button';
import type { FormEvent } from 'react';
import type { Schemas } from '../api/client';
import { errorText, put, useApiQuery, useChange } from '../api/query';
import { formatMoney, moneyInput, parseMoney } from '../format';
import { useConfirm } from '../ui/ConfirmDialog';
import type { Read } from '../shift/view';
import { EarningLedger } from './EarningLedger';
import { useSettings } from '../session';
import { Button, Field, FormError, SelectField } from '../ui/form';
import { PlatformBadge, PlatformName } from '../platforms/PlatformBadge';
import type { PlatformLike } from '../platforms/PlatformBadge';
import { builtinPlatform } from '@milewage/shared';

type Earnings = Schemas['ShiftEarnings'];

const EMPTY_FORM = {
  platform: '',
  gross: '',
  tips: '',
  bonus: '',
  orders: '',
};

/**
 * The driver's own total per platform for one shift (module `earnings`, 18 section 4.3). One
 * figure typed after the fact, never a tap per delivery. It replaces the sum of that platform's
 * stop labels, which stay visible below as the breakdown.
 */
export function ShiftEarnings({
  shift,
  earnings,
}: {
  shift: Schemas['Shift'];
  /** The shift's earnings from the shift record. */
  earnings: Read<Earnings>;
}) {
  const { currency, modules } = useSettings();
  const path = { ref: String(shift.id) };
  const data = earnings.data;
  const platforms = useApiQuery('/platforms', undefined, { enabled: modules.platforms }).data ?? [];
  const change = useChange();
  const confirm = useConfirm();
  const error = errorText(change, earnings);
  /** A save answers with the shift's earnings: shown at once; every other figure is read again. */
  const answered = (next: Earnings) => [put('/shifts/{ref}/earnings', { path }, next)];
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const known: PlatformLike[] =
    platforms.length > 0 ? platforms : [{ slug: 'other', label: 'Other' }];
  const options = known.map((p) => ({
    value: p.slug,
    label: p.label,
    icon: <PlatformBadge platform={p} />,
  }));
  const selectedPlatform = options.some((o) => o.value === form.platform)
    ? form.platform
    : options[0]!.value;

  const resetForm = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    const platform = selectedPlatform;
    const [gross, tips, bonus] = [form.gross, form.tips, form.bonus].map((t) =>
      parseMoney(t, currency),
    );
    if ([gross, tips, bonus].some((n) => !Number.isFinite(n) || n! < 0)) {
      return change.setError('Amounts must be zero or more.');
    }
    const saved = await change.run(
      (api) =>
        api.PUT('/shifts/{ref}/earnings/{platform}', {
          params: { path: { ...path, platform } },
          body: {
            gross_cents: gross!,
            tips_cents: tips!,
            bonus_cents: bonus!,
            orders: form.orders.trim() === '' ? null : Number(form.orders),
          },
        }),
      answered,
    );
    if (saved) resetForm();
  }

  /** A platform by slug: the driver's list, else the built-in name, else the slug itself. */
  const platformOf = (slug: string): PlatformLike =>
    known.find((p) => p.slug === slug) ?? { slug, label: builtinPlatform(slug)?.label ?? slug };
  const label = (slug: string) => platformOf(slug).label;

  const startEdit = (entry: Earnings['entries'][number]) => {
    const allZero = entry.gross_cents === 0 && entry.tips_cents === 0 && entry.bonus_cents === 0;
    setEditing(entry.platform);
    setForm({
      platform: entry.platform,
      gross:
        entry.gross_cents === 0 ? (allZero ? '0' : '') : moneyInput(entry.gross_cents, currency),
      tips: entry.tips_cents === 0 ? '' : moneyInput(entry.tips_cents, currency),
      bonus: entry.bonus_cents === 0 ? '' : moneyInput(entry.bonus_cents, currency),
      orders: entry.orders !== null ? String(entry.orders) : '',
    });
  };

  const remove = (platform: string) =>
    confirm.ask({
      title: 'Remove the entered total?',
      description: `The total you entered for ${label(platform)} is removed from this shift's earnings. This cannot be undone.`,
      confirmLabel: 'Remove total',
      action: async (run) => {
        const ok = await run(
          (api) =>
            api.DELETE('/shifts/{ref}/earnings/{platform}', {
              params: { path: { ...path, platform } },
            }),
          answered,
        );
        if (ok && editing === platform) resetForm();
        return ok;
      },
    });

  const breakdown = (r: Earnings['effective'][number]) => {
    const parts = [
      `Base pay ${formatMoney(r.gross_cents, currency)}`,
      `Tips ${formatMoney(r.tips_cents, currency)}`,
    ];
    if (r.bonus_cents > 0) parts.push(`Bonus ${formatMoney(r.bonus_cents, currency)}`);
    if (r.fees_cents !== 0) parts.push(`App fees ${formatMoney(r.fees_cents, currency)}`);
    if (r.adjustments_cents !== 0)
      parts.push(`Corrections ${formatMoney(r.adjustments_cents, currency)}`);
    return parts.join(' · ');
  };

  // Nothing yet: one line says so and how, and the less common lines wait behind a button.
  const none = data?.effective.length === 0;
  const hasLabels =
    data !== null && (data.labels.length > 0 || data.effective.some((r) => r.source === 'labels'));
  const emptyAmounts =
    form.gross.trim() === '' && form.tips.trim() === '' && form.bonus.trim() === '';
  return (
    <Section
      label="Earnings"
      title="Earnings"
      // The form follows the card's width, not the window's (the card can sit in a column).
      className="@container"
      description={
        none
          ? 'No earnings entered or labelled for this shift. Type the total the platform shows.'
          : undefined
      }
    >
      <FormError message={error} />
      {data === null || none ? null : (
        <ul className="divide-y divide-outline-variant">
          {data.effective.map((r) => {
            const entry = data.entries.find((x) => x.platform === r.platform);
            return (
              <li
                key={r.platform}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <PlatformName platform={platformOf(r.platform)}>
                      {label(r.platform)}: {formatMoney(r.total_cents, currency)}
                      {r.orders !== null
                        ? `, ${r.orders} ${r.orders === 1 ? 'order' : 'orders'}`
                        : ''}
                    </PlatformName>
                    <span className="text-body-small text-on-surface-variant">
                      {r.source === 'labels' ? 'from stop labels' : 'entered by you'}
                    </span>
                  </div>
                  <p className="text-body-small text-on-surface-variant tabular-nums">
                    {breakdown(r)}
                  </p>
                </div>
                {entry ? (
                  <div className="flex items-center gap-1">
                    <UiButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit entered total for ${label(r.platform)}`}
                      onClick={() => startEdit(entry)}
                    >
                      Edit
                    </UiButton>
                    <UiButton
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-error"
                      aria-label={`Remove entered total for ${label(r.platform)}`}
                      onClick={() => remove(r.platform)}
                    >
                      Remove
                    </UiButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <form
        // Two fields a row when narrow, four when wide; the platform takes two (it shows a badge
        // and a name, cut short in a narrow field) and the actions sit after the last field.
        className="grid max-w-2xl grid-cols-2 gap-3 *:first:col-span-2 @2xl:grid-cols-4"
        onSubmit={(e) => void save(e)}
      >
        <SelectField
          label="Platform"
          value={selectedPlatform}
          onChange={(v) => setForm({ ...form, platform: v })}
          options={options}
        />
        {(
          [
            ['gross', 'Base pay'],
            ['tips', 'Tips'],
            ['bonus', 'Bonus'],
            ['orders', 'Orders'],
          ] as const
        ).map(([k, text]) => (
          <Field
            key={k}
            label={text}
            inputMode="decimal"
            value={form[k]}
            onChange={(e) => setForm({ ...form, [k]: e.target.value })}
          />
        ))}
        <div className="col-span-2 flex flex-wrap items-center gap-2 self-center @2xl:col-span-2">
          <Button type="submit" variant="tonal" busy={change.busy} disabled={emptyAmounts}>
            {editing !== null ? `Update ${label(selectedPlatform)}` : 'Save total'}
          </Button>
          {editing !== null ? (
            <UiButton type="button" variant="ghost" onClick={resetForm}>
              Cancel
            </UiButton>
          ) : null}
        </div>
      </form>
      {none ? null : (
        <p className="text-body-small text-on-surface-variant">
          Enter the shift total from each platform. Empty boxes count as zero.
          {hasLabels ? ' An entered total replaces stop-label amounts for that platform.' : ''}
        </p>
      )}
      {data === null ? null : (
        <EarningLedger
          shiftId={shift.id}
          data={data}
          options={options}
          defaultPlatform={selectedPlatform}
          open={ledgerOpen}
          onOpenChange={setLedgerOpen}
        />
      )}
      {confirm.dialog}
    </Section>
  );
}
