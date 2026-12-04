import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { IOU_AUTH_TYPES, NETTED_EIP712_NAME, NETTED_EIP712_VERSION, RpcUnavailableError, type FleetEntry } from '@netted/shared';
import { encodePacked, isAddressEqual, keccak256, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { z } from 'zod';
import {
  HEDERA_EVM_NETWORK, NETTED_IOU_SCHEME, PAYMENT_REQUIRED_HEADER, PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER, X402_VERSION,
} from './constants.js';

const address = z.custom<Address>((value) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value));
const hex = (bytes: number) => z.custom<Hex>((value) => typeof value === 'string' && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value));
const amount = z.string().regex(/^[1-9]\d{0,77}$/);
const seconds = z.number().int().positive().safe();
const resource = z.object({ url: z.string().url(), description: z.string(), mimeType: z.literal('application/json') });
const terms = z.object({
  scheme: z.literal(NETTED_IOU_SCHEME),
  network: z.literal(HEDERA_EVM_NETWORK),
  amount,
  asset: address,
  payTo: address,
  maxTimeoutSeconds: seconds,
  extra: z.object({
    nettedContract: address, minDueSeconds: seconds, maxDueSeconds: seconds,
    sellerEns: z.string().min(1), requestId: z.string().uuid(),
  }),
});
const challengeSchema = z.object({ x402Version: z.literal(X402_VERSION), resource, accepts: z.array(terms).length(1) });
const payloadSchema = z.object({
  x402Version: z.literal(X402_VERSION), resource, accepted: terms,
  payload: z.object({
    buyerEns: z.string().min(1).max(255),
    signature: hex(65),
    auth: z.object({ debtor: address, creditor: address, amount, dueAt: seconds, refHash: hex(32), nonce: hex(32), expiry: seconds }),
  }),
});
const receiptSchema = z.object({
  success: z.literal(true), scheme: z.literal(NETTED_IOU_SCHEME), network: z.literal(HEDERA_EVM_NETWORK),
  payer: address, iouId: amount, transaction: hex(32), dueAt: seconds,
});
type Payment = z.infer<typeof payloadSchema>;
type PaymentReceipt = z.infer<typeof receiptSchema>;
type IOUAuth = {
  debtor: Address; creditor: Address; amount: bigint; dueAt: bigint; refHash: Hex; nonce: bigint; expiry: bigint;
};

