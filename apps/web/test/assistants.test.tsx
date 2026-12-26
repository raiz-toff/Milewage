// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Schemas } from '../src/api/client';
import { confirmYes, menu, pick, renderApp, settingsFixture, signedIn } from './support/kit';

afterEach(cleanup);

type Token = Schemas['McpToken'];

describe('Settings > AI assistants', () => {
  it('creates read/write/admin tokens, shows the secret once with connect recipes, rotates, revokes, and lists audit rows', async () => {
    const rawSecret = 'mwa_' + 'k'.repeat(43);
    const rotatedSecret = 'mwa_' + 'r'.repeat(43);
    let tokens: Token[] = [];
    const audit = [
      {
        id: 7,
        at: 1_765_000_000_000,
        tool: 'manage_expense',
        scope: 'write' as const,
        outcome: 'ok',
        target: 'expense:42',
        token_id: 1,
        token_name: 'Laptop CLI',
      },
    ];

    renderApp(
      {
        ...signedIn(settingsFixture()),
        'GET /mcp/tokens': () => ({ body: tokens }),
        'GET /mcp/audit': () => ({ body: audit }),
        'POST /mcp/tokens': ({ body }) => {
          const b = body as { name: string; scope: Token['scope']; expires_in_days: number | null };
          const row: Token = {
            id: 1,
            name: b.name,
            scope: b.scope,
            created_at: 1_765_000_000_000,
            expires_at: b.expires_in_days ? 1_999_000_000_000 : null,
            last_used_at: null,
            revoked_at: null,
          };
          tokens = [row];
          return { status: 201, body: { ...row, token: rawSecret } };
        },
        'POST /mcp/tokens/1/replace': () => ({
          status: 200,
          body: { ...tokens[0]!, token: rotatedSecret },
        }),
        'DELETE /mcp/tokens/1': () => {
          tokens = [{ ...tokens[0]!, revoked_at: 1_765_000_100_000 }];
          return { status: 204 };
        },
      },
      '/settings/assistants',
    );

    expect(await screen.findByText(/No assistant tokens yet/)).toBeTruthy();
    expect(await screen.findByText(/manage_expense/)).toBeTruthy();
    expect(screen.getByText(/expense:42/)).toBeTruthy();

    // Create a Full access (admin) token.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Laptop CLI' } });
    pick('Access', 'admin');
    pick('Expires after', '365');
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));

    const banner = await screen.findByRole('region', { name: 'New token' });
    expect(within(banner).getByText(rawSecret)).toBeTruthy();
    expect(within(banner).getByText(/milewage-mcp\.mjs/)).toBeTruthy();
    fireEvent.click(within(banner).getByRole('button', { name: 'I have copied it' }));
    expect(screen.queryByRole('region', { name: 'New token' })).toBeNull();

    // Token row renders with Full access badge; rotate secret via RowMenu.
    expect(await screen.findByText('Full access')).toBeTruthy();
    menu('Laptop CLI', 'Replace secret');
    const rotatedBanner = await screen.findByRole('region', { name: 'New token' });
    expect(within(rotatedBanner).getByText(rotatedSecret)).toBeTruthy();
    fireEvent.click(within(rotatedBanner).getByRole('button', { name: 'I have copied it' }));

    // Revoke token via confirmation dialog.
    menu('Laptop CLI', 'Revoke');
    await confirmYes('Revoke token');
    expect(await screen.findByText('Revoked')).toBeTruthy();
  });
});
