import { expect, test, vi } from 'vitest';
import { lazy } from '../src/lazy';

test('loads once, shared by callers that overlap', async () => {
  const load = vi.fn(async () => ({}));
  const get = lazy(load);
  const [a, b] = await Promise.all([get(), get()]);
  expect(a).toBe(b);
  expect(await get()).toBe(a);
  expect(load).toHaveBeenCalledTimes(1);
});

test('a failure reaches everyone waiting, and the next call loads again', async () => {
  const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('here');
  const get = lazy(load);
  const both = await Promise.allSettled([get(), get()]);
  expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  expect(await get()).toBe('here');
  expect(load).toHaveBeenCalledTimes(2);
});
