// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { MermaidParseError, render, svgToPng } from '../src/node';
import { UsageError, expandInputs, formatFor, globBase, outputPath, planOutputs } from '../src/node/outputs';
import { embedFonts } from '../src/export/fonts';
import { BEYOND_BUNDLED, FONT_FACES, bakeStyles, woffToSfnt } from '../src/node/png';

/** The headless library, in plain Node: no DOM until `render` installs one. */
describe('render()', () => {
  const flow = 'flowchart LR\n  web[Web app] --> api[API]\n  api --> db[(Postgres)]\n';

  test('returns the scene, a standalone SVG and interactive HTML', async () => {
    const { scene, svg, html } = await render(flow);
    expect(scene.kind).toBe('flowchart');
    expect(scene.nodes.map((n) => n.id).sort()).toEqual(['api', 'db', 'web']);
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg')).toBe(true);
    expect(svg).toContain('--bg:#020617');
    expect(svg).toContain('<style>');
    expect(svg).not.toMatch(/tabindex|NaN/i);
    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).toContain(JSON.stringify(scene).slice(0, 200));
    expect(html).toContain('<script type="text/plain" id="ma-source">flowchart LR');
  });

  test.each([
    ['a <b>bold</b> word', 'a bold word'],
    ['n <= 3, m >= 4', 'n <= 3, m >= 4'],
    ['x < 5 and y > 3', 'x < 5 and y > 3'],
    ['plain & <i>x</i>', 'plain & x'],
  ])('labels keep the text a browser shows: %s', async (label, shown) => {
    const { scene } = await render(`flowchart LR\n  A["${label}"] -->|"${label}"| B`);
    expect(scene.nodes[0].label).toBe(shown);
    expect(scene.edges[0].label).toBe(shown);
  });

  test('labels still lose scripts and event handlers', async () => {
    const { scene, svg } = await render('flowchart LR\n  A["ok <script>alert(1)</script><img src=x onerror=alert(2)> end"]');
    expect(scene.nodes[0].label).toBe('ok  end');
    expect(svg).not.toMatch(/alert|onerror/);
  });

  test('characters XML cannot hold are dropped, so the SVG stays valid', async () => {
    const { scene, svg } = await render('---\ntitle: T\u0001\n---\nflowchart LR\n  A["a\u0008b\uD800 \u{1F600} #65535;#8;"] --> B\u000B');
    expect(scene.title).toBe('T');
    expect(scene.nodes.map((n) => n.label)).toEqual(['ab \u{1F600}', 'B']);
    expect(svg).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
    await expect(svgToPng(svg)).resolves.toBeInstanceOf(Buffer);
  });

  test('leaves no DOM behind for the rest of the process, even after overlapping renders', async () => {
    const browserish = () => typeof window !== 'undefined' || typeof document !== 'undefined';
    await render(flow);
    expect(browserish()).toBe(false);
    const [a, b] = await Promise.all([render(flow), render('sequenceDiagram\n  A->>B: hi')]);
    expect(a.scene.nodes).toHaveLength(3);
    expect(b.scene.kind).toBe('sequence');
    expect(browserish()).toBe(false);
  });

  test('bakeStyles gives an SVG without CSS variables, for tools that lack them', async () => {
    const { svg } = await render(flow);
    expect(svg).toContain('var(--');
    const flat = bakeStyles(svg);
    expect(flat).not.toContain('var(--');
    expect(flat).not.toContain('context-stroke');
  });

  test('exported HTML keeps text that could end its scripts', async () => {
    const src = 'sequenceDiagram\n  A->>B: open <!-- here </script> done\n';
    const { html, scene } = await render(src);
    const json = (id: string) => JSON.parse(new RegExp(`<script type="application/json" id="${id}">(.*?)</script>`, 's').exec(html)![1]);
    expect(json('ma-scene')).toEqual(scene);
    expect(json('ma-source')).toBe(src);
  });

  test('exported HTML keeps line and paragraph separators', async () => {
    const src = 'sequenceDiagram\n  A->>B: one\u2028two\u2029three\n';
    const { html, scene } = await render(src);
    expect(scene.edges[0].label).toContain('\u2028');
    expect(JSON.parse(/<script type="application\/json" id="ma-scene">(.*?)<\/script>/s.exec(html)![1])).toEqual(scene);
    expect(/<script type="text\/plain" id="ma-source">(.*?)<\/script>/s.exec(html)![1]).toBe(src);
  });

  test('embedFonts puts the faces inside the SVG, at about 85 KB', async () => {
    const { svg } = await render(flow);
    const out = embedFonts(svg);
    expect(out.match(/@font-face/g)).toHaveLength(3);
    expect(out).toContain('data:font/woff2;base64,');
    expect(out.length - svg.length).toBeGreaterThan(80_000);
    expect(out.length - svg.length).toBeLessThan(100_000);
    expect(out.replace(/@font-face\{[^}]*\}/g, '')).toBe(svg);
  });

  test('light theme', async () => {
    const { svg, html } = await render(flow, { theme: 'light' });
    expect(svg).toContain('--bg:#f8fafc');
    expect(svg).not.toContain('#020617');
    expect(html).toContain('data-theme="light"');
  });

  test('print theme: white palette, and an SVG with no backdrop', async () => {
    const backdrop = (svg: string) => /<rect[^>]*fill="var\(--export-bg\)"/.test(svg);
    const { svg, html } = await render(flow, { theme: 'print' });
    expect(svg).toContain('--bg:#ffffff');
    expect(svg).toContain('--export-bg:none');
    expect(backdrop(svg)).toBe(false);
    expect(html).toContain('data-theme="print"');
    for (const theme of ['dark', 'light'] as const) expect(backdrop((await render(flow, { theme })).svg)).toBe(true);
  });

  test('print PNG is transparent around the diagram', async () => {
    const { svg } = await render(flow, { theme: 'print' });
    const { Resvg } = await import('@resvg/resvg-js');
    const pixels = new Resvg(bakeStyles(svg)).render().pixels;
    expect(pixels[3]).toBe(0); // top-left corner's alpha
  });

  test('front-matter layout settings apply, and options override them', async () => {
    const withFm = await render(`---\nconfig:\n  archify:\n    direction: TB\n---\n${flow}`);
    const withOpt = await render(flow, { layout: { direction: 'TB' } });
    expect(withFm.scene.nodes).toEqual(withOpt.scene.nodes);
    expect(withOpt.scene.height).toBeGreaterThan(withOpt.scene.width);
    const overridden = await render(`---\nconfig:\n  archify:\n    direction: TB\n---\n${flow}`, { layout: { direction: 'LR' } });
    expect(overridden.scene.width).toBeGreaterThan(overridden.scene.height);
  });

  test('sequence diagrams', async () => {
    const { scene, svg } = await render('sequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello\n');
    expect(scene.kind).toBe('sequence');
    expect(svg).toContain('Alice');
  });

  test('parse errors carry a line number', async () => {
    const err = await render('flowchart LR\n  A --> B\n  B -->\n').catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBe(3);
  });
});

