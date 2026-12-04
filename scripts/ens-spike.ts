/**
 * Throwaway day-zero spike for spec 07 section 15 item 1: decide ENS plan A vs B,
 * and whether the regrow handover works. Runs on Sepolia against the REAL netted.eth
 * parent (option B: seeds the real bootstrap). Uses a test leaf label `spike`.
 *
 * NOT production code. The real flow lives in services/ens-relay/scripts/setup-ens.ts.
 *
 * Run: node --env-file=.env --import tsx scripts/ens-spike.ts
 */
import {
  createPublicClient, createWalletClient, http, parseAbi,
  encodeAbiParameters, encodeFunctionData, keccak256, stringToHex, toHex, getAddress,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { namehash, normalize } from 'viem/ens';

// ---- addresses (ENSv2 Sepolia, from docs.ens.domains/learn/deployments, code-verified on-chain) ----
const VERIFIABLE_FACTORY = getAddress('0xda70306c98e97ece36f997a21368e53298572991');
const USER_REGISTRY_IMPL = getAddress('0x9bd8a88719068d09ecee662f36c0e3856708366a');
const PERMISSIONED_RESOLVER_IMPL = getAddress('0x115eb53f0c60696633855f90b138178fb40b2b2c');
const ETH_REGISTRY = getAddress('0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4');

const PARENT = process.env.ENS_PARENT ?? 'netted.eth';
const PARENT_EXPIRY = BigInt('0x6cf2ed40'); // 1827859776, netted.eth expiry from the registration log

// ---- ABIs (exact signatures pulled from Sourcify v2) ----
const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
  'function predictProxyAddress(address deployer, uint256 salt) view returns (address)',
]);
const registryAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants)',
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)',
  'function setResolver(uint256 anyId, address resolver)',
  'function setSubregistry(uint256 anyId, address registry)',
  'function getResolver(string label) view returns (address)',
  'function getSubregistry(string label) view returns (address)',
  'function getTokenId(uint256 anyId) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
]);
const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function setText(bytes name, string key, string value)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
  'function roles(uint256 resource, address account) view returns (uint256)',
]);

// ---- role bits (docs: bit positions; admin = role << 128) ----
const bit = (n: bigint) => 1n << n;
const adminOf = (r: bigint) => r << 128n;
// registry
const R_REGISTRAR = bit(0n), R_RENEW = bit(16n), R_SET_SUBREGISTRY = bit(20n), R_SET_RESOLVER = bit(24n), R_CAN_TRANSFER = bit(28n);
// resolver
const RES_SET_ADDRESS = bit(0n), RES_SET_TEXT = bit(4n);
// the resolver validates role bitmaps (EACInvalidRoleBitmap), so grant a specific valid set,
// not a blanket mask: text + address setters plus their admins (enough to set records and to
// grantSetterRoles the per-key text roles).
const RES_ADMIN = RES_SET_ADDRESS | adminOf(RES_SET_ADDRESS) | RES_SET_TEXT | adminOf(RES_SET_TEXT);

// subname register bitmap, exactly the set in spec 07 section 4
const SUBNAME_ROLES = R_SET_RESOLVER | adminOf(R_SET_RESOLVER) | R_SET_SUBREGISTRY | adminOf(R_SET_SUBREGISTRY) | adminOf(R_CAN_TRANSFER);

const DYNAMIC_KEYS = ['netted.status', 'netted.creditLimit', 'netted.outstanding', 'netted.deposit', 'netted.updatedAt'];

// DNS wire encoding (test vector: dnsEncode("a.eth") = 0x01610365746800)
function dnsEncode(name: string): `0x${string}` {
  const bytes: number[] = [];
  for (const label of normalize(name).split('.')) {
    const l = new TextEncoder().encode(label);
    bytes.push(l.length, ...l);
  }
  bytes.push(0);
  return toHex(new Uint8Array(bytes));
}
function perNameSalt(tag: string, name: string): bigint {
  return BigInt(keccak256(encodeAbiParameters(
    [{ type: 'string' }, { type: 'bytes32' }, { type: 'uint256' }],
    [tag, namehash(normalize(name)), 0n],
  )));
}

const rpc = process.env.SEPOLIA_RPC_URL!;
const owner = privateKeyToAccount(process.env.SEPOLIA_OWNER_KEY as `0x${string}`);
const agent = privateKeyToAccount(process.env.NETTED_AGENT_KEY as `0x${string}`);
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(rpc) });
const agentW = createWalletClient({ account: agent, chain: sepolia, transport: http(rpc) });

