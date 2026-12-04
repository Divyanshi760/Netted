import { createHash } from 'node:crypto';
import type { Address } from '@netted/shared';
import type { Hex } from 'viem';
import { canonicalJson } from '../hcs/log.js';
import type { ExecutionAdapter, HcsAdapter } from './adapter.js';

type Tx = { hash: string };

// The demo agents own SimLoop. Its structural interface keeps this package independent of that service.
interface SimOfficerContract {
  setCreditLimit(caller: Address, member: Address, limit: bigint, reason: Hex): Tx;
  setStatus(caller: Address, member: Address, status: 'Active' | 'AtRisk', reason: Hex): Tx;
  bridgeLoan(caller: Address, member: Address, principal: bigint, durationSec: number, reason: Hex): Tx;
  declareDefault(iouId: bigint): Tx;
  liquidationSwap(caller: Address, member: Address, lcolIn: bigint, minOut: bigint, deadline: number, reason: Hex): Tx;
  distributeRecovery(caller: Address, member: Address): Tx;
  writeOff(iouId: bigint): Tx;
}

export function createSimExecution(sim: SimOfficerContract, officer: Address): ExecutionAdapter {
  return {
    async execute(action, reason, allowWrite = () => true) {
      if (!allowWrite()) throw new Error('Agent paused');
      const { member } = action;
      switch (action.kind) {
        case 'credit_limit': return sim.setCreditLimit(officer, member, action.limit, reason).hash;
        case 'status': return sim.setStatus(officer, member, action.status === 1 ? 'Active' : 'AtRisk', reason).hash;
        case 'bridge_loan': return sim.bridgeLoan(officer, member, action.principal, action.durationSec, reason).hash;
        case 'declare_default': return sim.declareDefault(action.iouId).hash;
        case 'liquidation': return sim.liquidationSwap(officer, member, action.lcolIn, action.minOut, action.deadline, reason).hash;
        case 'recovery': return sim.distributeRecovery(officer, member).hash;
        case 'write_off': return sim.writeOff(action.iouId).hash;
      }
    },
  };
}

export function createSimAudit(publish: (event: string, data: object) => void): HcsAdapter {
  let sequence = 0;
  async function submit(message: object) {
    const text = canonicalJson(message);
    if (Buffer.byteLength(text) >= 1_000) throw new Error('HCS message exceeds single-chunk limit');
    const entry = { topic: 'sim', sequence: String(++sequence), transaction: createHash('sha256').update(text).digest('hex') };
    publish('audit.message', { ...entry, message });
    return async () => entry;
  }
  return Object.assign(async (message: object) => (await submit(message))(), { submit });
}
