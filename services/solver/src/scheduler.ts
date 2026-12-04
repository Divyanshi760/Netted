import { setTimeout as sleep } from 'node:timers/promises';
import type { Reduction, ValidationIOU } from '@netted/graph';
import { withRpcRetry } from '@netted/shared';
import { nettedAbi } from '@netted/shared/abis/Netted';
import {
  createPublicClient, createWalletClient, decodeFunctionData, encodeAbiParameters, getAbiItem,
  http, keccak256, numberToHex, parseEventLogs, toEventSelector, zeroHash, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { computeClearing } from './clearing.js';

const proposal = getAbiItem({ abi: nettedAbi, name: 'proposeClearing' });
const proposedTopic = toEventSelector(getAbiItem({ abi: nettedAbi, name: 'ClearingProposed' }));
const reductionsHash = (reductions: readonly Reduction[]) => keccak256(encodeAbiParameters([proposal.inputs[1]], [reductions]));

export const json = (value: unknown) => JSON.stringify(value, (_, field) => typeof field === 'bigint' ? field.toString() : field);

interface Options {
  rpc: string;
  mirror: string;
  contract: Address;
  key: Hex;
  emit: (type: 'clearing.proposed' | 'solver.status', data: object) => void;
}

export function createScheduler({ rpc, mirror, contract, key, emit }: Options) {
  const account = privateKeyToAccount(key);
  // Reads retry transient RPC failures; the wallet (writes: proposeClearing/finalizeRound) is left
  // unwrapped so a transaction submission is never blindly retried.
  const publicClient = withRpcRetry(createPublicClient({ chain: hederaTestnet, transport: http(rpc, { retryCount: 0, timeout: 4_000 }) }));
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(rpc, { retryCount: 0, timeout: 5_000 }) });
  const read = { address: contract, abi: nettedAbi } as const;
  const status = { roundId: 0n, score: 0n, submitted: false, won: false, cycles: [] as Address[][], rewards: 0n };
  let evaluated: bigint | undefined;
  let claimed: bigint | undefined;
  let finalizeSubmitted: bigint | undefined;
  let recovered: { roundId: bigint; hash: Hex; reductions: readonly Reduction[] } | undefined;
  let submitted: { roundId: bigint; reductions: Reduction[] } | undefined;
  const closed = new Set<bigint>();
  let highestSeen = 0n;

  async function snapshot(): Promise<{ ious: ValidationIOU[]; inDefault: Set<Address> }> {
    const ious: ValidationIOU[] = [];
    const count = await publicClient.readContract({ ...read, functionName: 'iouCount' });
    const addOpen = (iou: Awaited<ReturnType<typeof getIOU>>) => {
      if (iou.state !== 1) closed.add(iou.id);
      else if (!iou.senior) ious.push({ ...iou, state: 'Open', createdAt: Number(iou.createdAt), dueAt: Number(iou.dueAt) });
    };
    for (let id = 1n; id <= highestSeen; id++) {
      if (!closed.has(id)) addOpen(await getIOU(id));
    }
    while (highestSeen < count) {
      const end = highestSeen + 200n < count ? highestSeen + 200n : count;
      const page = await publicClient.readContract({ ...read, functionName: 'getIOUs', args: [highestSeen + 1n, end] });
      page.forEach(addOpen);
      highestSeen = end;
    }
    const parties = new Set(ious.flatMap(({ debtor, creditor }) => [debtor, creditor]));
    const inDefault = new Set<Address>();
    for (const party of parties) {
      const member = await publicClient.readContract({ ...read, functionName: 'getMember', args: [party] });
      if (member.status === 3) inDefault.add(party);
    }
    return { ious, inDefault };
  }

  function getIOU(id: bigint) {
    return publicClient.readContract({ ...read, functionName: 'getIOU', args: [id] });
  }

  async function recover(roundId: bigint, start: bigint, end: bigint, solver: Address, hash: Hex) {
    const url = new URL(`/api/v1/contracts/${contract}/results/logs`, mirror);
    url.searchParams.append('timestamp', `gte:${start}`);
    url.searchParams.append('timestamp', `lt:${end}`);
    url.searchParams.set('topic0', proposedTopic);
    url.searchParams.set('topic1', numberToHex(roundId, { size: 32 }));
    url.searchParams.set('topic2', `0x${solver.slice(2).toLowerCase().padStart(64, '0')}`);
    url.searchParams.set('order', 'desc');
    const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) throw new Error(`Mirror proposal lookup failed: ${response.status}`);
    const { logs } = await response.json() as { logs: { transaction_hash: Hex }[] };
    for (const log of logs) {
      const transaction = await publicClient.getTransaction({ hash: log.transaction_hash });
      if (transaction.to?.toLowerCase() !== contract.toLowerCase() || transaction.from.toLowerCase() !== solver.toLowerCase()) continue;
      const decoded = decodeFunctionData({ abi: [proposal], data: transaction.input });
      const [candidateRound, reductions] = decoded.args;
      if (candidateRound === roundId && reductionsHash(reductions) === hash) return reductions;
    }
  }

  async function tick() {
    const [roundId, block] = await Promise.all([
      publicClient.readContract({ ...read, functionName: 'currentRoundId' }), publicClient.getBlock(),
    ]);
    const observed = performance.now();
    const wall = BigInt(Math.floor(Date.now() / 1000));
    const anchor = wall > block.timestamp && wall - block.timestamp <= 20n ? wall : block.timestamp;
    const now = () => anchor + BigInt(Math.floor((performance.now() - observed) / 1000));
    const [start, end] = await publicClient.readContract({ ...read, functionName: 'roundWindow', args: [roundId] });
    if (block.timestamp < start || block.timestamp >= end) return;

    if (roundId > 0n) {
      const previousId = roundId - 1n;
      const [bestHash, , bestSolver, finalized, finalizeWindow] = await Promise.all([
        publicClient.readContract({ ...read, functionName: 'rounds', args: [previousId] }),
        publicClient.readContract({ ...read, functionName: 'finalizeWindow' }),
      ]).then(([[hash, score, solver, done], window]) => [hash, score, solver, done, BigInt(window)] as const);
      if (!finalized && bestHash !== zeroHash && now() < start + finalizeWindow) {
        const mine = submitted?.roundId === previousId && reductionsHash(submitted.reductions) === bestHash ? submitted : undefined;
        const saved = recovered?.roundId === previousId && recovered.hash === bestHash ? recovered : undefined;
        const isWinner = bestSolver.toLowerCase() === account.address.toLowerCase();
        if (now() < start + (mine || (saved && isWinner) ? 2n : 6n) ||
            now() >= start + finalizeWindow - 3n || finalizeSubmitted === previousId) return;
        const reductions = mine?.reductions ?? saved?.reductions ??
          await recover(previousId, start - (end - start), start, bestSolver, bestHash);
        if (!reductions || now() >= start + finalizeWindow - 3n) return;
        const txHash = await wallet.writeContract({ ...read, functionName: 'finalizeRound', args: [previousId, reductions], gas: 5_000_000n });
        finalizeSubmitted = previousId;
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 8_000 });
        const applied = parseEventLogs({ abi: nettedAbi, logs: receipt.logs, eventName: 'ClearingApplied' })
          .some((log) => log.address.toLowerCase() === contract.toLowerCase() && log.args.roundId === previousId);
        const won = applied && isWinner;
        if (status.roundId === previousId) status.won = won;
        emit('solver.status', { roundId: previousId, txHash, recovered: !mine, applied, won });
        return;
      }
    }

    if (submitted?.roundId !== roundId && recovered?.roundId !== roundId && now() < end - 2n) {
      const [bestHash, , bestSolver] = await publicClient.readContract({ ...read, functionName: 'rounds', args: [roundId] });
      if (bestHash !== zeroHash && bestSolver.toLowerCase() === account.address.toLowerCase()) {
        const reductions = await recover(roundId, start, end, bestSolver, bestHash);
        if (reductions) recovered = { roundId, hash: bestHash, reductions };
      }
    }
    if (evaluated === roundId || now() >= end - 8n) return;
    const [params, { ious, inDefault }, rewards] = await Promise.all([
      publicClient.readContract({ ...read, functionName: 'params' }), snapshot(),
      publicClient.readContract({ ...read, functionName: 'solverRewards', args: [account.address] }),
    ]);
    const result = computeClearing(ious, Number(now()), Number(end), Number(params[17]), inDefault);
    Object.assign(status, { roundId, score: result.score, submitted: false, won: false, cycles: result.cycles, rewards });
    const [, bestScore] = await publicClient.readContract({ ...read, functionName: 'rounds', args: [roundId] });
    if (result.score > bestScore && now() < end - 8n) {
      const txHash = await wallet.writeContract({ ...read, functionName: 'proposeClearing', args: [roundId, result.reductions], gas: 3_000_000n });
      evaluated = roundId;
      submitted = { roundId, reductions: result.reductions };
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 8_000 });
      if (receipt.status === 'success') {
        status.submitted = true;
        emit('clearing.proposed', { roundId, score: result.score, cycles: result.cycles, txHash });
      }
    }
    evaluated = roundId;
    emit('solver.status', { ...status, idle: result.score === 0n });
    if (roundId % 10n === 0n && rewards > 0n && claimed !== roundId && now() < end - 8n) {
      claimed = roundId;
      await wallet.writeContract({ ...read, functionName: 'claimSolverRewards', gas: 1_000_000n });
    }
  }

  async function run() {
    for (;;) {
      try {
        await tick();
      } catch (error) {
        const message = error instanceof Error && 'shortMessage' in error ? error.shortMessage : error instanceof Error ? error.message : String(error);
        console.error(message);
      }
      await sleep(1_000);
    }
  }

  return { address: account.address, status, run };
}