const log = (...a: unknown[]) => console.log(...a);
async function wait(hash: `0x${string}`, label: string) {
  const r = await pub.waitForTransactionReceipt({ hash });
  log(`   ${label}: ${r.status} (gas ${r.gasUsed})  ${hash}`);
  if (r.status !== 'success') throw new Error(`${label} reverted`);
  return r;
}
// deploy a proxy, verify it matches predictProxyAddress, return its address
async function deployProxy(deployerW: typeof ownerW, impl: `0x${string}`, salt: bigint, initData: `0x${string}`, label: string) {
  const predicted = await pub.readContract({ address: VERIFIABLE_FACTORY, abi: factoryAbi, functionName: 'predictProxyAddress', args: [deployerW.account.address, salt] });
  const code = await pub.getCode({ address: predicted });
  if (code && code !== '0x') { log(`   ${label}: already deployed at ${predicted}`); return predicted; }
  const hash = await deployerW.writeContract({ address: VERIFIABLE_FACTORY, abi: factoryAbi, functionName: 'deployProxy', args: [impl, salt, initData] });
  await wait(hash, `${label} deployProxy`);
  const got = await pub.getCode({ address: predicted });
  if (!got || got === '0x') throw new Error(`${label}: no code at predicted ${predicted}`);
  log(`   ${label}: predictProxyAddress matches deployed address ${predicted} ✅`);
  return predicted;
}

