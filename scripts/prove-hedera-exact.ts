import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AccountId, Client, Hbar, PrivateKey, Transaction, TransactionId, TransferTransaction } from '@hashgraph/sdk';
import { makeTestnet } from './testnet.js';

const { env, agents } = makeTestnet();
const { 'member-a': buyer, 'member-b': seller } = agents;
const token = env.LUSD_TOKEN_ID;
assert.ok(token, 'LUSD_TOKEN_ID is required');
const amount = 10_000n;
const memo = randomUUID();
const feePayer = AccountId.fromString(seller.accountId);
const buyerKey = PrivateKey.fromStringECDSA(buyer.privateKey.slice(2));
const sellerKey = PrivateKey.fromStringECDSA(seller.privateKey.slice(2));
const network = Client.forTestnet().setMaxAttempts(2).setRequestTimeout(12_000).setOperator(feePayer, sellerKey);

try {
  const request = {
    x402Version: 2,
    resource: { url: 'https://netted.example/analysis', description: 'Exact payment test', mimeType: 'application/json' },
    accepted: {
      scheme: 'exact', network: 'hedera:testnet', amount: String(amount), asset: token, payTo: seller.accountId,
      maxTimeoutSeconds: 60, extra: { feePayer: seller.accountId, memo },
    },
  };
  const transaction = new TransferTransaction()
    .setTransactionId(TransactionId.generate(feePayer))
    .setTransactionMemo(memo)
    .setTransactionValidDuration(60)
    .setMaxTransactionFee(new Hbar(1))
    .addTokenTransfer(token, buyer.accountId, -amount)
    .addTokenTransfer(token, seller.accountId, amount)
    .freezeWith(network);
  const partial = await transaction.sign(buyerKey);
  const header = Buffer.from(JSON.stringify({
    ...request, payload: { transaction: Buffer.from(partial.toBytes()).toString('base64') },
  })).toString('base64');
  const payment = JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as typeof request & { payload: { transaction: string } };
  assert.deepEqual(payment.accepted, request.accepted);

  const decoded = Transaction.fromBytes(Buffer.from(payment.payload.transaction, 'base64'));
  assert.ok(decoded instanceof TransferTransaction);
  const id = decoded.transactionId;
  assert.ok(id && !id.scheduled && !id.nonce);
  assert.equal(id.accountId?.toString(), seller.accountId);
  assert.equal(decoded.transactionMemo, memo);
  assert.equal(decoded.transactionValidDuration, 60);
  assert.equal(decoded.hbarTransfersList.length, 0);
  assert.equal(decoded.nftTransfers.size, 0);
  assert.equal(decoded.tokenTransfers.size, 1);
  const transfers = decoded.tokenTransfers.get(token);
  assert.equal(transfers?.size, 2);
  assert.equal(transfers.get(AccountId.fromString(buyer.accountId))?.toString(), String(-amount));
  assert.equal(transfers.get(feePayer)?.toString(), String(amount));
  const submitted = await (await decoded.sign(sellerKey)).execute(network);
  const receipt = await submitted.getReceipt(network);
  assert.equal(receipt.status.toString(), 'SUCCESS');
  const record = await submitted.getRecord(network);
  assert.equal(record.transactionId.accountId?.toString(), seller.accountId);
  assert.ok(Number(record.transactionFee.toTinybars().toString()) > 0);
  console.log({
    scheme: 'exact', transaction: record.transactionId.toString(), feePayer: seller.accountId,
    feeTinybar: record.transactionFee.toTinybars().toString(), amount: String(amount),
    hashscan: `https://hashscan.io/testnet/transaction/${record.transactionId.toString().replace('@', '-').replace(/\.(\d+)$/, '-$1')}`,
  });
} finally {
  network.close();
}