const pack = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
function unpack(header: string | null): unknown {
  if (!header || header.length > 8192) throw new Error('invalid_payment_header');
  return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
}
const nowSec = () => Math.floor(Date.now() / 1000);
const refHash = (url: string, requestId: string) => keccak256(encodePacked(['string', 'string'], [url, requestId]));
const domain = (verifyingContract: Address) => ({
  name: NETTED_EIP712_NAME, version: NETTED_EIP712_VERSION, chainId: 296, verifyingContract,
});
// A delivery error whose outcome we could not determine (transient RPC/read failure propagated
// directly or across a nested seller's HTTP 503), as opposed to a confirmed inability to deliver.
function isUnknownOutcome(error: unknown): boolean {
  if (error instanceof RpcUnavailableError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /unavailable|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed|socket hang up/i.test(message);
}

function typedAuth(auth: Payment['payload']['auth']): IOUAuth {
  return { ...auth, amount: BigInt(auth.amount), nonce: BigInt(auth.nonce), dueAt: BigInt(auth.dueAt), expiry: BigInt(auth.expiry) };
}

interface QuoteOptions {
  seller: FleetEntry;
  contract: Address;
  asset: Address;
  maxPrice: bigint;
  request?: typeof fetch;
  signal?: AbortSignal;
}

interface BuyerOptions extends QuoteOptions {
  buyer: PrivateKeyAccount;
  buyerEns: string;
  quote?: CreditQuote;
  now?: () => number;
  nonce?: () => Hex;
}

export type CreditQuote = z.infer<typeof challengeSchema>;

export async function getCreditQuote(url: string, { seller, contract, asset, maxPrice, request = fetch, signal }: QuoteOptions) {
  const timeout = AbortSignal.timeout(15_000);
  const quote = await request(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (quote.status !== 402) throw new Error(`Expected HTTP 402, received ${quote.status}`);
  const challenge = challengeSchema.parse(unpack(quote.headers.get(PAYMENT_REQUIRED_HEADER)));
  checkQuote(url, challenge, { seller, contract, asset, maxPrice });
  return challenge;
}

function checkQuote(url: string, challenge: CreditQuote, { seller, contract, asset, maxPrice }: QuoteOptions) {
  const [accepted] = challenge.accepts;
  if (challenge.resource.url !== url || !isAddressEqual(accepted.payTo, seller.evm) || accepted.extra.sellerEns !== seller.name) {
    throw new Error('seller_ens_mismatch');
  }
  if (!isAddressEqual(accepted.extra.nettedContract, contract) || !isAddressEqual(accepted.asset, asset) ||
      BigInt(accepted.amount) > maxPrice || accepted.maxTimeoutSeconds > 60 || accepted.extra.maxDueSeconds > 300 ||
      accepted.extra.minDueSeconds > accepted.extra.maxDueSeconds) {
    throw new Error('unacceptable_payment_terms');
  }

}

export async function buyOnCredit(url: string, opts: BuyerOptions) {
  const { buyer, buyerEns, contract, request = fetch, signal } = opts;
  const challenge = opts.quote ?? await getCreditQuote(url, opts);
  checkQuote(url, challenge, opts);
  const [accepted] = challenge.accepts;
  const now = (opts.now ?? nowSec)();
  const auth = {
    debtor: buyer.address, creditor: accepted.payTo, amount: accepted.amount, dueAt: now + accepted.extra.maxDueSeconds,
    refHash: refHash(url, accepted.extra.requestId), nonce: opts.nonce?.() ?? `0x${randomBytes(32).toString('hex')}` as Hex,
    expiry: now + accepted.maxTimeoutSeconds,
  };
  const signature = await buyer.signTypedData({ domain: domain(contract), types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: typedAuth(auth) });
  const payment: Payment = { x402Version: X402_VERSION, resource: challenge.resource, accepted, payload: { auth, signature, buyerEns } };
  const response = await request(url, { redirect: 'error', signal, headers: { [PAYMENT_SIGNATURE_HEADER]: pack(payment) } });
  if (!response.ok) throw new Error(`Credit purchase failed (${response.status}): ${await response.text()}`);
  const receipt = receiptSchema.parse(unpack(response.headers.get(PAYMENT_RESPONSE_HEADER)));
  if (!isAddressEqual(receipt.payer, buyer.address) || receipt.dueAt !== auth.dueAt) throw new Error('invalid_payment_receipt');
  return { response, receipt };
}

interface SellerOptions {
  url: string;
  name: string;
  seller: Address;
  contract: Address;
  asset: Address;
  price: bigint;
  product: { service: string; result: string };
  resolveBuyer: (name: string) => Promise<{ address: Address | null; status: string | null }>;
  availableCredit: (buyer: Address) => Promise<bigint>;
  issue: (auth: IOUAuth, signature: Hex) => Promise<{ id: bigint; hash: Hex }>;
  now?: () => number;
  requestId?: () => string;
  prepare?: (order: { buyer: Address; requestId: string; signal: AbortSignal }) => Promise<{
    deliver: () => Promise<SellerOptions['product']>;
    release: () => void;
  }>;
  cancel?: (id: bigint) => Promise<unknown>;
}

export function createCreditSeller(opts: SellerOptions) {
  const item = { url: opts.url, description: opts.product.service, mimeType: 'application/json' } as const;
  const requests = new Map<string, {
    accepted: z.infer<typeof terms>;
    issuedAt: number;
    signature?: Hex;
    result?: Promise<Response>;
  }>();
  const reject = (error: string, status = 402) => Response.json({ error }, { status });
  if (opts.prepare && !opts.cancel) throw new Error('Dynamic credit sellers require a cancellation handler');

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' || request.url !== opts.url) return new Response(null, { status: 404 });
    const now = (opts.now ?? nowSec)();
    for (const [id, entry] of requests) if (now - entry.issuedAt > 600) requests.delete(id);
    const header = request.headers.get(PAYMENT_SIGNATURE_HEADER);
    if (!header) {
      const requestId = (opts.requestId ?? randomUUID)();
      const accepted = {
        scheme: NETTED_IOU_SCHEME, network: HEDERA_EVM_NETWORK, amount: opts.price.toString(), asset: opts.asset,
        payTo: opts.seller, maxTimeoutSeconds: 60,
        extra: { nettedContract: opts.contract, minDueSeconds: 180, maxDueSeconds: 300, sellerEns: opts.name, requestId },
      } as const;
      requests.set(requestId, { accepted, issuedAt: now });
      const challenge = { x402Version: X402_VERSION, error: 'payment_required', resource: item, accepts: [accepted] };
      return Response.json(challenge, { status: 402, headers: { [PAYMENT_REQUIRED_HEADER]: pack(challenge) } });
    }

    let payment: Payment;
    try {
      payment = payloadSchema.parse(unpack(header));
    } catch {
      return reject('invalid_payment_payload');
    }
    const { accepted, payload, resource: paidResource } = payment;
    const { signature, buyerEns } = payload;
    const order = requests.get(accepted.extra.requestId);
    if (!order || !isDeepStrictEqual(accepted, order.accepted) || !isDeepStrictEqual(paidResource, item)) return reject('unknown_payment_request');
    if (order.signature) {
      if (order.signature === signature && order.result) return (await order.result).clone();
      return reject('payment_already_submitted', 409);
    }

    const auth = typedAuth(payload.auth);
    if (auth.amount !== opts.price || !isAddressEqual(auth.creditor, opts.seller) ||
        auth.refHash !== refHash(opts.url, accepted.extra.requestId) ||
        payload.auth.expiry <= now || payload.auth.expiry > order.issuedAt + accepted.maxTimeoutSeconds + 5 ||
        payload.auth.dueAt < now + accepted.extra.minDueSeconds || payload.auth.dueAt > order.issuedAt + accepted.extra.maxDueSeconds + 5) {
      return reject('payment_terms_mismatch');
    }
    let signer: Address;
    try {
      signer = await recoverTypedDataAddress({ domain: domain(opts.contract), types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: auth, signature });
    } catch {
      return reject('invalid_signature');
    }
    if (!isAddressEqual(signer, auth.debtor)) return reject('invalid_signature');

    try {
      const buyer = await opts.resolveBuyer(buyerEns);
      if (!buyer.address || !isAddressEqual(buyer.address, auth.debtor)) return reject('ens_mismatch');
      if (buyer.status !== 'active' && buyer.status !== 'at_risk') return reject(`buyer_${buyer.status ?? 'status_unavailable'}`);
      if (await opts.availableCredit(auth.debtor) < auth.amount) return reject('insufficient_credit');
      if (order.signature) return reject('payment_already_submitted', 409);
      order.signature = signature;
      order.result = (async () => {
        let prepared: Awaited<ReturnType<NonNullable<SellerOptions['prepare']>>> | undefined;
        let id: bigint | undefined;
        try {
          try {
            prepared = await opts.prepare?.({ buyer: auth.debtor, requestId: accepted.extra.requestId, signal: request.signal });
          } catch {
            return reject('cannot_fulfill', 503);
          }
          const issued = await opts.issue(auth, signature);
          id = issued.id;
          const product = prepared ? await prepared.deliver() : opts.product;
          const receipt: PaymentReceipt = {
            success: true, scheme: NETTED_IOU_SCHEME, network: HEDERA_EVM_NETWORK, payer: auth.debtor,
            iouId: id.toString(), transaction: issued.hash, dueAt: payload.auth.dueAt,
          };
          return Response.json(product, { headers: { [PAYMENT_RESPONSE_HEADER]: pack(receipt) } });
        } catch (error) {
          if (id === undefined || !opts.cancel) return reject('payment_outcome_unavailable', 503);
          // An unknown outcome is not a confirmed failure: a read/RPC blip during delivery must not
          // cancel a possibly-delivered purchase. Leave the IOU open and let it clear or settle later;
          // cancel only when the seller confirmably could not deliver (05 section 6.3).
          if (isUnknownOutcome(error)) return reject('payment_outcome_unavailable', 503);
          try {
            await opts.cancel(id);
            return reject('delivery_failed_iou_cancelled', 503);
          } catch {
            return reject('delivery_failed_cancellation_unconfirmed', 503);
          }
        } finally {
          prepared?.release();
        }
      })();
      return (await order.result).clone();
    } catch {
      return reject(order.signature ? 'payment_outcome_unavailable' : 'payment_verification_unavailable', 503);
    }
  };
}
