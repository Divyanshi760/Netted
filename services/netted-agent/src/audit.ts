import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk';
import { canonicalJson } from './hcs/log.js';

export function createAudit(account: string, privateKey: string, topic: string) {
  const key = PrivateKey.fromStringECDSA(privateKey.replace(/^0x/i, ''));
  const client = Client.forTestnet().setOperator(account, key).setMaxAttempts(2).setRequestTimeout(12_000);
  async function submit(message: object) {
    const body = canonicalJson(message);
    if (Buffer.byteLength(body) >= 1_000) throw new Error('HCS message exceeds single-chunk limit');
    const response = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(body).execute(client);
    return async () => {
      const receipt = await response.getReceipt(client);
      if (receipt.status.toString() !== 'SUCCESS' || !receipt.topicSequenceNumber) throw new Error('HCS submission failed');
      return { topic, sequence: receipt.topicSequenceNumber.toString(), transaction: response.transactionId.toString() };
    };
  }
  return Object.assign(async (message: object) => (await submit(message))(), { submit });
}
