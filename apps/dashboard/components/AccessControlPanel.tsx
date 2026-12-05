'use client';
import { config, etherscan } from '../lib/config';
import { shortHex } from '../lib/format';
import { usePolling } from '../lib/usePolling';
import { loadEnsSetup, fetchFleetLabels, fetchAccessProof, DYNAMIC_KEYS, type AccessProof } from '../lib/ens';
import { Eyebrow, PanelHead, Check, Ext, LoadingState, ErrorState, EmptyState, ReadStatus } from './ui';

async function loadProofs(): Promise<AccessProof[]> {
  const [setup, labels] = await Promise.all([loadEnsSetup(), fetchFleetLabels()]);
  const members = labels.length
    ? labels
    : [];
  const reads = await Promise.all(
    members.map((label) => {
      const entry = setup.names[`${label}.${config.ensParent}`];
      return entry?.resolver ? fetchAccessProof(label, entry.resolver) : null;
    }),
  );
  const verified = reads.filter(read => read !== null);
  if (verified.length && verified.every(read => read.ownerHasAdmin === null && read.noBlanketWrite === null
    && read.descriptionReverts === null && read.grantedKeys.every(key => key.canSet === null))) {
    throw new Error('The Sepolia RPC did not return any permission checks.');
  }
  return verified;
}

function allKeysOk(p: AccessProof): boolean | null {
  if (p.grantedKeys.some((k) => k.canSet === null)) return null;
  return p.grantedKeys.every((k) => k.canSet === true);
}

export function AccessControlPanel() {
  // Structural, not fast-moving: poll slowly (30s) to spare the public RPC.
  const read = usePolling<AccessProof[]>(loadProofs, 30_000);
  const { data, loading, error, refresh } = read;
  const proofs = data ?? [];

  return (
    <section id="access" className="mt-11 scroll-mt-20">
      <Eyebrow>ENS access control</Eyebrow>
      <PanelHead
        title="Permissions for five ENS records"
        desc="The Netted agent can update five records on each member’s resolver. The owner retains administrator rights. Read-only calls to Sepolia verify the permissions below."
      />

      <ReadStatus read={read} />
      <div className="card p-4 mb-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px]">
          <div>
            <span className="text-dim">Agent</span>{' '}
            <Ext href={etherscan.address(config.nettedAgentAddress)} className="font-mono text-[12px]">
              {shortHex(config.nettedAgentAddress)}
            </Ext>
          </div>
          <div>
            <span className="text-dim">Owner</span>{' '}
            <Ext href={etherscan.address(config.ensOwnerAddress)} className="font-mono text-[12px]">
              {shortHex(config.ensOwnerAddress)}
            </Ext>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-dim">The 5 keys</span>
            <div className="flex flex-wrap gap-1.5">
              {DYNAMIC_KEYS.map((k) => (
                <span key={k} className="font-mono text-[11px] px-2 py-0.5 rounded border border-accent-line text-accent bg-accent-soft">{k}</span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        {loading && !data && !error ? (
          <LoadingState label="running role proofs on Sepolia…" />
        ) : error && !data ? (
          <ErrorState error={error} retry={refresh} loading={loading} />
        ) : proofs.length === 0 ? (
          <EmptyState label="No member resolvers found." />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="ENS permission checks">
            <table className="grid">
              <thead>
                <tr>
                  <th>Member resolver</th>
                  <th className="text-center">Scoped writes allowed</th>
                  <th className="text-center">Description write rejected</th>
                  <th className="text-center">No blanket write access</th>
                  <th className="text-center">Owner holds admin</th>
                  <th>Resolver</th>
                </tr>
              </thead>
              <tbody>
                {proofs.map((p) => (
                  <tr key={p.label}>
                    <td className="font-semibold">{p.label}<span className="text-dim font-mono text-[11px]">.{config.ensParent}</span></td>
                    <td className="text-center">
                      <span className="font-mono text-[12px] mr-1.5">{p.grantedKeys.filter((k) => k.canSet).length}/5</span>
                      <Check ok={allKeysOk(p)} />
                    </td>
                    <td className="text-center"><Check ok={p.descriptionReverts} /></td>
                    <td className="text-center"><Check ok={p.noBlanketWrite} /></td>
                    <td className="text-center"><Check ok={p.ownerHasAdmin} /></td>
                    <td><Ext href={etherscan.address(p.resolver)} className="font-mono text-[11px]">{shortHex(p.resolver)}</Ext></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="mt-2.5 text-dim text-[11.5px]">
        “Can write” simulates <span className="font-mono">setText(name, key, …)</span> from the agent and succeeds; “Description write rejected” simulates the same for a non-granted key and fails;
        “no blanket role” is <span className="font-mono">hasRootRoles(SET_TEXT, agent) == false</span>; “owner holds admin” is the owner holding the <span className="font-mono">SET_TEXT</span> admin role. No transaction is sent.
      </p>
    </section>
  );
}
