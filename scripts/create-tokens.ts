import assert from 'node:assert/strict';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import {
  AccountId, Client, PrivateKey, Status, TokenCreateTransaction, TokenId, TokenInfoQuery, TokenSupplyType,
  TokenType, TransactionId, TransactionReceiptQuery,
} from '@hashgraph/sdk';

import { readRootEnv, updateRootEnv } from './env.js';
const lockPath = new URL('../.env.bootstrap.lock', import.meta.url);
const tokens = [{ symbol: 'LUSD', decimals: 6 }, { symbol: 'LCOL', decimals: 8 }] as const;

async function verifyDeployer(accountId: AccountId, key: PrivateKey) {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${accountId}`, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, `Testnet deployer lookup returned HTTP ${response.status}`);
  const account = await response.json() as {
    evm_address?: string; key?: { _type: string }; balance?: { balance: number };
  };
  const expected = key.publicKey.toEvmAddress().replace(/^0x/i, '').toLowerCase();
  assert.ok(account.key?._type === 'ECDSA_SECP256K1', 'The testnet deployer must have an ECDSA key');
  assert.ok(account.evm_address?.toLowerCase() === `0x${expected}`, 'The deployer key must match the account EVM alias');
  assert.ok((account.balance?.balance ?? 0) > 0, 'The deployer needs test HBAR');
}

async function main() {
  const lock = openSync(lockPath, 'wx', 0o600);
  try {
    const env = readRootEnv();
    assert.ok(/^\d+\.\d+\.\d+$/.test(env.DEPLOYER_ACCOUNT_ID ?? ''), 'Set DEPLOYER_ACCOUNT_ID in the root .env');
    assert.ok(/^(?:0x)?[\da-f]{64}$/i.test(env.DEPLOYER_KEY ?? ''), 'Set DEPLOYER_KEY to the raw ECDSA key in the root .env');
    const accountId = AccountId.fromString(env.DEPLOYER_ACCOUNT_ID!);
    const key = PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''));
    await verifyDeployer(accountId, key);

    const client = Client.forTestnet().setOperator(accountId, key);
    try {
      for (const { symbol, decimals } of tokens) {
        const idVar = `${symbol}_TOKEN_ID`;
        const evmVar = `${symbol}_EVM`;
        const pendingVar = `${symbol}_CREATE_TX_ID`;
        const initialSupply = 1_000_000n * 10n ** BigInt(decimals);
        let tokenId: TokenId;

        if (env[idVar]) {
          tokenId = TokenId.fromString(env[idVar]);
          const info = await new TokenInfoQuery().setTokenId(tokenId).execute(client);
          assert.ok(
            info.name === symbol && info.symbol === symbol && info.decimals === decimals &&
            info.treasuryAccountId?.toString() === accountId.toString(),
            `${idVar} already refers to a token with unexpected metadata`,
          );
        } else {
          assert.ok(!env[evmVar], `${evmVar} is set without ${idVar}; resolve that before creating another token`);
          let receipt;
          if (env[pendingVar]) {
            console.log(`Checking the saved ${symbol} transaction ${env[pendingVar]}`);
            receipt = await new TransactionReceiptQuery()
              .setTransactionId(TransactionId.fromString(env[pendingVar]))
              .setValidateStatus(true)
              .execute(client);
          } else {
            const transactionId = TransactionId.generate(accountId);
            const transaction = new TokenCreateTransaction()
              .setTokenName(symbol)
              .setTokenSymbol(symbol)
              .setTokenType(TokenType.FungibleCommon)
              .setSupplyType(TokenSupplyType.Infinite)
              .setDecimals(decimals)
              .setInitialSupply(initialSupply)
              .setTreasuryAccountId(accountId)
              .setSupplyKey(key.publicKey)
              .setTransactionId(transactionId)
              .setRegenerateTransactionId(false);
            updateRootEnv({ [pendingVar]: transactionId.toString() });
            console.log(`Creating ${symbol} with ${decimals} decimals and ${initialSupply} base units. Transaction ${transactionId}`);
            const submitted = await transaction.execute(client);
            receipt = await submitted.getReceipt(client);
          }
          assert.ok(receipt.status === Status.Success && receipt.tokenId, `${symbol} receipt did not confirm token creation`);
          tokenId = receipt.tokenId;
        }
        const evm = `0x${tokenId.toSolidityAddress()}`;
        assert.ok(!env[evmVar] || env[evmVar].toLowerCase() === evm.toLowerCase(), `${evmVar} disagrees with ${idVar}`);
        updateRootEnv({ [idVar]: tokenId.toString(), [evmVar]: evm, [pendingVar]: undefined });
        console.log(`${symbol}: ${tokenId} (${evm}) saved to .env`);
      }
    } finally {
      client.close();
    }
  } finally {
    closeSync(lock);
    unlinkSync(lockPath);
  }
}

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message.replace(/\b(?:0x)?[0-9a-f]{64}\b/gi, '[redacted]'));
  process.exitCode = 1;
});
