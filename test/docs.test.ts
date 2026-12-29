// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the README names the pinned Mermaid version', () => {
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(/pinned `mermaid@([^`]+)`/.exec(readFileSync('README.md', 'utf8'))![1]).toBe(dependencies.mermaid);
});