/** PNG without a browser: resvg, which reads presentation attributes rather than CSS. */
describe('svgToPng()', () => {
  const classes = 'classDiagram\n  Animal <|-- Duck : is\n  Animal *-- Leg\n  class Animal {\n    +eat()$\n  }\n';

  test('bakes the stylesheet and palette into attributes resvg understands', async () => {
    const { svg } = await render(classes, { theme: 'light' });
    expect(svg).toMatch(/var\(|context-stroke|auto-start-reverse/);
    const baked = bakeStyles(svg);
    expect(baked).not.toMatch(/var\(|context-stroke|context-fill|auto-start-reverse|<style|\sclass=|\sstyle=/);
    expect(baked).toContain('fill="#f8fafc"'); // the light background
    expect(baked).toMatch(/text-decoration="underline"/); // static member
    // Every marker reference points at a marker that exists.
    for (const [, id] of baked.matchAll(/marker-(?:start|end)="url\(#([^)]+)\)"/g)) expect(baked).toContain(`<marker id="${id}"`);
  });

  test('region tints are baked as plain colours', async () => {
    const src = readFileSync(`${process.cwd()}/e2e/fixtures/process-regions.mmd`, 'utf8');
    const baked = bakeStyles((await render(src)).svg);
    // Dark theme tone strokes: loop (sky), decision (amber), failure path (rose).
    for (const hex of ['#38bdf8', '#fbbf24', '#fb7185']) expect(baked).toContain(`stroke="${hex}"`);
  });

  test('group titles: uppercase text, letter-spacing in the title font size', async () => {
    const baked = bakeStyles((await render('flowchart LR\n  subgraph Edge\n    a --> b\n  end\n')).svg);
    expect(baked).toContain('>EDGE<');
    expect(baked).toMatch(/letter-spacing="0\.88px"/); // 0.08em of 11px, not of the 16px root
  });

  test('system fonts are loaded for every character the bundled faces cannot draw', () => {
    const covered = Array.from({ length: 0x3000 }, (_, c) => String.fromCodePoint(c)).filter((c) => !/\s/.test(c) && !BEYOND_BUNDLED.test(c));
    expect(covered.length).toBeGreaterThan(200);
    for (const face of FONT_FACES) {
      const glyphs = codePoints(woffToSfnt(readFileSync(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${face}.woff`)));
      expect(covered.filter((c) => !glyphs.has(c.codePointAt(0)!)), face).toEqual([]);
    }
    for (const c of 'łčşőğĐ→Ж漢🙂') expect(BEYOND_BUNDLED.test(c), c).toBe(true);
    expect(BEYOND_BUNDLED.test('Café “naïve” – 5 €…')).toBe(false);
  });

  test('fonts left in the temp directory by somebody else are not used', async () => {
    const { svg } = await render('flowchart LR\n  A[Hello] --> B');
    const expected = await svgToPng(svg);
    const tmp = mkdtempSync(join(tmpdir(), 'ma-fonts-'));
    mkdirSync(join(tmp, 'mermaid-archify-fonts'));
    for (const face of FONT_FACES) writeFileSync(join(tmp, 'mermaid-archify-fonts', `jetbrains-mono-latin-${face}.ttf`), 'half a font');
    vi.stubEnv('TMPDIR', tmp);
    vi.resetModules();
    try {
      const fresh = await import('../src/node/png');
      expect((await fresh.svgToPng(svg)).equals(expected)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('renders a PNG at the requested scale', async () => {
    const { svg } = await render('flowchart LR\n  a --> b\n');
    const [w, h] = [/width="([\d.]+)"/.exec(svg)![1], /height="([\d.]+)"/.exec(svg)![1]].map(Number);
    for (const scale of [1, 2]) {
      const png = await svgToPng(svg, scale);
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Math.ceil(w * scale), Math.ceil(h * scale)]);
    }
  });
});

describe('CLI outputs', () => {
  test('format comes from -o, else --format, else html; the two must agree', () => {
    expect(formatFor({})).toBe('html');
    expect(formatFor({ format: 'SVG' })).toBe('svg');
    expect(formatFor({ out: 'a.svg', format: 'svg' })).toBe('svg');
    expect(() => formatFor({ out: 'a.svg', format: 'html' })).toThrow(/is svg, but --format says html/);
    expect(formatFor({ out: 'diagram.txt', format: 'svg' })).toBe('svg');
    expect(formatFor({ out: '-', format: 'svg' })).toBe('svg');
    expect(formatFor({ out: 'a.png' })).toBe('png');
    expect(formatFor({ format: 'PNG' })).toBe('png');
    expect(() => formatFor({ format: 'pdf' })).toThrow(UsageError);
    expect(() => formatFor({ out: 'a.pdf' })).toThrow(/use .html, .svg or .png/);
  });

  test('glob base is the literal leading directories', () => {
    expect(globBase('docs/**/*.mmd')).toBe('docs');
    expect(globBase('docs/a/*.mmd')).toBe('docs/a');
    expect(globBase('*.mmd')).toBe('.');
    expect(globBase('/*.mmd')).toBe('/');
    expect(globBase('/srv/*.mmd')).toBe('/srv');
    expect(globBase('C:\\*.mmd')).toBe('C:/');
    expect(globBase('C:\\docs\\*.mmd')).toBe('C:/docs');
  });

  test('output paths', () => {
    const file = { path: 'docs/arch/api.mmd', base: 'docs' };
    expect(outputPath(file, 'html', {})).toBe('docs/arch/api.html');
    expect(outputPath(file, 'svg', { outDir: 'build' })).toBe('build/arch/api.svg');
    expect(outputPath(file, 'svg', { out: 'x.svg' })).toBe('x.svg');
    // A glob at the filesystem root stays inside --out-dir too.
    expect(outputPath({ path: '/x.mmd', base: globBase('/*.mmd') }, 'svg', { outDir: 'build' })).toBe('build/x.svg');
    expect(outputPath({ path: '-', base: '.' }, 'html', {})).toBe('-');
    expect(outputPath({ path: '-', base: '.' }, 'svg', { outDir: 'build' })).toBe('build/diagram.svg');
  });

  test('expands globs relative to their base; files and globs dedupe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ma-cli-'));
    mkdirSync(join(dir, 'docs/a'), { recursive: true });
    for (const f of ['docs/top.mmd', 'docs/a/x.mmd', 'docs/a/notes.txt']) writeFileSync(join(dir, f), 'graph LR\nA-->B\n');
    const inputs = await expandInputs(['docs/**/*.mmd', 'docs/top.mmd'], dir);
    expect(inputs).toEqual([
      { path: 'docs/a/x.mmd', base: 'docs' },
      { path: 'docs/top.mmd', base: 'docs' },
    ]);
    expect(outputPath(inputs[0], 'html', { outDir: 'out' })).toBe('out/a/x.html');
    await expect(expandInputs(['docs/*.nope'], dir)).rejects.toThrow(/No files match/);
    await expect(expandInputs(['missing.mmd'], dir)).rejects.toThrow(/No such file/);
    await expect(expandInputs(['docs'], dir)).rejects.toThrow(/docs is a directory; pass a quoted glob such as "docs\/\*\*\/\*\.mmd"/);
  });

  test('outputs are planned up front: no two inputs on one file, no input replaced by its output', () => {
    const cwd = '/work';
    const a = { path: 'a/x.mmd', base: 'a' };
    const b = { path: 'b/x.mmd', base: 'b' };
    expect(planOutputs([a, b], 'html', {}, cwd)).toEqual(['a/x.html', 'b/x.html']);
    expect(() => planOutputs([a, b], 'html', { outDir: 'out' }, cwd)).toThrow(/a\/x.mmd and b\/x.mmd would both be written to out\/x.html/);
    expect(() => planOutputs([{ path: 'x.mmd', base: '.' }, { path: 'x.mermaid', base: '.' }], 'html', {}, cwd)).toThrow(/both be written to x.html/);
    expect(() => planOutputs([{ path: 'ok.svg', base: '.' }], 'svg', {}, cwd)).toThrow(/would replace its own input/);
    expect(planOutputs([{ path: '-', base: '.' }], 'svg', {}, cwd)).toEqual(['-']);
  });
});

/** Code points a TrueType font maps to a glyph (its `cmap`, format 4: the Basic Multilingual Plane). */
function codePoints(font: Buffer): Set<number> {
  const out = new Set<number>();
  const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + i * 16);
  const cmap = font.readUInt32BE(tables.find((at) => font.toString('latin1', at, at + 4) === 'cmap')! + 8);
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (font.readUInt16BE(at) !== 4) continue;
    const segments = font.readUInt16BE(at + 6) / 2;
    for (let s = 0; s < segments; s++) {
      const end = font.readUInt16BE(at + 14 + s * 2);
      for (let c = font.readUInt16BE(at + 16 + segments * 2 + s * 2); c <= end; c++) out.add(c);
    }
  }
  return out;
}
