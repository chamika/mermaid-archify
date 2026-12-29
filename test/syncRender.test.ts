// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { syncRenderer } from '../src/node/syncRender';

const dir = mkdtempSync(join(tmpdir(), 'ma-sync-'));
let files = 0;
/** A stand-in for the render worker; `reply` answers a request like the real one. */
function workerFile(onMessage: string, before = '') {
  const file = join(dir, `worker${files++}.mjs`);
  writeFileSync(
    file,
    `${before}
import { workerData } from 'node:worker_threads';
const { port } = workerData;
const reply = ({ id, signal }, body) => { port.postMessage({ id, ...body }); Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); };
port.on('message', (m) => { ${onMessage} });`,
  );
  return pathToFileURL(file);
}
const timed = (run: () => unknown) => {
  const from = performance.now();
  expect(run).toThrow();
  return performance.now() - from;
};

test('answers in order, and passes errors on with their line', () => {
  const render = syncRenderer(workerFile(`reply(m, m.source === 'bad' ? { error: { message: 'nope', line: 3 } } : { scene: { title: m.source } });`));
  expect(render('one').title).toBe('one');
  expect(() => render('bad')).toThrow(expect.objectContaining({ message: 'nope', line: 3 }));
  expect(render('two').title).toBe('two');
});

test.each([
  ['exits', workerFile('process.exit(1);'), /^The render worker stopped$/],
  ['crashes', workerFile(`throw new Error('boom');`), /stopped: boom/],
  ['cannot load', workerFile('', `import 'no-such-package-anywhere';`), /stopped: Cannot find package/],
])('a worker that %s is noticed long before the timeout', (_, url, message) => {
  const render = syncRenderer(url, 30_000);
  expect(() => render('x')).toThrow(message);
  expect(timed(() => render('x'))).toBeLessThan(10_000); // and again: each diagram gets a fresh worker
});

test('after a crash or a timeout the next diagram renders', () => {
  const url = workerFile(`if (m.source === 'crash') process.exit(1); if (m.source !== 'hang') reply(m, { scene: { title: m.source } });`);
  const render = syncRenderer(url, 1500);
  expect(() => render('crash')).toThrow(/stopped/);
  expect(render('ok').title).toBe('ok');
  expect(() => render('hang')).toThrow(/Timed out/);
  expect(render('ok again').title).toBe('ok again');
});
