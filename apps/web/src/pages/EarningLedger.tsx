import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button as UiButton } from '@/components/ui/button';
import { put, useChange } from '../api/query';
import type { Schemas } from '../api/client';
import { formatMoney, parseMoney } from '../format';
import { useConfirm } from '../ui/ConfirmDialog';
import { useSettings } from '../session';
import { Button, Field, FormError, SelectField } from '../ui/form';
import type { PickOption } from '../ui/form';

type Earnings = Schemas['ShiftEarnings'];
type EntryType = Schemas['EarningEntryType'];

/** Words for each entry type (plan 22 section 3.2). */
export const ENTRY_LABELS: Record<EntryType, string> = {
  fare: 'Fare',
  tip: 'Tip',
  bonus: 'Bonus',
  cash_collected: 'Cash collected',
  commission: 'Commission',
  platform_fee: 'Platform fee',
  tax_withheld: 'Tax withheld',
  top_up: 'Top-up',
  payout: 'Payout',
  adjustment: 'Correction to pay',
};

/** Self-explanatory option labels for the Kind picker. */
const ENTRY_OPTION_LABELS: Record<EntryType, string> = {
  fare: 'Fare (adds to pay)',
  tip: 'Tip (adds to pay)',
  bonus: 'Bonus (adds to pay)',
  cash_collected: 'Cash collected from customer',
  commission: 'Commission (taken off pay)',
  platform_fee: 'Platform fee (taken off pay)',
  tax_withheld: 'Tax withheld by platform',
  top_up: 'Top-up paid to wallet',
  payout: 'Payout sent to bank',
  adjustment: 'Correction to pay',
};

const PLUS: EntryType[] = ['fare', 'tip', 'bonus', 'top_up'];
const PAY: EntryType[] = ['fare', 'tip', 'bonus'];

/**
 * The entries of each platform's row: cash orders, commission, fees, withheld tax, top-ups and
 * payouts (plan 22 section 6). The driver types a positive amount; the type gives the sign.
 */
export function EarningLedger({
  shiftId,
  data,
  options,
  defaultPlatform,
  open,
  onOpenChange,
}: {
  shiftId: number;
  data: Earnings;
  options: PickOption[];
  defaultPlatform?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { currency } = useSettings();
  const change = useChange();
  const confirm = useConfirm();
  const { error } = change;
  const [form, setForm] = useState({
    platform: '',
    type: 'commission' as EntryType,
    amount: '',
    adds: 'yes',
    note: '',
  });
  const money = (c: number) => formatMoney(c === 0 ? 0 : c, currency);
  const label = (slug: string) => options.find((o) => o.value === slug)?.label ?? slug;
  const platform = options.some((o) => o.value === form.platform)
    ? form.platform
    : defaultPlatform && options.some((o) => o.value === defaultPlatform)
      ? defaultPlatform
      : options[0]!.value;

  // Each change answers with the shift's earnings: shown at once, the rest is read again.
  const ref = String(shiftId);
  const shown = (next: Earnings) => [put('/shifts/{ref}/earnings', { path: { ref } }, next)];
  async function add(e: FormEvent) {
    e.preventDefault();
    const cents = parseMoney(form.amount, currency);
    if (!Number.isFinite(cents) || cents <= 0) return change.setError('Type an amount above zero.');
    const plus = form.type === 'adjustment' ? form.adds === 'yes' : PLUS.includes(form.type);
    const ok = await change.run(
      (api) =>
        api.POST('/shifts/{ref}/earnings/{platform}/entries', {
          params: { path: { ref, platform } },
          body: {
            type: form.type,
            amount_cents: plus ? cents : -cents,
            ...(form.note.trim() === '' ? {} : { note: form.note.trim() }),
          },
        }),
      shown,
    );
    if (ok) setForm({ ...form, amount: '', note: '' });
  }
  const remove = (p: string, id: number, text: string) =>
    confirm.ask({
      title: 'Remove this line?',
      description: `${text} is removed from this shift's earnings and your balance with ${label(p)}. This cannot be undone.`,
      confirmLabel: 'Remove line',
      action: (run) =>
        run(
          (api) =>
            api.DELETE('/shifts/{ref}/earnings/{platform}/entries/{id}', {
              params: { path: { ref, platform: p, id } },
            }),
          shown,
        ),
    });

  const rows = data.entries.filter((r) => r.ledger.some((x) => !PAY.includes(x.type)));
  return (
    <div
      className={
        rows.length > 0 || open ? 'space-y-3 border-t border-outline-variant pt-3' : 'space-y-3'
      }
    >
      {rows.map((r) => (
        <div key={r.platform} className="space-y-1">
          <p className="flex items-start gap-2 text-body-medium tabular-nums">
            {options.find((o) => o.value === r.platform)?.icon}
            <span>
              {label(r.platform)}: fees {money(-r.fees_cents)}, tax withheld{' '}
              {money(-r.tax_withheld_cents)}, cash collected {money(-r.cash_collected_cents)}.{' '}
              {r.balance_cents < 0
                ? `You owe the app ${money(-r.balance_cents)}.`
                : `Balance with the app: ${money(r.balance_cents)}.`}
            </span>
          </p>
          <ul className="text-body-medium text-on-surface-variant tabular-nums">
            {r.ledger.map((x) => {
              const text = `${ENTRY_LABELS[x.type]} ${money(x.amount_cents)}`;
              return (
                <li key={x.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    {text}
                    {x.note ? ` (${x.note})` : ''}
                  </span>
                  <UiButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-error"
                    aria-label={`Remove ${text}`}
                    onClick={() => remove(r.platform, x.id, text)}
                  >
                    Remove
                  </UiButton>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <FormError message={error} />
      {open ? (
        <>
          <form
            aria-label="Add a cash order, fee or payout line"
            className="grid max-w-2xl gap-3 @md:grid-cols-2 @2xl:grid-cols-4"
            onSubmit={(e) => void add(e)}
          >
            <SelectField
              label="Platform"
              value={platform}
              onChange={(v) => setForm({ ...form, platform: v })}
              options={options}
            />
            <SelectField
              label="Kind"
              value={form.type}
              onChange={(v) => setForm({ ...form, type: v as EntryType })}
              options={Object.entries(ENTRY_OPTION_LABELS).map(([value, text]) => ({
                value,
                label: text,
              }))}
            />
            {form.type === 'adjustment' ? (
              <SelectField
                label="Direction"
                value={form.adds}
                onChange={(v) => setForm({ ...form, adds: v })}
                options={[
                  { value: 'yes', label: 'Adds to pay' },
                  { value: 'no', label: 'Takes off pay' },
                ]}
              />
            ) : null}
            <Field
              label="Amount"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
            />
            <Field
              label="Note"
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
            <div className="flex flex-wrap items-center gap-2 @md:col-span-2 @2xl:col-span-4">
              <Button
                type="submit"
                variant="tonal"
                busy={change.busy}
                disabled={form.amount.trim() === ''}
              >
                Add line
              </Button>
              <UiButton type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Done
              </UiButton>
            </div>
          </form>
          <p className="text-body-small text-on-surface-variant">
            For cash orders, commission, fees, tax the app kept, top-ups and payouts. Type the
            amount without a sign. A cash order is a fare plus the cash you collected.
          </p>
        </>
      ) : (
        <UiButton
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 self-start text-on-surface-variant"
          onClick={() => onOpenChange(true)}
        >
          Add a cash order, fee or payout line
        </UiButton>
      )}
      {confirm.dialog}
    </div>
  );
}
