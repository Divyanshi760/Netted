'use client';
import { useMemo } from 'react';
import { usePolling } from './usePolling';
import { loadEnsSetup, fetchFleetLabels, fetchMemberRecords, type MemberRecords } from './ens';
import { shortHex } from './format';
import { config } from './config';

export interface FleetData {
  members: MemberRecords[];
  /** EVM address (lowercased) -> ENS name, for labeling contract events. */
  byAddress: Map<string, string>;
}

async function loadFleet(): Promise<FleetData> {
  const [setup, labels] = await Promise.all([loadEnsSetup(), fetchFleetLabels()]);
  const names = setup.names;
  // netted.fleet on the parent is the source of truth for membership; fall back to the
  // member names in ens-setup.json if the parent record is briefly unavailable.
  const memberLabels = labels.length
    ? labels
    : Object.values(names).filter((n) => n.member).map((n) => n.role);

  const members = await Promise.all(
    memberLabels.map((label) => {
      const entry = names[`${label}.${config.ensParent}`];
      return fetchMemberRecords(label, entry?.resolver as `0x${string}`);
    }),
  );

  const byAddress = new Map<string, string>();
  for (const m of members) if (m.hederaEvm) byAddress.set(m.hederaEvm.toLowerCase(), `${m.label}.${config.ensParent}`);
  return { members, byAddress };
}

export function useFleet() {
  const poll = usePolling<FleetData>(loadFleet, config.pollMs);
  const labeler = useMemo(() => {
    const map = poll.data?.byAddress;
    return (address: unknown) => {
      const a = typeof address === 'string' ? address.toLowerCase() : '';
      const name = map?.get(a);
      return name ? name.replace(`.${config.ensParent}`, '') : shortHex(address as string);
    };
  }, [poll.data]);
  return { ...poll, labeler };
}
