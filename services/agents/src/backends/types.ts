import type { Address, IOURef } from '@netted/graph';
import type { Hex } from 'viem';

export type MemberStatus = 'None' | 'Active' | 'AtRisk' | 'InDefault' | 'Exited';
export type IOUState = 'None' | 'Open' | 'Settled' | 'Cleared' | 'Defaulted' | 'Cancelled' | 'WrittenOff';
export type Token = 'LUSD' | 'LCOL';

export interface MemberView {
  status: MemberStatus;
  joinedAt: number;
  deposit: bigint;
  creditLimit: bigint;
  outstanding: bigint;
  settledVolume: bigint;
}

export interface IOUView extends IOURef {
  original: bigint;
  defaultedAt: number;
  state: IOUState;
  refHash: Hex;
  released: boolean;
  senior: boolean;
}

export interface IOUAuth {
  debtor: Address;
  creditor: Address;
  amount: bigint;
  dueAt: bigint;
  refHash: Hex;
  nonce: bigint;
  expiry: bigint;
}

export interface TxRef { hash: Hex }
export interface AgentAccount { accountId: string; evm: Address; privateKey: Hex }
type Result<T> = T | Promise<T>;

export interface Backend {
  now(): number;
  getMember(a: Address): Result<MemberView>;
  getIOUs(): Result<IOUView[]>;
  lusdBalance(a: Address): Result<bigint>;
  spot(): Result<bigint>;
  join(a: Address, lcol: bigint): Result<TxRef>;
  issueIOU(auth: IOUAuth, sig: Hex): Result<TxRef & { iouId: bigint }>;
  settle(a: Address, iouId: bigint, amount: bigint): Result<TxRef>;
  cancelIOU(creditor: Address, iouId: bigint): Result<TxRef>;
  transferLusd(from: Address, to: Address, amount: bigint): Result<TxRef>;
  swap(from: Address, tokenIn: Token, amountIn: bigint, minOut: bigint): Result<TxRef & { amountOut: bigint }>;
  createAgentAccount(label: string): Result<AgentAccount>;
  runClearingRound?(): Result<void>;
}
