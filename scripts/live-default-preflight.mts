import { getAddress } from 'viem';
import { makeTestnet } from './testnet.ts';

const MIRROR = 'https://testnet.mirrornode.hedera.com';
const { env, read, publicClient, contract, agents } = makeTestnet();

const hbar = async (id: string) => {
  const r = await fetch(`${MIRROR}/api/v1/accounts/${id}`);
  const b = await r.json() as { balance?: { balance?: number } };
  return (b.balance?.balance ?? 0) / 1e8; // tinybars -> HBAR
};

const params = await publicClient.readContract({ ...read, functionName: 'params' }) as Record<string, bigint> & bigint[];
const price = await publicClient.readContract({ ...read, functionName: 'collateralPrice' }) as bigint;
const officer = getAddress(env.NETTED_AGENT_ADDRESS!);
const officerRole = await publicClient.readContract({ ...read, functionName: 'OFFICER_ROLE' }) as `0x${string}`;
const liqRole = await publicClient.readContract({ ...read, functionName: 'LIQUIDATOR_ROLE' }) as `0x${string}`;
const hasOfficer = await publicClient.readContract({ ...read, functionName: 'hasRole', args: [officerRole, officer] });
const hasLiq = await publicClient.readContract({ ...read, functionName: 'hasRole', args: [liqRole, officer] });

console.log('contract        ', contract);
console.log('officer         ', officer, 'OFFICER', hasOfficer, 'LIQUIDATOR', hasLiq);
console.log('officer HBAR    ', await hbar(env.NETTED_AGENT_ACCOUNT_ID!));
console.log('deployer HBAR   ', await hbar(env.DEPLOYER_ACCOUNT_ID!));
console.log('collateralPrice ', price.toString(), '(LUSD base units per 1e8 LCOL)');
console.log('params: minIOUAmount', (params[15] ?? params.minIOUAmount).toString(),
  'grace', env.HEDERA_RPC_URL ? '' : '', 'maxChunkBps', (params[12] ?? params.maxChunkBps).toString(),
  'maxSlippageBps', (params[14] ?? params.maxSlippageBps).toString(), 'baseLtvBps', (params[0] ?? params.baseLtvBps).toString());
const grace = await publicClient.readContract({ ...read, functionName: 'gracePeriod' }) as bigint;
console.log('gracePeriod     ', grace.toString());

console.log('\ncandidate creditors (existing members, need Active + LUSD assoc):');
for (const [name, a] of Object.entries(agents)) {
  const m = await publicClient.readContract({ ...read, functionName: 'getMember', args: [a.evm] }) as { status: number; creditLimit: bigint };
  if (m.status === 1 || m.status === 2) console.log(`  ${name.padEnd(10)} ${a.evm} status=${m.status} credit=${m.creditLimit}`);
}
