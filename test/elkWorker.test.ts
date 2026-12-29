import type { ElkNode } from 'elkjs/lib/elk-api.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LAYOUT_TIMEOUT_MS, LayoutTimeoutError, workerElk } from '../src/layout/elk';

/** A worker speaking elkjs's protocol, answering layouts one by one when told to. */
class FakeWorker extends EventTarget {
  onmessage?: (e: { data: unknown }) => void;
  waiting: { id: number; graph: ElkNode }[] = [];
  terminated = false;
  postMessage(m: { id: number; cmd: string; graph: ElkNode }) {
    if (m.cmd === 'layout') this.waiting.push(m);
    else this.onmessage?.({ data: { id: m.id } });
  }
  terminate() {
    this.terminated = true;
  }
  /** Finish the first layout waiting. */
  answer(error?: string) {
    const { id, graph } = this.waiting.shift()!;
    if (!this.terminated) this.onmessage?.({ data: error ? { id, error: new Error(error) } : { id, data: { ...graph, width: 1 } } });
  }
}

let workers: FakeWorker[];
const elk = () =>
  workerElk(() => {
    workers.push(new FakeWorker());
    return workers.at(-1) as unknown as Worker;
  });
const graph = (id: string): ElkNode => ({ id });
/** What a promise has come to, without waiting for it. */
const track = (p: Promise<ElkNode>) => {
  const state: { done?: string; error?: Error } = {};
  p.then((g) => (state.done = g.id), (e) => (state.error = e));
  return state;
};
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  workers = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

test('layouts share one worker and leave no timers behind', async () => {
  const get = elk();
  const [a, b] = [track(get().layout(graph('a'))), track(get().layout(graph('b')))];
  await settle();
  workers[0].answer();
  workers[0].answer();
  await settle();
  expect([a.done, b.done, workers.length]).toEqual(['a', 'b', 1]);
  expect(vi.getTimerCount()).toBe(0);
});

test('one that takes too long fails alone: the others start over on a new worker', async () => {
  const get = elk();
  const slow = track(get().layout(graph('slow')));
  await vi.advanceTimersByTimeAsync(1000);
  const next = track(get().layout(graph('next')));
  await vi.advanceTimersByTimeAsync(LAYOUT_TIMEOUT_MS - 1000);
  expect(slow.error).toBeInstanceOf(LayoutTimeoutError);
  expect(next).toEqual({});
  expect(workers.map((w) => w.terminated)).toEqual([true, false]);
  expect(workers[1].waiting.map((w) => w.graph.id)).toEqual(['next']);
  // Its time counts from the new start.
  await vi.advanceTimersByTimeAsync(LAYOUT_TIMEOUT_MS - 1);
  expect(next).toEqual({});
  workers[1].answer();
  await settle();
  expect(next.done).toBe('next');
  expect(workers).toHaveLength(2);
});

test('a superseded layout stops its worker, and no other', async () => {
  const get = elk();
  const abort = new AbortController();
  const old = track(get(abort.signal).layout(graph('old')));
  await settle();
  abort.abort(new Error('superseded'));
  await settle();
  expect(old.error?.message).toBe('superseded');
  const now = track(get().layout(graph('now')));
  await settle();
  abort.abort();
  workers[1].answer();
  await settle();
  expect([now.done, workers.map((w) => w.terminated)]).toEqual(['now', [true, false]]);
  await expect(get(abort.signal).layout(graph('late'))).rejects.toThrow('superseded');
});

test('a crash fails every layout there at once, and the next gets a fresh worker', async () => {
  const get = elk();
  const [a, b] = [track(get().layout(graph('a'))), track(get().layout(graph('b')))];
  await settle();
  workers[0].dispatchEvent(Object.assign(new Event('error'), { message: 'out of memory' }));
  await settle();
  expect([a.error?.message, b.error?.message]).toEqual(['out of memory', 'out of memory']);
  const c = track(get().layout(graph('c')));
  await settle();
  workers[1].answer();
  await settle();
  expect([c.done, workers.length]).toEqual(['c', 2]);
});

test('an error from ELK is passed on', async () => {
  const get = elk();
  const bad = track(get().layout(graph('bad')));
  await settle();
  workers[0].answer('unsupported graph');
  await settle();
  expect(bad.error?.message).toBe('unsupported graph');
});
