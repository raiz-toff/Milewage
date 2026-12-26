// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { parseMoney } from '../src/format';
import { confirmYes, pick, renderApp, settingsFixture, signedIn } from './support/kit';

afterEach(cleanup);

const shift = (status = 'ended') => ({
  id: 1,
  client_id: '00000000-0000-4000-8000-000000000001',
  vehicle_id: 1,
  status,
  segmenter: 'whole_shift',
  started_at: 1_700_000_000_000,
  ended_at: status === 'active' ? null : 1_700_003_600_000,
  local_date: '2023-11-14',
  total_m: 5000,
  active_m: null,
  deadhead_m: null,
  personal_m: 5000,
  calc_version: 3,
  calculated_at: 1,
  notes: null,
  deduction_cents: null,
  flags: [],
});
const empty = { entries: [], labels: [], effective: [] };
const typed = {
  entries: [
    {
      platform: 'doordash',
      gross_cents: 3000,
      tips_cents: 500,
      bonus_cents: 0,
      fees_cents: 0,
      adjustments_cents: 0,
      total_cents: 3500,
      tax_withheld_cents: 0,
      cash_collected_cents: 0,
      balance_cents: 3500,
      orders: 7,
      online_min: null,
      notes: null,
      source: 'manual',
      edited_at: 1,
      ledger: [
        { id: 1, type: 'fare', amount_cents: 3000, note: null, created_at: 1 },
        { id: 2, type: 'tip', amount_cents: 500, note: null, created_at: 1 },
      ],
    },
  ],
  labels: [],
  effective: [
    {
      platform: 'doordash',
      gross_cents: 3000,
      tips_cents: 500,
      bonus_cents: 0,
      fees_cents: 0,
      adjustments_cents: 0,
      tax_withheld_cents: 0,
      total_cents: 3500,
      orders: 7,
      source: 'entered',
    },
  ],
};

const typedWithBonus = {
  entries: [
    {
      ...typed.entries[0]!,
      gross_cents: 4000,
      tips_cents: 800,
      bonus_cents: 400,
      total_cents: 5200,
      balance_cents: 5200,
      orders: 9,
      ledger: [
        { id: 1, type: 'fare', amount_cents: 4000, note: null, created_at: 1 },
        { id: 2, type: 'tip', amount_cents: 800, note: null, created_at: 1 },
        { id: 5, type: 'bonus', amount_cents: 400, note: null, created_at: 1 },
      ],
    },
  ],
  labels: [],
  effective: [
    {
      ...typed.effective[0]!,
      gross_cents: 4000,
      tips_cents: 800,
      bonus_cents: 400,
      total_cents: 5200,
      orders: 9,
    },
  ],
};

const fromLabels = {
  entries: [],
  labels: [
    {
      platform: 'doordash',
      gross_cents: 2200,
      tips_cents: 300,
      bonus_cents: 0,
      orders: 3,
    },
  ],
  effective: [
    {
      platform: 'doordash',
      gross_cents: 2200,
      tips_cents: 300,
      bonus_cents: 0,
      fees_cents: 0,
      adjustments_cents: 0,
      tax_withheld_cents: 0,
      total_cents: 2500,
      orders: 3,
      source: 'labels',
    },
  ],
};

/** The typed row after a cash order: commission 20.00 taken, 100.00 collected in cash. */
const cash = (() => {
  const row = typed.entries[0]!;
  return {
    ...typed,
    entries: [
      {
        ...row,
        fees_cents: -2000,
        total_cents: 1500,
        cash_collected_cents: -10_000,
        balance_cents: -8500,
        ledger: [
          ...row.ledger,
          { id: 3, type: 'cash_collected', amount_cents: -10_000, note: 'trip 4', created_at: 2 },
          { id: 4, type: 'commission', amount_cents: -2000, note: null, created_at: 2 },
        ],
      },
    ],
  };
})();

const defaultPlatforms = [
  {
    slug: 'doordash',
    label: 'DoorDash',
    custom: false,
    color: null,
    emoji: null,
    active: true,
    sort: 0,
    hourly_target_cents: null,
  },
];

function open(
  over: {
    earnings?: boolean;
    status?: string;
    start?: object;
    platforms?: typeof defaultPlatforms;
    putResult?: object;
  } = {},
) {
  let current: object = over.start ?? empty;
  return renderApp(
    {
      ...signedIn(settingsFixture({ modules: { earnings: over.earnings ?? true, stops: false } })),
      'GET /shifts/1': () => ({ body: shift(over.status) }),
      'GET /shifts/1/route': () => ({ body: { source: 'raw', t: [], lat_e7: [], lon_e7: [] } }),
      'GET /odometer': () => ({ body: [] }),
      'GET /shifts/1/trips': () => ({ body: [] }),
      'GET /shifts/1/earnings': () => ({ body: current }),
      'PUT /shifts/1/earnings/doordash': () => ({ body: (current = over.putResult ?? typed) }),
      'DELETE /shifts/1/earnings/doordash': () => ({ body: (current = empty) }),
      'POST /shifts/1/earnings/doordash/entries': () => ({ body: (current = cash) }),
      'DELETE /shifts/1/earnings/doordash/entries/4': () => ({ body: (current = typed) }),
      'GET /platforms': () => ({ body: over.platforms ?? defaultPlatforms }),
    },
    '/shifts/1',
  );
}

