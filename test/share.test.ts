import { compressToEncodedURIComponent } from 'lz-string';
import { expect, test } from 'vitest';
import { readHash, shareUrl } from '../src/app/share';

const link = (source: string, focus?: string) =>
  `#${new URLSearchParams({ src: compressToEncodedURIComponent(source), ...(focus && { focus }) })}`;

test('reads the source and focus of a share link', () => {
  expect(readHash(link('flowchart LR\n  a --> b', 'a'))).toEqual({ src: 'flowchart LR\n  a --> b', focus: 'a' });
});

test('missing, truncated, blank and oversized links read as no source', () => {
  expect(readHash('')).toEqual({ src: undefined, focus: undefined });
  expect(readHash('#src=').src).toBeUndefined();
  expect(readHash('#src=abc').src).toBeUndefined(); // decompresses to ""
  expect(readHash(link('   \n')).src).toBeUndefined();
  // A few KB of hash that would expand to a million characters.
  const bomb = link('a'.repeat(1_000_000));
  expect(bomb.length).toBeLessThan(10_000);
  expect(readHash(bomb).src).toBeUndefined();
  expect(readHash(`#src=${'A'.repeat(40_000)}`).src).toBeUndefined();
});

test('every link that is made can be opened again; larger diagrams get none', () => {
  // Text that does not compress: about 1.3 packed characters for each of the source's.
  let seed = 1;
  const noise = (n: number) => Array.from({ length: n }, () => String.fromCharCode(33 + ((seed = (seed * 48271) % 2147483647) % 90))).join('');
  let made = 0;
  for (const n of [10, 10_000, 20_000, 25_000, 30_000, 60_000]) {
    const source = noise(n);
    const url = shareUrl(source, 'a');
    if (!url) continue;
    made++;
    expect(readHash(new URL(url).hash)).toEqual({ src: source, focus: 'a' });
  }
  expect(made).toBeGreaterThan(1);
  expect(shareUrl(noise(60_000))).toBeUndefined();
  expect(shareUrl('a'.repeat(500_001))).toBeUndefined();
});
