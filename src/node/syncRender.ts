import { MessageChannel, type MessagePort, Worker, receiveMessageOnPort } from 'node:worker_threads';
import type { LayoutSettings } from '../layout/settings';
import type { Scene } from '../scene/types';

/**
 * Runs the render worker inside a worker of its own. While the caller is blocked, its
 * event loop stands still and never hears that a worker ended; this one's loop is free,
 * so it can say so on the shared flag, whatever the cause (a file that does not load, a
 * crash, no memory left).
 */
const SUPERVISOR = `
const { Worker, workerData: { url, port, report, ended } } = require('node:worker_threads');
let reason;
const worker = new Worker(new URL(url), { workerData: { port }, transferList: [port] });
worker.on('error', (err) => { reason = String((err && err.message) || err); });
worker.on('exit', () => {
  if (reason) report.postMessage(reason);
  Atomics.store(ended, 0, 1);
});
`;

interface Running {
  supervisor: Worker;
  port: MessagePort;
  report: MessagePort;
  /** 1 once the render worker has ended. */
  ended: Int32Array;
}

function start(url: URL): Running {
  const requests = new MessageChannel();
  const reports = new MessageChannel();
  const ended = new Int32Array(new SharedArrayBuffer(4));
  const supervisor = new Worker(SUPERVISOR, {
    eval: true,
    workerData: { url: url.href, port: requests.port2, report: reports.port2, ended },
    transferList: [requests.port2, reports.port2],
  });
  supervisor.unref();
  requests.port1.unref();
  reports.port1.unref();
  return { supervisor, port: requests.port1, report: reports.port1, ended };
}

/** How often a blocked caller checks that the worker is still there. */
const CHECK_MS = 250;

/**
 * Mermaid's parser and ELK are async, markdown-it is not: render in a worker and block
 * on a shared flag until it answers. The worker is unref'd, so it never keeps the
 * process alive. One that takes too long is terminated (its late reply must not answer
 * the next diagram), and one that ends is noticed at the next check; either way the next
 * diagram starts a new one.
 */
export function syncRenderer(url: URL, timeoutMs = 60_000): (source: string, layout?: LayoutSettings) => Scene {
  let running: Running | undefined;
  let lastId = 0;

  return (source, layout) => {
    const w = (running ??= start(url));
    const id = ++lastId;
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const stop = (message: string) => {
      void w.supervisor.terminate();
      running = undefined;
      return new Error(message);
    };
    w.port.postMessage({ id, source, layout, signal });
    const deadline = performance.now() + timeoutMs;
    while (Atomics.load(signal, 0) === 0) {
      if (Atomics.load(w.ended, 0) === 1) {
        const reason = receiveMessageOnPort(w.report)?.message as string | undefined;
        throw stop(`The render worker stopped${reason ? `: ${reason}` : ''}`);
      }
      if (performance.now() >= deadline) throw stop('Timed out rendering diagram');
      Atomics.wait(signal, 0, 0, CHECK_MS);
    }
    type Reply = { id: number; scene?: Scene; error?: { message: string; line?: number } };
    let reply: Reply | undefined;
    do reply = receiveMessageOnPort(w.port)?.message as Reply | undefined;
    while (reply && reply.id !== id);
    if (!reply) throw new Error('No reply from the render worker');
    if (reply.error) throw Object.assign(new Error(reply.error.message), { line: reply.error.line });
    return reply.scene!;
  };
}
