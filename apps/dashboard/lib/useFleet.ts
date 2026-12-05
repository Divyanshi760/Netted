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
  const [setup, memberLabels] = await Promise.all([loadEnsSetup().catch(() => null), fetchFleetLabels()]);
  const members = await Promise.all(memberLabels.map(label =>
    fetchMemberRecords(label, setup?.names[`${label}.${config.ensParent}`]?.resolver),
  ));
  if (members.length && members.every(member => member.failedReads === 8)) {
    throw new Error('The Sepolia RPC did not return any member records.');
  }
  const byAddress = new Map<string, string>();
  for (const m of members) if (m.hederaEvm) byAddress.set(m.hederaEvm.toLowerCase(), `${m.label}.${config.ensParent}`);
  return { members, byAddress };
}

export function useFleet() {
  const poll = usePolling<FleetData>(loadFleet, config.pollMs);
  const labeler = useMemo(() => {
    const map = poll.data?.byAddress;
    return (address: unknown) => {
      if (typeof address === 'string' && !address.startsWith('0x')) return address.replace(`.${config.ensParent}`, '');
      const a = typeof address === 'string' ? address.toLowerCase() : '';
      const name = map?.get(a);
      return name ? name.replace(`.${config.ensParent}`, '') : shortHex(address as string);
    };
  }, [poll.data]);
  return { ...poll, labeler };
}
