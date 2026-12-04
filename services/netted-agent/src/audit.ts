import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk';

export function createAudit(account: string, privateKey: string, topic: string) {
  const key = PrivateKey.fromStringECDSA(privateKey.replace(/^0x/i, ''));
  const client = Client.forTestnet().setOperator(account, key).setMaxAttempts(2).setRequestTimeout(12_000);
  return async (message: object) => {
    const body = JSON.stringify(message);
    if (Buffer.byteLength(body) >= 1_000) throw new Error('HCS message exceeds single-chunk limit');
    const response = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(body).execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status.toString() !== 'SUCCESS' || !receipt.topicSequenceNumber) throw new Error('HCS submission failed');
    return { topic, sequence: receipt.topicSequenceNumber.toString(), transaction: response.transactionId.toString() };
  };
}
