import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExactPaywall, PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER } from '@netted/x402-iou';
import { volatility } from '@netted/shared';

test('a price or forecast challenge only accepts exact Hedera LUSD', async () => {
  const account = { accountId: '0.0.101', key: '1'.padStart(64, '0'), asset: '0.0.102' };
  const paywall = createExactPaywall(account, 'https://testnet.mirrornode.hedera.com');
  const url = 'https://data.example/v1/forecast/render';
  const deliver = async () => assert.fail('Unpaid request reached the data product');
  const sold = () => assert.fail('Unpaid request recorded a sale');
  const response = await paywall(new Request(url), 20_000n, deliver, sold);
  assert.equal(response.status, 402);
  const decoded = JSON.parse(Buffer.from(response.headers.get(PAYMENT_REQUIRED_HEADER), 'base64').toString());
  assert.equal(decoded.resource.url, url);
  assert.deepEqual(decoded.accepts, [{
    scheme: 'exact', network: 'hedera:testnet', asset: account.asset, amount: '20000',
    payTo: account.accountId, maxTimeoutSeconds: 60, extra: { feePayer: account.accountId },
  }]);
  const invalid = await paywall(new Request(url, { headers: { [PAYMENT_SIGNATURE_HEADER]: 'invalid' } }),
    20_000n, deliver, sold);
  assert.equal(invalid.status, 402);
});

test('volatility matches the standard deviation of log returns', () => {
  const samples = spots => spots.map((spot, t) => ({ spot, t, lcol: 0n, lusd: 0n }));
  assert.deepEqual(volatility(samples([10n, 10n, 10n])), { std: 0, ewma: 0 });
  assert.ok(Math.abs(volatility(samples([10n, 20n, 10n])).std - Math.log(2)) < 1e-12);
});
