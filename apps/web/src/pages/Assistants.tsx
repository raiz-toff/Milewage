import { useState } from 'react';
import type { FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button as UiButton } from '@/components/ui/button';
import { BlockIcon, CodeIcon, KeyIcon, RefreshIcon } from '@/ui/icons';
import type { paths } from '@milewage/shared/generated/api-types';
import type { Schemas } from '../api/client';
import { errorText, useApiQuery, useChange } from '../api/query';
import { formatDateTime } from '../format';
import { useSettings } from '../session';
import { useConfirm } from '../ui/ConfirmDialog';
import { Button, Field, FormError, SelectField } from '../ui/form';
import { EmptyState, Section, TableBox, tableClass } from '../ui/layout';
import { RowMenu } from '../ui/RowMenu';
import { IconTile } from '../ui/visuals';

type Token = Schemas['McpToken'];
type Made = paths['/mcp/tokens']['post']['responses'][201]['content']['application/json'];
type AuditEntry = Schemas['McpAuditEntry'];

const EXPIRY = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
];

const ACCESS = [
  { value: 'read', label: 'Read only' },
  { value: 'write', label: 'Read and write' },
  { value: 'admin', label: 'Full access (admin)' },
];

const SCOPE_LABELS: Record<Token['scope'], string> = {
  read: 'Read only',
  write: 'Read and write',
  admin: 'Full access',
};

export const TOKEN_VAR = 'MILEWAGE_TOKEN';

/** Ready-to-copy client configurations without hardcoding the secret into shell history. */
export function connectSnippets(origin: string) {
  const base = origin || 'https://your-milewage-server';
  const url = `${base}/api/v1/mcp`;
  const shellExport = `read -rs ${TOKEN_VAR} && export ${TOKEN_VAR}`;
  const claudeCode = `claude mcp add --transport http milewage ${url} --header 'Authorization: Bearer \${${TOKEN_VAR}}'`;
  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        milewage: {
          url,
          headers: {
            Authorization: 'Bearer <paste-token-here>',
          },
        },
      },
    },
    null,
    2,
  );
  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        milewage: {
          command: 'node',
          args: ['/path/to/Milewage/dist/milewage-mcp.mjs'],
          env: {
            MILEWAGE_URL: base,
            MILEWAGE_TOKEN: '<paste-token-here>',
          },
        },
      },
    },
    null,
    2,
  );
  return { url, shellExport, claudeCode, httpConfig, stdioConfig };
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-title-small">{label}</span>
        <UiButton
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : 'Copy'}
        </UiButton>
      </div>
      <pre className="overflow-x-auto rounded-small bg-muted p-3 font-mono text-body-small break-all whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  );
}

function MadeTokenBanner({ made, onDone }: { made: Made; onDone: () => void }) {
  const snippets = connectSnippets(globalThis.location?.origin ?? '');
  return (
    <div
      role="region"
      aria-label="New token"
      className="space-y-3 rounded-medium border border-outline-variant p-4"
    >
      <p className="text-title-small">
        Copy this token now. MileWage stores only its SHA-256 hash and cannot show it again.
      </p>
      <CopyBlock label="Assistant token" text={made.token} />
      <p className="text-body-small text-muted-foreground">
        MCP endpoint: <span className="font-mono">{snippets.url}</span>
      </p>
      <CopyBlock label="Claude Code (1. Set token in shell)" text={snippets.shellExport} />
      <CopyBlock label="Claude Code (2. Add HTTP MCP server)" text={snippets.claudeCode} />
      <CopyBlock label="Cursor / HTTP clients with headers (mcp.json)" text={snippets.httpConfig} />
      <CopyBlock
        label="Antigravity / Claude Desktop / Local file mode (milewage-mcp stdio)"
        text={snippets.stdioConfig}
      />
      <UiButton type="button" variant="ghost" size="sm" onClick={onDone}>
        I have copied it
      </UiButton>
    </div>
  );
}

