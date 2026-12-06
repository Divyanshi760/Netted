/**
 * verify-data-key.ts — secret-safe check that a DATA_AGENT_KEY maps to the data agent account.
 *
 * Prints ONLY the derived public EVM address (never the key). Run it with the value you intend to
 * put in Render's DATA_AGENT_KEY to confirm it derives the expected account before deploying.
 *
 *   DATA_AGENT_KEY='<paste candidate>' node --import tsx scripts/verify-data-key.ts
 *
 * Expected: account 0.0.11727559 / evm 0xf362a3a1bf447d112403715842c9d8afbacdb197
 * The parse mirrors exact-payment.ts exactly: fromStringECDSA(value without a leading 0x).
 */
import { PrivateKey } from '@hashgraph/sdk';

const EXPECTED_EVM = '0xf362a3a1bf447d112403715842c9d8afbacdb197';
const raw = process.env.DATA_AGENT_KEY ?? '';

if (!raw) {
  console.error('Set DATA_AGENT_KEY in the environment (the candidate value). It is never printed.');
  process.exit(2);
}

// Flag the common paste hazards without revealing the key.
const hazards: string[] = [];
if (raw !== raw.trim()) hazards.push('surrounding whitespace/newline');
if (/^['"]|['"]$/.test(raw)) hazards.push('surrounding quotes');
if (/\s/.test(raw.trim())) hazards.push('internal whitespace');
const body = raw.trim().replace(/^0x/i, '');
if (!/^[0-9a-fA-F]+$/.test(body)) hazards.push('non-hex characters');
console.log(`length: ${raw.length} chars (hex body ${body.length})  has-0x-prefix: ${/^0x/i.test(raw.trim())}`);
if (hazards.length) console.log(`⚠ possible paste issues: ${hazards.join(', ')}`);

try {
  const key = PrivateKey.fromStringECDSA(body);
  const evm = `0x${key.publicKey.toEvmAddress()}`;
  const match = evm.toLowerCase() === EXPECTED_EVM.toLowerCase();
  console.log(`derived evm:  ${evm}`);
  console.log(`expected evm: ${EXPECTED_EVM}`);
  console.log(match ? '✅ MATCH — this key controls 0.0.11727559' : '❌ MISMATCH — this key does NOT control the data agent account');
  process.exit(match ? 0 : 1);
} catch (error) {
  console.log(`❌ could not parse as an ECDSA key: ${(error as Error).message}`);
  process.exit(1);
}
