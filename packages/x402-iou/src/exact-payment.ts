import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader,
  encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { AccountId, Client, PrivateKey, TokenId, TransactionId, TransferTransaction, createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction, createHederaVerifyPayerSignature, extractTransactionFromPayload, inspectHederaTransaction, type ExactHederaPayloadV2 } from '@x402/hedera';
import { ExactHederaScheme as Buyer } from '@x402/hedera/exact/client';
import { ExactHederaScheme as Facilitator } from '@x402/hedera/exact/facilitator';
import { HEDERA_EXACT_SCHEME, HEDERA_NATIVE_NETWORK, PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER, PAYMENT_SIGNATURE_HEADER, X402_VERSION } from './constants.js';

type Account = { accountId: string; key: string; asset: string };
const parseKey = (value: string) => PrivateKey.fromStringECDSA(value.replace(/^0x/i, ''));

// Freeze the payer's transfer against every testnet node, so the facilitator's own client can
// submit from whichever node it picks. The stock payer client freezes on a single random node;
// if that node is not usable by the facilitator the submit fails. Signing for all nodes lets the
// facilitator's SDK choose and fall back across nodes during execute.
const TESTNET_NODE_IDS = ['0.0.3', '0.0.4', '0.0.5', '0.0.6', '0.0.7', '0.0.8', '0.0.9'].map((id) => AccountId.fromString(id));

function createAllNodeSigner(account: Account) {
  const key = parseKey(account.key);
  const payer = AccountId.fromString(account.accountId);
  return {
    accountId: payer.toString(),
    createPartiallySignedTransferTransaction: async (requirements: PaymentRequirements) => {
      const feePayer = requirements.extra?.feePayer;
      if (typeof feePayer !== 'string') throw new Error('feePayer is required in paymentRequirements.extra');
      const amount = BigInt(requirements.amount);
      if (amount <= 0n) throw new Error('amount must be greater than zero');
      const tokenId = TokenId.fromString(requirements.asset);
      const client = Client.forTestnet();
      try {
        const tx = new TransferTransaction()
          .addTokenTransfer(tokenId, payer, -amount)
          .addTokenTransfer(tokenId, AccountId.fromString(requirements.payTo), amount)
          .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)))
          .setNodeAccountIds(TESTNET_NODE_IDS);
        tx.freezeWith(client);
        const signed = await tx.sign(key);
        return Buffer.from(signed.toBytes()).toString('base64');
      } finally {
        client.close();
      }
    },
  };
}

export function createExactPaywall(account: Account, mirrorNodeUrl: string) {
  const key = parseKey(account.key);
  // Build a fresh client per settle. The SDK submit helper closes the client it is given in a
  // finally block, so a memoized client is closed after the first settle and every later settle
  // then fails with "NodeAccountId not recognized" (the closed client has no usable network).
  const facilitator = new Facilitator({
    getAddresses: () => [account.accountId],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction(() => Client.forTestnet().setOperator(account.accountId, key), key),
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
    if (!result.success) {
      // Surface the facilitator's real reason, not just the generic errorReason ("transaction_failed").
      // The settle failure's errorMessage carries the actual Hedera cause (e.g. a submit/egress error),
      // which is otherwise invisible to the buyer and to operators without server logs.
      const reason = result.errorMessage ? `${result.errorReason}: ${result.errorMessage}` : result.errorReason;
      return paymentRequired(reason);
    }
    sold({ buyer: result.payer, amount: requirements.amount, transaction: result.transaction });
    return Response.json(data, { headers: { [PAYMENT_RESPONSE_HEADER]: encodePaymentResponseHeader(result) } });
  };
}

export function createExactBuyer(account: Account) {
  const buyer = new Buyer(createAllNodeSigner(account));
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
    if (!response.ok || !receipt) {
      // Surface the facilitator's reason so a rejection is diagnosable. On a re-challenge the paywall
      // sets a PAYMENT-REQUIRED header carrying { error } and a JSON body { error }; read either,
      // defensively. Success (ok + receipt) is untouched — this only enriches the failure message.
      let reason = '';
      try {
        const challenge = response.headers.get(PAYMENT_REQUIRED_HEADER);
        if (challenge) reason = decodePaymentRequiredHeader(challenge).error ?? '';
      } catch { /* header absent or undecodable */ }
      if (!reason) {
        try { reason = (JSON.parse(await response.text()) as { error?: string }).error ?? ''; }
        catch { /* body absent or not JSON */ }
      }
      throw new Error(`Data purchase returned HTTP ${response.status}${reason ? `: ${reason}` : ''}`);
    }
    const settled = decodePaymentResponseHeader(receipt);
    if (!settled.success) throw new Error('Data payment did not settle');
    return { response, amount: BigInt(accepted.amount), transaction: settled.transaction };
  };
}
