// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isTheme } from '../src/viewer/theme';

test('the README names the pinned Mermaid version', () => {
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(/pinned `mermaid@([^`]+)`/.exec(readFileSync('README.md', 'utf8'))![1]).toBe(dependencies.mermaid);
});

test('the embedding guide lists every theme the element takes', () => {
  const row = /^\| `theme` \| (.*?)\. /m.exec(readFileSync('docs/embedding.md', 'utf8'))![1];
  const named = [...row.matchAll(/`(\w+)`/g)].map((m) => m[1]);
  expect(named).toEqual(['auto', 'light', 'dark', 'print']);
  expect(named.slice(1).every(isTheme)).toBe(true);
});
