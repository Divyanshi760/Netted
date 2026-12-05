import type { Address, Hex } from 'viem';

export type Action =
  | { kind: 'credit_limit'; member: Address; limit: bigint }
  | { kind: 'status'; member: Address; status: 1 | 2 }
  | { kind: 'bridge_loan'; member: Address; principal: bigint; durationSec: number }
  | { kind: 'declare_default' | 'write_off'; member: Address; iouId: bigint }
  | { kind: 'liquidation'; member: Address; lcolIn: bigint; minOut: bigint; deadline: number }
  | { kind: 'recovery'; member: Address };
// NOTE: "regrow" (prune an ENS name + spawn a replacement) is NOT a Hedera ExecutionAdapter action —
// it is executed entirely on the ENS/Sepolia side by scripts/regrow.ts, which builds its own action
// object for the HCS decision. Keeping it out of this union keeps the on-chain executors exhaustive.

export interface ExecutionAdapter {
  execute(action: Action, reasonHash: Hex, allowWrite?: () => boolean): Promise<string>;
}

export interface AuditReceipt { topic: string; sequence: string; transaction: string }
export interface HcsAdapter {
  (message: object): Promise<AuditReceipt>;
  submit(message: object): Promise<() => Promise<AuditReceipt>>;
}

export class ExecutionError extends Error {
  constructor(message: string, readonly tx?: Hex) { super(message); }
}
