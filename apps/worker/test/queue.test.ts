import { afterEach, expect, it, vi } from 'vitest';
import { SerialQueue } from '../src/queue.js';
afterEach(() => vi.useRealTimers());
it('expires a waiting caller before a running job settles without releasing execution serialization', async () => {
  vi.useFakeTimers();
  const queue = new SerialQueue(2, 50);
  let release!: () => void;
  const started: string[] = [];
  const first = queue.run(async () => {
    started.push('first');
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    started.push('finished');
  });
  await Promise.resolve();
  const skipped = vi.fn(async () => started.push('incorrect'));
  const second = queue.run(skipped).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(51);
  expect(await second).toMatchObject({ status: 503, code: 'authority_busy' });
  expect(started).toEqual(['first']);
  expect(skipped).not.toHaveBeenCalled();
  await expect(queue.run(async () => undefined)).rejects.toMatchObject({
    code: 'authority_busy',
  });
  release();
  await first;
  await queue.run(async () => {
    started.push('next');
  });
  expect(started).toEqual(['first', 'finished', 'next']);
});
it('recovers after a rejected job and preserves FIFO order across awaits', async () => {
  const queue = new SerialQueue();
  const order: number[] = [];
  const first = queue
    .run(async () => {
      order.push(1);
      await Promise.resolve();
      order.push(2);
      throw new Error('failure');
    })
    .catch(() => undefined);
  const second = queue.run(async () => {
    order.push(3);
  });
  await Promise.all([first, second]);
  expect(order).toEqual([1, 2, 3]);
});
