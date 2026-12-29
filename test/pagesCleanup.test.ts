// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

/**
 * scripts/pages-cleanup.mjs deletes deployments, so it runs here for real but with `fetch`
 * replaced before it starts: a stand-in for Cloudflare's API that keeps its deployments in
 * memory and logs every request. Nothing reaches the network.
 */
const dir = mkdtempSync(join(tmpdir(), 'ma-pages-'));
const fake = join(dir, 'fetch.mjs');
writeFileSync(
  fake,
  `import { writeFileSync } from 'node:fs';
const { branches, stuck, failOn } = JSON.parse(process.env.FAKE);
let live = branches.map((branch, i) => ({ id: 'd' + i, url: 'https://d' + i, deployment_trigger: { metadata: { branch } } }));
const log = [];
process.on('exit', () => writeFileSync(process.env.FAKE_LOG, JSON.stringify(log)));
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const method = init.method ?? 'GET';
  log.push(method + ' ' + url.pathname.split('/').pop() + url.search);
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  if (url.hostname !== 'api.cloudflare.com' || init.headers.Authorization !== 'Bearer test-token') return answer(403, { success: false, errors: ['refused'] });
  if (method === failOn) return answer(500, { success: false, errors: ['down'] });
  if (method === 'DELETE') {
    const id = url.pathname.split('/').pop();
    if (!stuck) live = live.filter((d) => d.id !== id);
    return answer(200, { success: true });
  }
  const page = Number(url.searchParams.get('page'));
  return answer(200, { success: true, result: live.slice((page - 1) * 25, page * 25), result_info: { total_pages: Math.ceil(live.length / 25) } });
};
`,
);

function cleanup(args: string[], fakeApi: { branches: string[]; stuck?: boolean; failOn?: string }, env: Record<string, string> = {}) {
  const log = join(dir, 'log.json');
  const r = spawnSync(process.execPath, ['--import', fake, 'scripts/pages-cleanup.mjs', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_ACCOUNT_ID: 'acct', FAKE: JSON.stringify(fakeApi), FAKE_LOG: log, ...env },
  });
  const requests: string[] = JSON.parse(readFileSync(log, 'utf8'));
  return { code: r.status, out: r.stdout, err: r.stderr, deleted: requests.filter((x) => x.startsWith('DELETE')).map((x) => /DELETE d(\d+)/.exec(x)![1]).map(Number), requests };
}

test('--pr deletes every deployment of that PR and nothing else', () => {
  const r = cleanup(['--pr', '1'], { branches: ['pr-1', 'main', 'pr-11', 'pr-1', 'pr-1-x', 'xpr-1', 'PR-1'] });
  expect(r.deleted).toEqual([0, 3]);
  expect(r.code).toBe(0);
  expect(r.out).toContain('clean');
});

test('--sweep keeps open PRs, production and other branches', () => {
  const branches = ['pr-1', 'pr-2', 'main', 'pr-3', 'feature', 'pr-22', ''];
  expect(cleanup(['--sweep', '2,3'], { branches }).deleted).toEqual([0, 5]);
  expect(cleanup(['--sweep', ''], { branches }).deleted).toEqual([0, 1, 3, 5]);
});

test('every page is read before anything is deleted', () => {
  const branches = Array.from({ length: 60 }, (_, i) => (i % 2 ? 'pr-7' : 'main'));
  const r = cleanup(['--pr', '7'], { branches });
  expect(r.deleted).toHaveLength(30);
  expect(r.requests.findIndex((x) => x.startsWith('DELETE'))).toBe(3);
  expect(r.code).toBe(0);
});

test('failures are loud: a surviving deployment, an API error, missing settings, bad arguments', () => {
  const branches = ['pr-1'];
  const survived = cleanup(['--pr', '1'], { branches, stuck: true });
  expect([survived.code, survived.err]).toEqual([1, expect.stringContaining('still present: pr-1 d0')]);
  for (const failOn of ['GET', 'DELETE']) expect(cleanup(['--pr', '1'], { branches, failOn }).code).toBe(1);
  expect(cleanup(['--pr', '1'], { branches }, { CLOUDFLARE_API_TOKEN: '' }).err).toContain('are required');
  for (const args of [[], ['--pr'], ['--pr', 'main'], ['--pr', '1 2'], ['--all']]) {
    const r = cleanup(args, { branches });
    expect([r.code, r.requests]).toEqual([1, []]);
    expect(r.err).toContain('usage:');
  }
});