function TokenRow({
  token,
  nowMs,
  onRotated,
}: {
  token: Token;
  nowMs: number;
  onRotated: (made: Made) => void;
}) {
  const { timezone, time_format: tf } = useSettings();
  const confirm = useConfirm();
  const change = useChange();
  const revoked = token.revoked_at !== null;
  const expired = !revoked && token.expires_at !== null && token.expires_at <= nowMs;
  const active = !revoked && !expired;
  const stateLabel = revoked ? 'Revoked' : expired ? 'Expired' : 'Active';

  async function replaceSecret() {
    const done = await change.run((api) =>
      api.POST('/mcp/tokens/{id}/replace', { params: { path: { id: token.id } } }),
    );
    if (done) onRotated(done.data);
  }

  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-4">
        <span className="flex items-center gap-3">
          <IconTile icon={KeyIcon} tone={active ? 'selected' : 'neutral'} round />
          <span className={!active ? 'text-muted-foreground line-through' : ''}>{token.name}</span>
        </span>
        <FormError message={change.error} />
        {confirm.dialog}
      </td>
      <td className="pr-4">
        <Badge variant={token.scope === 'admin' ? 'secondary' : 'outline'}>
          {SCOPE_LABELS[token.scope]}
        </Badge>
      </td>
      <td className="pr-4 text-muted-foreground tabular-nums">
        {token.last_used_at ? formatDateTime(token.last_used_at, timezone, tf) : 'Never'}
      </td>
      <td className="pr-4 text-muted-foreground tabular-nums">
        {token.expires_at ? formatDateTime(token.expires_at, timezone, tf) : 'Never'}
      </td>
      <td className="pr-4">
        <Badge variant={active ? 'secondary' : 'outline'}>{stateLabel}</Badge>
      </td>
      <td className="text-right whitespace-nowrap">
        {active ? (
          <RowMenu
            name={token.name}
            actions={[
              {
                label: 'Replace secret',
                icon: RefreshIcon,
                onSelect: () => void replaceSecret(),
              },
              {
                label: 'Revoke',
                icon: BlockIcon,
                destructive: true,
                onSelect: () =>
                  confirm.ask({
                    title: `Revoke ${token.name}?`,
                    description:
                      'Any assistant using this token stops working at once. Past changes in the audit log stay.',
                    confirmLabel: 'Revoke token',
                    action: (run) =>
                      run((api) =>
                        api.DELETE('/mcp/tokens/{id}', { params: { path: { id: token.id } } }),
                      ),
                  }),
              },
            ]}
          />
        ) : null}
      </td>
    </tr>
  );
}

const NO_AUDIT: AuditEntry[] = [];

export function AssistantsSection() {
  const { timezone, time_format: tf } = useSettings();
  const tokenList = useApiQuery('/mcp/tokens');
  const auditList = useApiQuery('/mcp/audit');
  const [made, setMade] = useState<Made | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Token['scope']>('write');
  const [expiry, setExpiry] = useState('90');
  const change = useChange();
  const error = errorText(change, tokenList, auditList);
  const tokens = tokenList.data ?? null;
  const changes = auditList.data ?? NO_AUDIT;
  const [nowMs] = useState(() => Date.now());

  async function createToken(e: FormEvent) {
    e.preventDefault();
    const done = await change.run((api) =>
      api.POST('/mcp/tokens', {
        body: {
          name: name.trim(),
          scope,
          expires_in_days: expiry === 'never' ? null : (Number(expiry) as 30 | 90 | 365),
        },
      }),
    );
    if (!done) return;
    setMade(done.data);
    setName('');
  }

  return (
    <div className="space-y-4">
      <Section title="Create an assistant token" label="Create an assistant token">
        <div className="space-y-4">
          <p className="text-body-medium text-muted-foreground">
            Give an AI assistant (Claude Code, Antigravity, Claude Desktop, Cursor) access to your
            MileWage server over MCP. Read only inspects shifts, expenses, tax and exports; Read and
            write logs or edits shifts, trips, stops, earnings, expenses, receipts, vehicles,
            odometer readings and rates; Full access also allows permanent deletes, settings
            changes, manual backups and device management. Passwords, recovery keys, full restores
            and assistant tokens themselves are never exposed to AI.
          </p>
          {made ? <MadeTokenBanner made={made} onDone={() => setMade(null)} /> : null}
          <form onSubmit={(e) => void createToken(e)} className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Name"
              placeholder="Antigravity on laptop"
              maxLength={64}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <SelectField
              label="Access"
              value={scope}
              onChange={(v) => setScope(v as Token['scope'])}
              options={ACCESS}
            />
            <SelectField
              label="Expires after"
              value={expiry}
              onChange={setExpiry}
              options={EXPIRY}
            />
            <div className="sm:col-span-3">
              <Button type="submit" busy={change.busy} disabled={!name.trim()}>
                Create token
              </Button>
            </div>
          </form>
          <FormError message={error} />
        </div>
      </Section>

      <Section title="Assistant tokens" label="Assistant tokens">
        {tokens === null ? (
          <p className="text-body-medium text-muted-foreground">Loading</p>
        ) : tokens.length === 0 ? (
          <EmptyState icon={KeyIcon}>
            No assistant tokens yet. Create one above to connect an AI client.
          </EmptyState>
        ) : (
          <TableBox>
            <table className={tableClass}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Access</th>
                  <th>Last used</th>
                  <th>Expires</th>
                  <th>State</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <TokenRow key={t.id} token={t} nowMs={nowMs} onRotated={setMade} />
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>

      <Section title="Recent changes by assistants" label="Recent changes by assistants">
        {changes.length === 0 ? (
          <EmptyState icon={CodeIcon}>No assistant changes recorded yet.</EmptyState>
        ) : (
          <ul className="divide-y divide-outline-variant text-body-medium">
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span>
                  <span className="font-mono text-body-small">{c.tool}</span>
                  {c.target ? ` (${c.target})` : ''}
                  {c.outcome === 'ok' ? '' : ` — refused: ${c.outcome.replace(/^error:\s*/, '')}`}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {c.token_name}, {formatDateTime(c.at, timezone, tf)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
