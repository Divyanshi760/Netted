'use client';
import { config, etherscan, ensApp } from '../lib/config';
import { shortHex } from '../lib/format';
import { usePolling } from '../lib/usePolling';
import { fetchAgentRegistrations, fetchLinkedAccounts, type AgentRegistration, type LinkedAccount } from '../lib/ens';
import { Eyebrow, PanelHead, Check, Ext, Na, LoadingState, ErrorState, EmptyState, ReadStatus } from './ui';
import { shortHex as short } from '../lib/format';

function chainName(id: number): string {
  return id === 11155111 ? 'Sepolia (11155111)' : id === 296 ? 'Hedera (296)' : String(id);
}

function LinkedAccountsBlock() {
  const read = usePolling<LinkedAccount[]>(fetchLinkedAccounts, 30_000);
  const { data, error, loading, refresh } = read;
  if (error && !data) return <ErrorState error={error} retry={refresh} loading={loading} />;
  const rows = data ?? [];
  if (rows.length === 0) return null;
  const fmtExp = (s: number) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : 'Not available');
  return (
    <div className="mt-4">
      <ReadStatus read={read} />
      <div className="text-[11px] uppercase tracking-wide text-dim mb-2">ENSIP-28 · linked accounts (signed consent, read live)</div>
      <div className="card overflow-x-auto">
        <table className="grid">
          <thead>
            <tr><th>Name</th><th>Chain</th><th>Account</th><th className="text-center">Signature valid</th><th>Expires</th><th className="text-center">≤ 2y</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.name}-${r.chainId}-${r.account}`}>
                <td className="font-semibold">{r.name.split('.')[0]}<span className="text-dim font-mono text-[11px]">.{config.ensParent}</span></td>
                <td className="font-mono text-[12px]">{chainName(r.chainId)}</td>
                <td className="font-mono text-[11px]">{short(r.account)}</td>
                <td className="text-center"><Check ok={r.signatureValid} /></td>
                <td className="font-mono text-[12px]">{fmtExp(r.expiresAt)}{r.expired && <span className="text-danger"> (expired)</span>}</td>
                <td className="text-center"><Check ok={r.withinMaxValidity} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-dim text-[11.5px]">
        Each row is an <span className="font-mono">accounts[chainId]</span> entry with its per-account proof decoded from the ENSIP-24 data record and verified by <span className="font-mono">ecrecover</span> over the EIP-712 <span className="font-mono">Consent</span> (domain chainId {ENS_CHAIN_ID_LABEL}). “≤ 2y” enforces the ENSIP-28 maximum validity.
      </p>
    </div>
  );
}

const ENS_CHAIN_ID_LABEL = '11155111';

export function Ensip25Panel() {
  // Structural, not fast-moving: poll slowly (30s) to spare the public RPC.
  const read = usePolling<AgentRegistration[]>(fetchAgentRegistrations, 30_000);
  const { data, loading, error, refresh } = read;
  const regs = data ?? [];
  const registry = regs[0]?.registry;

  return (
    <section id="identity" className="mt-11 scroll-mt-20">
      <Eyebrow>ENSIP-25 · ERC-8004 identity</Eyebrow>
      <PanelHead
        title="Agent identity and account verification"
        desc="ENSIP-25 records link agent names to ERC-8004 registrations. ENSIP-28 records identify the accounts each agent has signed for. This view checks the registered subset on Sepolia. Financial membership is tracked separately on Hedera."
      />

      <ReadStatus read={read} />
      {registry && (
        <div className="card p-4 mb-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px]">
            <div>
              <span className="text-dim">IdentityRegistry</span>{' '}
              <Ext href={etherscan.address(registry)} className="font-mono text-[12px]">{shortHex(registry)}</Ext>
            </div>
            <div>
              <span className="text-dim">Chain</span>{' '}
              <span className="font-mono text-[12px]">eip155:11155111 (Sepolia)</span>
            </div>
            <div>
              <span className="text-dim">Record</span>{' '}
              <span className="font-mono text-[11px] px-2 py-0.5 rounded border border-accent-line text-accent bg-accent-soft">agent-registration[…][agentId]</span>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        {loading && !data && !error ? (
          <LoadingState label="reading agent-registration records on Sepolia…" />
        ) : error && !data ? (
          <ErrorState error={error} retry={refresh} loading={loading} />
        ) : regs.length === 0 ? (
          <EmptyState label="No ERC-8004 registrations found." />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="ENSIP-25 registrations">
            <table className="grid">
              <thead>
                <tr>
                  <th>Agent name</th>
                  <th>agentId</th>
                  <th className="text-center">Verified (= “1”)</th>
                  <th>register tx</th>
                  <th>record tx</th>
                </tr>
              </thead>
              <tbody>
                {regs.map((r) => (
                  <tr key={r.name}>
                    <td className="font-semibold">
                      <Ext href={ensApp(r.name)}>{r.label}</Ext>
                      <span className="text-dim font-mono text-[11px]">.{config.ensParent}</span>
                    </td>
                    <td className="font-mono text-[12px]">{r.agentId}</td>
                    <td className="text-center">
                      <span className="font-mono text-[12px] mr-1.5">{r.value ?? 'Not available'}</span>
                      <Check ok={r.verified} />
                    </td>
                    <td>{r.registerTx ? <Ext href={etherscan.tx(r.registerTx)} className="font-mono text-[11px]">{shortHex(r.registerTx)}</Ext> : <Na />}</td>
                    <td>{r.recordTx ? <Ext href={etherscan.tx(r.recordTx)} className="font-mono text-[11px]">{shortHex(r.recordTx)}</Ext> : <Na />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="mt-2.5 text-dim text-[11.5px]">
        “Verified” reads <span className="font-mono">text(name, agent-registration[&lt;registry&gt;][&lt;agentId&gt;])</span> through the Universal Resolver; a non-empty value (we set <span className="font-mono">“1”</span>) means the name asserts ownership of that ERC-8004 registry entry. No transaction is sent.
      </p>
      <LinkedAccountsBlock />
    </section>
  );
}
