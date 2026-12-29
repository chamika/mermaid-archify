import ELK from 'elkjs/lib/elk-api.js';
import workerUrl from 'elkjs/lib/elk-worker.min.js?url';
import type { ElkLike } from './elkGraph';

/** Longest a layout may run before it is abandoned (ELK takes ~40 s on a complete graph of 30 nodes). */
export const LAYOUT_TIMEOUT_MS = 20_000;

export class LayoutTimeoutError extends Error {
  constructor() {
    super(`Layout took longer than ${LAYOUT_TIMEOUT_MS / 1000} s. Try fewer edges, or polyline routing.`);
    this.name = 'LayoutTimeoutError';
  }
}

/** A layout in progress on some worker. */
interface Job {
  /** Start over on the current worker. */
  run: () => void;
  fail: (err: unknown) => void;
}

/** One worker and the layouts sent to it. */
interface Running {
  elk: InstanceType<typeof ELK>;
  jobs: Set<Job>;
}

/**
 * ELK in a Web Worker. A layout that is superseded (`signal`), runs past
 * LAYOUT_TIMEOUT_MS or crashes the worker ends that worker, since ELK cannot be
 * interrupted any other way; the next layout starts a fresh one. Other layouts waiting
 * on a worker ended that way (several diagrams on a page share one) start over there.
 */
export function workerElk(makeWorker: () => Worker): (signal?: AbortSignal) => ElkLike {
  let current: Running | undefined;
  /** End a worker; returns the layouts it still had. */
  const end = (w: Running): Job[] => {
    if (current === w) current = undefined;
    w.elk.terminateWorker();
    const left = [...w.jobs];
    w.jobs.clear();
    return left;
  };
  const start = (): Running => {
    const jobs = new Set<Job>();
    const elk = new ELK({
      workerFactory: () => {
        const worker = makeWorker();
        // Which layout crashed it is unknown, so all of them fail.
        worker.addEventListener('error', (e) => {
          const err = new Error(e.message || 'The layout worker stopped');
          for (const job of end(running)) job.fail(err);
        });
        return worker;
      },
    });
    const running: Running = { elk, jobs };
    return running;
  };

  return (signal) => ({
    layout(graph) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      return new Promise((resolve, reject) => {
        let on: Running;
        let timer: ReturnType<typeof setTimeout>;
        const leave = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          on.jobs.delete(job);
        };
        const job: Job = {
          run() {
            clearTimeout(timer);
            const w = (on = current ??= start());
            w.jobs.add(job);
            timer = setTimeout(() => stop(new LayoutTimeoutError()), LAYOUT_TIMEOUT_MS);
            // A worker that was ended never answers; ignore one that somehow does.
            w.elk.layout(graph).then(
              (laid) => {
                if (!w.jobs.has(job)) return;
                leave();
                resolve(laid);
              },
              (err) => {
                if (w.jobs.has(job)) stop(err);
              },
            );
          },
          fail(err) {
            leave();
            reject(err);
          },
        };
        /** This layout is over, and its worker with it; the others there start over. */
        const stop = (err: unknown) => {
          job.fail(err);
          for (const other of end(on)) other.run();
        };
        const onAbort = () => stop(signal!.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        job.run();
      });
    },
  });
}

/** Browser ELK for the app; layout runs in a Web Worker so typing never blocks. */
export const browserElk = workerElk(() => new Worker(workerUrl));
