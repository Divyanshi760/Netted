import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, type Schedule } from '@netted/shared';

test('held market revenue has a forecast only when the schedule contains a resumption', () => {
  const schedule: Schedule = {
    startedAt: 1000, seed: 11, revenueResumes: { render: 1480 },
    marketPayments: [0, 20, 40].map(at => ({
      role: 'render', amount: '8000000', payableAt: 1030 + at, held: true,
    })),
  };
  const clear = forecast(schedule, 'render', 'netted.eth', 1100, { noise: 0, miss: 0 });
  assert.deepEqual(clear.events, [{ atSec: 1480, expected: '24000000', low: '24000000', high: '24000000' }]);
  const noisy = forecast(schedule, 'render', 'netted.eth', 1100, { noise: 0.15, miss: 0 });
  assert.ok(Math.abs(noisy.events[0].atSec - 1480) <= 15);
  assert.ok(Math.abs(Number(noisy.events[0].expected) - 24_000_000) <= 3_600_000);
  assert.deepEqual(forecast({ ...schedule, revenueResumes: {} }, 'render', 'netted.eth', 1100).events, []);
});
