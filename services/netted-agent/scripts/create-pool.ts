import assert from 'node:assert/strict';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, erc20Abi, formatEther, formatUnits, getAddress, http,
  isAddressEqual, parseAbi, toFunctionSelector, zeroAddress,
} from 'viem';
import type { Abi, Address, Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { readRootEnv, updateRootEnv } from '../../../scripts/env.js';

const router = getAddress('0x0000000000000000000000000000000000004b40');
const expectedFactory = getAddress('0x00000000000000000000000000000000000026e7');
const mirror = 'https://testnet.mirrornode.hedera.com/api/v1';
const routerAbi = parseAbi([
  'function factory() view returns (address)',
  'function getAmountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) pure returns (uint256)',
  'function addLiquidityNewPool(address tokenA, address tokenB, uint256 amountADesired, uint256 amountBDesired, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline) payable returns (uint256 amountA, uint256 amountB, uint256 liquidity)',
]);
const factoryAbi = parseAbi([
  'function getPair(address tokenA, address tokenB) view returns (address)',
  'function pairCreateFee() view returns (uint256)',
]);
const pairAbi = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getReserves() view returns (uint112, uint112, uint32)',
  'function lpToken() view returns (address)',
]);
const lcolAmount = 2_000n * 10n ** 8n;
const lusdAmount = 1_700n * 10n ** 6n;

async function mirrorJson<T>(path: string): Promise<T> {
  const response = await fetch(`${mirror}${path}`, { signal: AbortSignal.timeout(15_000) });
  assert.ok(response.ok, `Mirror ${path} returned HTTP ${response.status}`);
  return await response.json() as T;
}

