import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader,
  encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { Client, PrivateKey, createClientHederaSigner, createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction, createHederaVerifyPayerSignature, extractTransactionFromPayload, inspectHederaTransaction, type ExactHederaPayloadV2 } from '@x402/hedera';
import { ExactHederaScheme as Buyer } from '@x402/hedera/exact/client';
import { ExactHederaScheme as Facilitator } from '@x402/hedera/exact/facilitator';
import { HEDERA_EXACT_SCHEME, HEDERA_NATIVE_NETWORK, PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER, PAYMENT_SIGNATURE_HEADER, X402_VERSION } from './constants.js';

type Account = { accountId: string; key: string; asset: string };
const parseKey = (value: string) => PrivateKey.fromStringECDSA(value.replace(/^0x/i, ''));

export function createExactPaywall(account: Account, mirrorNodeUrl: string) {
  const key = parseKey(account.key);
  let client: Client | undefined;
  const facilitator = new Facilitator({
    getAddresses: () => [account.accountId],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction(() => client ??= Client.forTestnet().setOperator(account.accountId, key), key),
    verifyPayerSignature: createHederaVerifyPayerSignature({ mirrorNodeUrl }),
    preflightTransfer: createHederaPreflightTransfer({ mirrorNodeUrl }),
  });

  const attempts = new Map<string, number>();
  return async (request: Request, amount: bigint, deliver: () => Promise<unknown>,
    sold: (sale: { buyer?: string; amount: string; transaction: string }) => void) => {
    const resource = { url: request.url, mimeType: 'application/json' };
    const requirements: PaymentRequirements = {
      scheme: HEDERA_EXACT_SCHEME, network: HEDERA_NATIVE_NETWORK, asset: account.asset,
      amount: amount.toString(), payTo: account.accountId, maxTimeoutSeconds: 60,
      extra: { feePayer: account.accountId },
    };
    const paymentRequired = (error?: string) => Response.json({ error: error ?? 'Payment required' }, {
      status: 402,
      headers: { [PAYMENT_REQUIRED_HEADER]: encodePaymentRequiredHeader({
        x402Version: X402_VERSION, error, resource, accepts: [requirements],
      }) },
    });
    const header = request.headers.get(PAYMENT_SIGNATURE_HEADER);
    if (!header) return paymentRequired();
    let payload;
    let transactionId: string;
    try {
      payload = decodePaymentSignatureHeader(header);
      const transaction = extractTransactionFromPayload(payload.payload as ExactHederaPayloadV2);
      transactionId = inspectHederaTransaction(transaction).transactionId;
      if (!transactionId) return paymentRequired('Missing transaction ID');
      if (payload.resource?.url !== resource.url) return paymentRequired('Resource mismatch');
      const verification = await facilitator.verify(payload, requirements);
      if (!verification.isValid) return paymentRequired(verification.invalidReason);
    } catch {
      return paymentRequired('Invalid payment');
    }
    // Produce the response before settlement so an unavailable upstream never charges the buyer.
    let data;
    try { data = await deliver(); }
    catch { return Response.json({ error: 'Data unavailable' }, { status: 503 }); }
    const now = Date.now();
    for (const [id, expires] of attempts) {
      if (expires > now) break;
      attempts.delete(id);
    }
    if (attempts.has(transactionId)) return paymentRequired('Payment already submitted');
    attempts.set(transactionId, now + 600_000);
    const result = await facilitator.settle(payload, requirements);
    if (!result.success) return paymentRequired(result.errorReason);
    sold({ buyer: result.payer, amount: requirements.amount, transaction: result.transaction });
    return Response.json(data, { headers: { [PAYMENT_RESPONSE_HEADER]: encodePaymentResponseHeader(result) } });
  };
}

export function createExactBuyer(account: Account) {
  const buyer = new Buyer(createClientHederaSigner(account.accountId, parseKey(account.key)));
  return async (url: URL, seller: string, maximum: bigint, allowWrite = () => true) => {
    const first = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
    const challenge = first.headers.get(PAYMENT_REQUIRED_HEADER);
    if (first.status !== 402 || !challenge) throw new Error('Expected x402 payment requirements');
    const required = decodePaymentRequiredHeader(challenge);
    const accepted = required.accepts.find(r => r.scheme === HEDERA_EXACT_SCHEME && r.network === HEDERA_NATIVE_NETWORK
      && r.asset === account.asset && r.payTo === seller && r.extra?.feePayer === seller
      && /^\d+$/.test(r.amount) && BigInt(r.amount) > 0n && BigInt(r.amount) <= maximum);
    if (required.x402Version !== X402_VERSION || !accepted || !required.resource?.url) {
      throw new Error('Unexpected x402 payment requirements');
    }
    if (!allowWrite()) throw new Error('Agent paused');
    const payment = await buyer.createPaymentPayload(X402_VERSION, accepted);
    if (!allowWrite()) throw new Error('Agent paused');
    const response = await fetch(url, { signal: AbortSignal.timeout(25_000), redirect: 'error', headers: {
      [PAYMENT_SIGNATURE_HEADER]: encodePaymentSignatureHeader({ ...payment, accepted, resource: required.resource }),
    } });
    const receipt = response.headers.get(PAYMENT_RESPONSE_HEADER);
    if (!response.ok || !receipt) throw new Error(`Data purchase returned HTTP ${response.status}`);
    const settled = decodePaymentResponseHeader(receipt);
    if (!settled.success) throw new Error('Data payment did not settle');
    return { response, amount: BigInt(accepted.amount), transaction: settled.transaction };
  };
}
