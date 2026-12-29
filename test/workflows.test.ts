// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

/** Jobs of a workflow file, by name: everything indented under `jobs:`. */
function jobs(file: string): Record<string, string> {
  const [, body] = readFileSync(`.github/workflows/${file}`, 'utf8').split(/^jobs:\n/m);
  return Object.fromEntries([...body.matchAll(/^ {2}([\w-]+):\n((?: {3,}.*\n|\n)*)/gm)].map((m) => [m[1], m[2]]));
}

test.each([
  ['ci.yml', 'deploy'],
  ['pages-cleanup.yml', 'pr-closed'],
])('%s: %s, which needs secrets, skips the pull requests that get none', (file, job) => {
  const text = jobs(file)[job];
  expect(text).toContain('secrets.CLOUDFLARE_API_TOKEN');
  const condition = /^ {4}if: (.*)$/m.exec(text)![1];
  expect(condition).toContain('github.event.pull_request.head.repo.full_name == github.repository');
  expect(condition).toContain("github.actor != 'dependabot[bot]'");
});

test('tests run on every pull request, with no secrets', () => {
  const { test: job } = jobs('ci.yml');
  expect(job).toContain('npm test');
  expect(job).not.toMatch(/^ {4}if:/m);
  expect(job).not.toContain('secrets.');
});