async function main() {
  log('=== ENS plan A/B spike on Sepolia ===');
  log('owner', owner.address, 'agent', agent.address, 'parent', PARENT);

  // ---- 0. preflight: confirm parent ownership and tokenId derivation ----
  const rawLabelhash = BigInt(keccak256(stringToHex(PARENT.split('.')[0])));
  const tokenId = await pub.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getTokenId', args: [rawLabelhash] });
  const parentOwner = await pub.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'ownerOf', args: [tokenId] });
  log('\n0. parent preflight');
  log('   rawLabelhash', '0x' + rawLabelhash.toString(16));
  log('   getTokenId  ', '0x' + tokenId.toString(16), '(low 32 bits = eac version)');
  log('   ownerOf     ', parentOwner, parentOwner.toLowerCase() === owner.address.toLowerCase() ? '== owner ✅' : 'NOT OWNER ❌');
  if (parentOwner.toLowerCase() !== owner.address.toLowerCase()) throw new Error('owner does not own parent');

  // ---- 1. parent subregistry: deploy UserRegistry proxy, setSubregistry on ETH registry ----
  log('\n1. parent subregistry');
  const existingSub = await pub.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }).catch(() => '0x0000000000000000000000000000000000000000' as `0x${string}`);
  let subregistry: `0x${string}`;
  if (existingSub && existingSub !== '0x0000000000000000000000000000000000000000') {
    subregistry = existingSub as `0x${string}`;
    log('   subregistry already set:', subregistry);
  } else {
    const regSalt = perNameSalt('netted.subregistry', PARENT);
    const regInit = encodeFunctionData({ abi: registryAbi, functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: R_REGISTRAR | adminOf(R_REGISTRAR) | R_RENEW | adminOf(R_RENEW) }]] });
    subregistry = await deployProxy(ownerW, USER_REGISTRY_IMPL, regSalt, regInit, 'UserRegistry');
    await wait(await ownerW.writeContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'setSubregistry', args: [rawLabelhash, subregistry] }), 'setSubregistry(parent)');
  }

  // ---- 2. deploy per-name resolver for spike.netted.eth, owner as sole admin ----
  log('\n2. spike resolver (owner = admin only; agent NOT in initial grants)');
  const spikeName = `spike.${PARENT}`;
  const resSalt = perNameSalt('netted.resolver', spikeName);
  const resInit = encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: RES_ADMIN }], []] });
  const resolver = await deployProxy(ownerW, PERMISSIONED_RESOLVER_IMPL, resSalt, resInit, 'Resolver');

  // ---- 3. register spike on the subregistry pointing at that resolver ----
  log('\n3. register', spikeName);
  const spikeExists = await pub.readContract({ address: subregistry, abi: registryAbi, functionName: 'getResolver', args: ['spike'] }).catch(() => '0x0000000000000000000000000000000000000000' as `0x${string}`);
  if (spikeExists && spikeExists !== '0x0000000000000000000000000000000000000000') {
    log('   spike already registered, resolver:', spikeExists);
  } else {
    await wait(await ownerW.writeContract({ address: subregistry, abi: registryAbi, functionName: 'register', args: ['spike', owner.address, '0x0000000000000000000000000000000000000000', resolver, SUBNAME_ROLES, PARENT_EXPIRY] }), 'register(spike)');
  }

  // ---- 4. grant the agent per-key setter roles for exactly the 5 dynamic keys (plan A) ----
  log('\n4. grantSetterRoles for the 5 dynamic keys -> agent');
  let planAgrantOk = true;
  for (const key of DYNAMIC_KEYS) {
    const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: ['0x', key, ''] });
    try {
      await wait(await ownerW.writeContract({ address: resolver, abi: resolverAbi, functionName: 'grantSetterRoles', args: [setter, agent.address] }), `grantSetterRoles(${key})`);
    } catch (e) {
      planAgrantOk = false;
      log(`   grantSetterRoles(${key}) FAILED:`, (e as Error).message.split('\n')[0]);
    }
  }

  // ---- 5. the three plan-A tests (spec 07 section 5) ----
  log('\n5. plan-A tests');
  const dns = dnsEncode(spikeName);
  const hasRootText = await pub.readContract({ address: resolver, abi: resolverAbi, functionName: 'hasRootRoles', args: [RES_SET_TEXT, agent.address] });
  const t1 = hasRootText === false;
  log(`   T1 hasRootRoles(ROLE_SET_TEXT, agent) == false : ${hasRootText}  ${t1 ? '✅' : '❌'}`);

  let t2 = false;
  try {
    await wait(await agentW.writeContract({ address: resolver, abi: resolverAbi, functionName: 'setText', args: [dns, 'netted.status', 'active'] }), 'agent setText(netted.status)');
    t2 = true;
  } catch (e) { log('   T2 agent setText(netted.status) FAILED:', (e as Error).message.split('\n')[0]); }
  log(`   T2 agent can set netted.status : ${t2 ? '✅' : '❌'}`);

  let t3 = false;
  try {
    await agentW.writeContract({ address: resolver, abi: resolverAbi, functionName: 'setText', args: [dns, 'description', 'hacked'] });
    log('   T3 agent setText(description) SUCCEEDED (should have reverted) ❌');
  } catch { t3 = true; log('   T3 agent setText(description) reverted as expected ✅'); }

  const planA = planAgrantOk && t1 && t2 && t3;
  log(`\n   >>> PLAN ${planA ? 'A works (per-key delegation)' : 'B needed (resolver-wide text rights)'} <<<`);

  // ---- 6. handover probe: agent-admin resolver -> grant owner admin, agent gives up its own roles ----
  log('\n6. regrow handover probe (agent deploys, then hands over)');
  let handover = false;
  try {
    const hName = `handover.${PARENT}`;
    const hSalt = perNameSalt('netted.resolver', hName);
    const hInit = encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [[{ account: agent.address, roleBitmap: RES_ADMIN }], []] });
    const hRes = await deployProxy(agentW, PERMISSIONED_RESOLVER_IMPL, hSalt, hInit, 'HandoverResolver');
    await wait(await agentW.writeContract({ address: hRes, abi: resolverAbi, functionName: 'grantRootRoles', args: [RES_ADMIN, owner.address] }), 'agent grants owner admin');
    await wait(await agentW.writeContract({ address: hRes, abi: resolverAbi, functionName: 'revokeRootRoles', args: [RES_ADMIN, agent.address] }), 'agent revokes own roles');
    const agentStill = await pub.readContract({ address: hRes, abi: resolverAbi, functionName: 'hasRootRoles', args: [RES_ADMIN, agent.address] });
    const ownerNow = await pub.readContract({ address: hRes, abi: resolverAbi, functionName: 'hasRootRoles', args: [RES_ADMIN, owner.address] });
    handover = agentStill === false && ownerNow === true;
    log(`   agent still has roles: ${agentStill} ; owner has roles: ${ownerNow}  ${handover ? '✅' : '❌'}`);
  } catch (e) {
    log('   handover FAILED:', (e as Error).message.split('\n')[0]);
  }
  log(`   >>> HANDOVER ${handover ? 'works (regrow hands admin to owner)' : 'does NOT work (README fallback: agent keeps full rights on regrown names)'} <<<`);

  log('\n=== VERDICT ===');
  log(`ENS_PLAN=${planA ? 'A' : 'B'}   HANDOVER=${handover ? 'yes' : 'no'}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
