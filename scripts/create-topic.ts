import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccountId, Client, PrivateKey, TopicCreateTransaction, TopicInfoQuery, TopicMessageSubmitTransaction, TransactionId, TransactionReceiptQuery } from '@hashgraph/sdk';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { readRootEnv, updateRootEnv } from './env.js';

const env = readRootEnv();
assert.ok(env.NETTED_AGENT_KEY, 'NETTED_AGENT_KEY is required');
const mirror = env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com';
const rawKey = env.NETTED_AGENT_KEY.replace(/^0x/i, '');
const address = privateKeyToAccount(`0x${rawKey}` as Hex).address.toLowerCase();
if (env.NETTED_AGENT_ADDRESS) assert.equal(address, env.NETTED_AGENT_ADDRESS.toLowerCase());
let accountId = env.NETTED_AGENT_ACCOUNT_ID;
if (!accountId) {
  const response = await fetch(new URL(`/api/v1/accounts/${address}`, mirror), { signal: AbortSignal.timeout(8_000) });
  assert.ok(response.ok, `Agent lookup returned HTTP ${response.status}`);
  const resolved = await response.json() as { account: string; evm_address: string };
  assert.equal(resolved.evm_address.toLowerCase(), address);
  accountId = resolved.account;
  updateRootEnv({ NETTED_AGENT_ACCOUNT_ID: accountId });
}
const key = PrivateKey.fromStringECDSA(rawKey);
const account = AccountId.fromString(accountId);
const client = Client.forTestnet().setOperator(account, key).setRequestTimeout(12_000);

try {
  let topicId = env.HCS_TOPIC_ID;
  if (!topicId) {
    const pending = env.HCS_TOPIC_CREATE_TX_ID;
    const id = pending ? TransactionId.fromString(pending) : TransactionId.generate(account);
    if (!pending) {
      updateRootEnv({ HCS_TOPIC_CREATE_TX_ID: id.toString() });
      await new TopicCreateTransaction()
        .setTopicMemo('Netted agent decisions')
        .setSubmitKey(key.publicKey)
        .setTransactionId(id)
        .execute(client);
    }
    const receipt = await new TransactionReceiptQuery().setTransactionId(id).execute(client);
    assert.equal(receipt.status.toString(), 'SUCCESS');
    assert.ok(receipt.topicId);
    topicId = receipt.topicId.toString();
    updateRootEnv({ HCS_TOPIC_ID: topicId, HCS_TOPIC_CREATE_TX_ID: undefined });
  }

  const info = await new TopicInfoQuery().setTopicId(topicId).execute(client);
  assert.equal(info.submitKey?.toString(), key.publicKey.toString(), 'Unexpected topic submit key');
  const message = { v: 1, type: 'test', id: randomUUID(), ts: Math.floor(Date.now() / 1000) };
  const result = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId).setMessage(JSON.stringify(message)).execute(client);
  const receipt = await result.getReceipt(client);
  assert.equal(receipt.status.toString(), 'SUCCESS');
  const sequence = receipt.topicSequenceNumber?.toString();
  assert.ok(sequence);
  const url = new URL(`/api/v1/topics/${topicId}/messages/${sequence}`, mirror);
  console.log({ topicId, sequence, transaction: result.transactionId.toString(), mirror: url.href });
  let verified = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (response.status === 404) {
      await sleep(1_500);
      continue;
    }
    assert.ok(response.ok, `Mirror returned HTTP ${response.status}`);
    const indexed = await response.json() as { message: string };
    assert.deepEqual(JSON.parse(Buffer.from(indexed.message, 'base64').toString('utf8')), message);
    console.log('Mirror message verified', message.id);
    verified = true;
    break;
  }
  assert.ok(verified, 'Message did not appear in the Mirror Node');
} finally {
  client.close();
}