describe('shift earnings block (module earnings)', () => {
  it('types a total in dollars, sends whole cents, shows breakdown, and removes it', async () => {
    const s = open();
    expect(await screen.findByText(/No earnings entered or labelled/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Base pay'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Tips'), { target: { value: '5.00' } });
    fireEvent.change(screen.getByLabelText('Orders'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save total' }));
    const row = (await screen.findByText(/DoorDash: \$35\.00, 7 orders/)).closest('li')!;
    // The row and the platform select show the badge (plan 25).
    expect(row.querySelector('[data-platform="doordash"]')).not.toBeNull();
    expect(within(row).getByText('Base pay $30.00 · Tips $5.00')).toBeTruthy();
    expect(
      screen.getByLabelText('Platform').querySelector('[data-platform="doordash"]'),
    ).not.toBeNull();
    // Helper text omits stop-label jargon when no stop labels exist.
    expect(
      screen.getByText('Enter the shift total from each platform. Empty boxes count as zero.'),
    ).toBeTruthy();
    expect(screen.queryByText(/replaces stop-label amounts/)).toBeNull();
    // Ledger add-line form stays collapsed after saving a shift total.
    expect(screen.queryByLabelText('Amount')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Add a cash order, fee or payout line' }),
    ).toBeTruthy();
    expect(s.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      gross_cents: 3000,
      tips_cents: 500,
      bonus_cents: 0,
      orders: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: /Remove entered total for DoorDash/ }));
    await confirmYes('Remove total');
    expect(await screen.findByText(/No earnings entered or labelled/)).toBeTruthy();
  });

  it('defaults to the first active platform instead of other', async () => {
    const platforms = [
      { ...defaultPlatforms[0]!, slug: 'doordash', label: 'DoorDash', sort: 0 },
      { ...defaultPlatforms[0]!, slug: 'other', label: 'Other', sort: 1 },
    ];
    const s = open({ platforms });
    await screen.findByText(/No earnings entered or labelled/);
    await waitFor(() =>
      expect(
        screen.getByLabelText('Platform').querySelector('[data-platform="doordash"]'),
      ).not.toBeNull(),
    );
    fireEvent.change(screen.getByLabelText('Base pay'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save total' }));
    await waitFor(() =>
      expect(
        s.calls.some((c) => c.method === 'PUT' && c.path === '/shifts/1/earnings/doordash'),
      ).toBe(true),
    );
  });

  it('shows the bonus breakdown and explains stop-label replacement when labels exist', async () => {
    open({ start: typedWithBonus });
    const row = (await screen.findByText(/DoorDash: \$52\.00, 9 orders/)).closest('li')!;
    expect(within(row).getByText('Base pay $40.00 · Tips $8.00 · Bonus $4.00')).toBeTruthy();
    cleanup();

    open({ start: fromLabels });
    await screen.findByText(/DoorDash: \$25\.00, 3 orders/);
    expect(screen.getByText(/An entered total replaces stop-label amounts/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit entered total/ })).toBeNull();
  });

  it('edits an entered total in place with Cancel and Update', async () => {
    const s = open({ start: typed, putResult: typedWithBonus });
    const editBtn = await screen.findByRole('button', { name: 'Edit entered total for DoorDash' });
    fireEvent.click(editBtn);

    expect((screen.getByLabelText('Base pay') as HTMLInputElement).value).toBe('30.00');
    expect((screen.getByLabelText('Tips') as HTMLInputElement).value).toBe('5.00');
    expect((screen.getByLabelText('Bonus') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Orders') as HTMLInputElement).value).toBe('7');
    expect(screen.getByRole('button', { name: 'Update DoorDash' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((screen.getByLabelText('Base pay') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Tips') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Orders') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Save total' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit entered total for DoorDash' }));
    fireEvent.change(screen.getByLabelText('Base pay'), { target: { value: '40.00' } });
    fireEvent.change(screen.getByLabelText('Tips'), { target: { value: '8.00' } });
    fireEvent.change(screen.getByLabelText('Bonus'), { target: { value: '4.00' } });
    fireEvent.change(screen.getByLabelText('Orders'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update DoorDash' }));

    expect(await screen.findByText(/DoorDash: \$52\.00, 9 orders/)).toBeTruthy();
    expect(s.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      gross_cents: 4000,
      tips_cents: 800,
      bonus_cents: 400,
      orders: 9,
    });
    expect(screen.getByRole('button', { name: 'Save total' })).toBeTruthy();
    expect((screen.getByLabelText('Base pay') as HTMLInputElement).value).toBe('');
  });

  it('refuses a negative amount without calling the server', async () => {
    const s = open();
    await screen.findByText(/No earnings entered/);
    fireEvent.change(screen.getByLabelText('Base pay'), { target: { value: '-3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save total' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/zero or more/);
    expect(s.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('is absent when the module is off or the shift is still active', async () => {
    const off = open({ earnings: false });
    await screen.findByRole('heading', { name: /Nov 14, 2023/ });
    expect(screen.queryByRole('region', { name: 'Earnings' })).toBeNull();
    expect(off.calls.some((c) => c.path.endsWith('/earnings'))).toBe(false);
    cleanup();
    open({ status: 'active' });
    await screen.findByRole('heading', { name: /Nov 14, 2023/ });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Earnings' })).toBeNull());
  });

  it('keeps recorded non-pay ledger summaries visible while the add-line form is collapsed', async () => {
    open({ start: cash });
    expect(await screen.findByText(/You owe the app \$85\.00/)).toBeTruthy();
    expect(screen.getByText(/Cash collected -\$100\.00 \(trip 4\)/)).toBeTruthy();
    expect(screen.queryByLabelText('Amount')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Add a cash order, fee or payout line' }),
    ).toBeTruthy();
  });

  it('adds a line with the sign of its kind, shows what is owed, and removes a line', async () => {
    const s = open({ start: typed });
    expect(await screen.findByText(/DoorDash: \$35\.00/)).toBeTruthy();
    expect(screen.queryByLabelText('Amount')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a cash order, fee or payout line' }));
    const ledgerForm = screen.getByRole('form', { name: 'Add a cash order, fee or payout line' });
    expect(
      within(ledgerForm).getByLabelText('Platform').querySelector('[data-platform]'),
    ).not.toBeNull();
    expect(screen.queryByText(/Balance with the app|You owe the app/)).toBeNull(); // a plain row
    pick('Kind', 'commission');
    fireEvent.change(within(ledgerForm).getByLabelText('Amount'), { target: { value: '20' } });
    fireEvent.click(within(ledgerForm).getByRole('button', { name: 'Add line' }));
    const owed = await screen.findByText(/You owe the app \$85\.00/);
    expect(owed.closest('p')!.querySelector('[data-platform="doordash"]')).not.toBeNull();
    expect(screen.getByText(/Cash collected -\$100\.00 \(trip 4\)/)).toBeTruthy();
    expect(s.calls.find((c) => c.method === 'POST')?.body).toEqual({
      type: 'commission',
      amount_cents: -2000,
    });
    pick('Kind', 'adjustment');
    pick('Direction', 'no');
    fireEvent.change(within(ledgerForm).getByLabelText('Amount'), { target: { value: '1.50' } });
    fireEvent.change(within(ledgerForm).getByLabelText('Note'), { target: { value: 'late fee' } });
    fireEvent.click(within(ledgerForm).getByRole('button', { name: 'Add line' }));
    await waitFor(() =>
      expect(s.calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
        type: 'adjustment',
        amount_cents: -150,
        note: 'late fee',
      }),
    );
    fireEvent.click(within(ledgerForm).getByRole('button', { name: 'Done' }));
    expect(screen.queryByLabelText('Amount')).toBeNull();
    expect(screen.getByText(/You owe the app \$85\.00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Commission -$20.00' }));
    await confirmYes('Remove line');
    await waitFor(() => expect(screen.queryByText(/You owe the app/)).toBeNull());
    expect(s.calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/entries/4'))).toBe(true);
  });

  it('with nothing entered, says so in one line and keeps the other lines behind a button', async () => {
    open();
    const card = await screen.findByRole('region', { name: 'Earnings' });
    expect(
      await within(card).findByText(
        'No earnings entered or labelled for this shift. Type the total the platform shows.',
      ),
    ).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Save total' })).toBeTruthy();
    expect(within(card).queryByText(/replaces that platform/)).toBeNull();
    expect(within(card).queryByLabelText('Amount')).toBeNull();
    fireEvent.click(
      within(card).getByRole('button', { name: 'Add a cash order, fee or payout line' }),
    );
    expect(within(card).getByLabelText('Amount')).toBeTruthy();
  });

  it('refuses a line without an amount above zero', async () => {
    const s = open();
    await screen.findByText(/No earnings entered/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a cash order, fee or payout line' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add line' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/above zero/);
    expect(s.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('converts typed dollars to cents', () => {
    const cad = (t: string) => parseMoney(t, 'CAD');
    expect([cad(''), cad('12.5'), cad('12,50'), cad('0.07')]).toEqual([0, 1250, 1250, 7]);
    expect(Number.isNaN(cad('abc'))).toBe(true);
  });
});
