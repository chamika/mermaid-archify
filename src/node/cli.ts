import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { Direction } from '../ir/types';
import { DIRECTIONS } from '../layout/settings';
import { isTheme } from '../viewer/theme';
import { MermaidParseError, type Theme, bakeStyles, embedFonts, render, svgToPng } from './index';
import { type Input, UsageError, expandInputs, formatFor, planOutputs } from './outputs';

declare const __VERSION__: string;

const HELP = `Usage: mermaid-archify <input|glob|->... [options]

Render Mermaid diagrams to Archify-style interactive HTML, SVG or PNG.

Options:
  -o, --out <file|->     Output file (single input). Its extension picks the format; - is stdout.
  -d, --out-dir <dir>    Write every output here, mirroring each input's path below its glob.
  -f, --format <fmt>     html (default), svg or png, when -o doesn't name one.
  -t, --theme <theme>    dark (default), light, or print (white; SVG/PNG without a backdrop).
      --direction <dir>  Override the diagram direction: LR, RL, TB (or TD) or BT.
      --scale <n>        PNG pixel ratio (default 2, like the app's export).
      --inline-styles    SVG with styles and palette as plain attributes, for tools
                         without CSS variable support (Illustrator, Figma, Office).
      --embed-fonts      SVG with JetBrains Mono inside it (about 85 KB), for browsers
                         that show it through <img>
  -q, --quiet            Don't list written files.
  -h, --help             Show this help.
  -v, --version          Show the version.

Without -o or --out-dir, each output is written next to its input.
Quote globs ("docs/**/*.mmd") so they expand the same way on every shell.

Exit codes: 0 ok, 1 a diagram failed to render (reported as file:line: message), 2 usage error.`;

export async function main(argv: string[]): Promise<number> {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        'out-dir': { type: 'string', short: 'd' },
        format: { type: 'string', short: 'f' },
        theme: { type: 'string', short: 't' },
        direction: { type: 'string' },
        scale: { type: 'string' },
        'inline-styles': { type: 'boolean' },
        'embed-fonts': { type: 'boolean' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    }));
  } catch (err) {
    return usage((err as Error).message);
  }
  if (values.help) return (process.stdout.write(HELP + '\n'), 0);
  if (values.version) return (process.stdout.write(__VERSION__ + '\n'), 0);

  let inputs: Input[];
  let targets: string[];
  let format;
  const theme = (values.theme ?? 'dark').toLowerCase() as Theme;
  // TD is Mermaid's spelling of TB.
  const direction = values.direction?.toUpperCase().replace(/^TD$/, 'TB') as Direction | undefined;
  const scale = Number(values.scale ?? 2);
  const opts = { out: values.out, outDir: values['out-dir'], format: values.format };
  try {
    if (!positionals.length) throw new UsageError('No input files');
    if (!isTheme(theme)) throw new UsageError(`Unknown theme "${values.theme}"; use dark, light or print`);
    if (direction && !DIRECTIONS.includes(direction)) throw new UsageError(`Unknown direction "${values.direction}"; use ${DIRECTIONS.join(', ')}`);
    if (!(scale > 0 && scale <= 16)) throw new UsageError(`Bad --scale "${values.scale}"; use a number from 0 to 16`);
    if (opts.out && opts.outDir) throw new UsageError('Use either -o or --out-dir, not both');
    format = formatFor(opts);
    if (values['inline-styles'] && values['embed-fonts']) throw new UsageError('--embed-fonts adds CSS, which --inline-styles removes; use one of them');
    if (values['embed-fonts'] && format !== 'svg') throw new UsageError('--embed-fonts applies to SVG output');
    inputs = await expandInputs(positionals);
    if (opts.out && inputs.length > 1) throw new UsageError(`-o takes a single input (got ${inputs.length}); use --out-dir`);
    targets = planOutputs(inputs, format, opts);
  } catch (err) {
    if (err instanceof UsageError) return usage(err.message);
    throw err;
  }

  let failed = 0;
  for (const [i, input] of inputs.entries()) {
    const name = input.path === '-' ? '<stdin>' : input.path;
    try {
      const source = input.path === '-' ? await readStdin() : await readFile(input.path, 'utf8');
      const result = await render(source, { theme, layout: direction ? { direction } : undefined });
      const output =
        format === 'png' ? await svgToPng(result.svg, scale) : format === 'svg' && values['inline-styles'] ? bakeStyles(result.svg) : format === 'svg' && values['embed-fonts'] ? embedFonts(result.svg) : result[format];
      const target = targets[i];
      if (target === '-') {
        process.stdout.write(output);
      } else {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, output);
        if (!values.quiet) process.stderr.write(`${name} → ${target}\n`);
      }
    } catch (err) {
      failed++;
      if (err instanceof MermaidParseError) {
        process.stderr.write(`${name}${err.line !== undefined ? `:${err.line}` : ''}: ${err.message}\n`);
      } else {
        process.stderr.write(`${name}: ${(err as Error)?.stack ?? err}\n`);
      }
    }
  }
  if (failed && inputs.length > 1) process.stderr.write(`${failed} of ${inputs.length} diagrams failed\n`);
  return failed ? 1 : 0;
}

function usage(message: string): number {
  process.stderr.write(`mermaid-archify: ${message}\nRun mermaid-archify --help for usage.\n`);
  return 2;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (err) => {
    process.stderr.write(`mermaid-archify: ${(err as Error)?.stack ?? err}\n`);
    process.exitCode = 1;
  },
);