async function main() {
  const env = readRootEnv();
  assert.ok(/^\d+\.\d+\.\d+$/.test(env.DEPLOYER_ACCOUNT_ID ?? ''), 'Set DEPLOYER_ACCOUNT_ID');
  assert.ok(/^(?:0x)?[\da-f]{64}$/i.test(env.DEPLOYER_KEY ?? ''), 'Set the raw ECDSA DEPLOYER_KEY');
  assert.ok(env.LCOL_EVM && env.LUSD_EVM, 'Create and configure LCOL and LUSD first');
  const account = privateKeyToAccount(`0x${env.DEPLOYER_KEY!.replace(/^0x/i, '')}`);
  const lcol = getAddress(env.LCOL_EVM);
  const lusd = getAddress(env.LUSD_EVM);
  const relay = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
  const chain = hederaTestnet;
  const publicClient = createPublicClient({ chain, transport: http(relay, { retryCount: 0 }) });
  const wallet = createWalletClient({ chain, account, transport: http(relay, { retryCount: 0 }) });
  assert.equal(await publicClient.getChainId(), 296, 'Unexpected relay chain ID');

  const [factory, quote, code, mirrorAccount] = await Promise.all([
    publicClient.readContract({ address: router, abi: routerAbi, functionName: 'factory' }),
    publicClient.readContract({
      address: router, abi: routerAbi, functionName: 'getAmountOut', args: [1_000_000n, 1_000_000n, 2_000_000n],
    }),
    publicClient.getCode({ address: router }),
    mirrorJson<{ evm_address: Address; max_automatic_token_associations: number }>(`/accounts/${env.DEPLOYER_ACCOUNT_ID}`),
  ]);
  assert.ok(isAddressEqual(factory, expectedFactory), 'Unexpected SaucerSwap V1 factory');
  assert.equal(quote, 998_497n, 'Live SaucerSwap quote disagrees with the 0.3% formula');
  for (const signature of ['swapExactTokensForTokens(uint256,uint256,address[],address,uint256)',
    'addLiquidityNewPool(address,address,uint256,uint256,uint256,uint256,address,uint256)']) {
    const selector = toFunctionSelector(signature).slice(2);
    const instruction = selector.startsWith('00') ? `62${selector.slice(2)}` : `63${selector}`;
    assert.ok(code?.includes(instruction), `Live router is missing the ${signature} selector`);
  }
  assert.ok(isAddressEqual(mirrorAccount.evm_address, account.address), 'Deployer EVM alias does not match its key');
  console.log(`SaucerSwap V1 router ${router}, factory ${factory}, 0.3% quote and both selectors verified`);

  const findPair = () => publicClient.readContract({ address: factory, abi: factoryAbi, functionName: 'getPair', args: [lcol, lusd] });
  const priorPair = await findPair();
  if (!isAddressEqual(priorPair, zeroAddress)) {
    assert.ok(env.LCOL_LUSD_PAIR && isAddressEqual(getAddress(env.LCOL_LUSD_PAIR), priorPair),
      `Factory already has pair ${priorPair}. Inspect that pool before running again.`);
    console.log(`LCOL/LUSD pair already recorded: ${priorPair}`);
    return;
  }
  assert.ok(!env.LCOL_LUSD_PAIR, 'The configured LCOL_LUSD_PAIR disagrees with the factory');
  assert.ok(mirrorAccount.max_automatic_token_associations === -1 || mirrorAccount.max_automatic_token_associations > 0,
    'The deployer needs an automatic association slot for the new LP token');

  const balance = (address: Address, owner: Address) =>
    publicClient.readContract({ address, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
  const [fee, rate, hbar, beforeLcol, beforeLusd] = await Promise.all([
    publicClient.readContract({ address: factory, abi: factoryAbi, functionName: 'pairCreateFee' }),
    mirrorJson<{ current_rate: { hbar_equivalent: number; cent_equivalent: number; expiration_time: number } }>(
      '/network/exchangerate',
    ),
    publicClient.getBalance({ address: account.address }),
    balance(lcol, account.address),
    balance(lusd, account.address),
  ]);
  const { hbar_equivalent, cent_equivalent, expiration_time } = rate.current_rate;
  assert.ok(hbar_equivalent > 0 && cent_equivalent > 0 && expiration_time > Math.floor(Date.now() / 1000),
    'The mirror did not return a current exchange rate');
  const numerator = fee * BigInt(hbar_equivalent);
  const denominator = BigInt(cent_equivalent);
  const value = ((numerator + denominator - 1n) / denominator) * 10n ** 10n;
  assert.ok(hbar > value, `The deployer needs more than ${formatEther(value)} test HBAR to pay the pool fee and gas`);
  assert.ok(beforeLcol >= lcolAmount && beforeLusd >= lusdAmount, 'The deployer lacks the initial liquidity balances');
  console.log(`Factory fee: ${fee} tinycents, sending ${formatEther(value)} test HBAR. Initial liquidity: 2,000 LCOL / 1,700 LUSD.`);

  async function send(label: string, address: Address, abi: Abi, functionName: string, args: readonly unknown[], value?: bigint) {
    const call = { account, address, abi, functionName, args, value };
    const estimate = await publicClient.estimateContractGas(call);
    const gas = (estimate * 120n + 99n) / 100n;
    const hash = await wallet.writeContract({ ...call, gas });
    console.log(`${label} submitted: ${hash} (gas limit ${gas})`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
    console.log(`${label}: ${receipt.status}, gas used ${receipt.gasUsed}`);
    if (receipt.status === 'reverted') {
      await publicClient.simulateContract({ ...call, blockNumber: receipt.blockNumber });
      throw new Error(`${label} reverted: ${hash}. Hashio replay returned no revert reason.`);
    }
  }

  for (const [label, address, amount] of [['LCOL', lcol, lcolAmount], ['LUSD', lusd, lusdAmount]] as const) {
    const allowance = await publicClient.readContract({
      address, abi: erc20Abi, functionName: 'allowance', args: [account.address, router],
    });
    if (allowance !== amount) await send(`Approve ${label}`, address, erc20Abi, 'approve', [router, amount]);
  }
  assert.ok(isAddressEqual(await findPair(), zeroAddress), 'The pair appeared before submission; no liquidity sent');
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 180);
  await send('Create and fund pool', router, routerAbi, 'addLiquidityNewPool', [
    lcol, lusd, lcolAmount, lusdAmount, lcolAmount * 99n / 100n, lusdAmount * 99n / 100n, account.address, deadline,
  ], value);

  const pair = await findPair();
  assert.ok(!isAddressEqual(pair, zeroAddress), 'The pool receipt succeeded but the factory still returns no pair');
  const [token0, token1, reserves, lpToken, afterLcol, afterLusd] = await Promise.all([
    publicClient.readContract({ address: pair, abi: pairAbi, functionName: 'token0' }),
    publicClient.readContract({ address: pair, abi: pairAbi, functionName: 'token1' }),
    publicClient.readContract({ address: pair, abi: pairAbi, functionName: 'getReserves' }),
    publicClient.readContract({ address: pair, abi: pairAbi, functionName: 'lpToken' }),
    balance(lcol, account.address),
    balance(lusd, account.address),
  ]);
  const forward = isAddressEqual(token0, lcol) && isAddressEqual(token1, lusd);
  assert.ok(forward || (isAddressEqual(token0, lusd) && isAddressEqual(token1, lcol)), 'Unexpected pair tokens');
  assert.equal(reserves[forward ? 0 : 1], lcolAmount, 'Unexpected LCOL reserve');
  assert.equal(reserves[forward ? 1 : 0], lusdAmount, 'Unexpected LUSD reserve');
  assert.equal(beforeLcol - afterLcol, lcolAmount, 'Unexpected LCOL spent');
  assert.equal(beforeLusd - afterLusd, lusdAmount, 'Unexpected LUSD spent');
  const lpBalance = await balance(lpToken, account.address);
  assert.ok(lpBalance > 0n, 'No LP tokens were received');

  updateRootEnv({ SAUCERSWAP_ROUTER: router, SAUCERSWAP_FACTORY: factory, LCOL_LUSD_PAIR: pair });
  console.log(`Saved pool ${pair} to .env. The deployer received ${formatUnits(lpBalance, 8)} LP tokens (${lpToken}).`);
}

const lockPath = new URL('../../../.env.bootstrap.lock', import.meta.url);
try {
  const lock = openSync(lockPath, 'wx', 0o600);
  try {
    await main();
  } finally {
    closeSync(lock);
    unlinkSync(lockPath);
  }
} catch (error) {
  console.error((error instanceof Error ? error.message : String(error)).replace(/\b(?:0x)?[0-9a-f]{64}\b/gi, '[redacted]'));
  process.exitCode = 1;
}
