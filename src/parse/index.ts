import type { DiagramIR } from '../ir/types';
import { hasIcons, iconKeys, removeIcon } from '../icons/fa';
import { resolveIcons } from '../icons/resolve';
import { settleTypes } from '../ir/classify';
import { untangle } from '../ir/untangle';
import { architectureToIR } from './architecture';
import { classToIR } from './class';
import { erToIR } from './er';
import { flowchartToIR } from './flowchart';
import { sequenceToIR } from './sequence';
import { stateToIR } from './state';
import { prepareSource } from './text';

export class MermaidParseError extends Error {
  constructor(
    message: string,
    /** 1-based line in the source, when Mermaid reports one. */
    readonly line?: number,
  ) {
    super(message);
    this.name = 'MermaidParseError';
  }
}

type MermaidModule = typeof import('mermaid')['default'];
let mermaidPromise: Promise<MermaidModule> | undefined;

function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import('mermaid').then(({ default: m }) => {
    m.initialize({ startOnLoad: false, securityLevel: 'strict' });
    return m;
  });
  return mermaidPromise;
}

const SUPPORTED = 'flowchart, graph, sequenceDiagram, stateDiagram-v2, erDiagram, classDiagram, architecture-beta';

/**
 * Mermaid keeps one db per diagram type and some parsers (architecture's
 * Langium) are async, so overlapping parses read each other's statements.
 * Parses therefore run one at a time.
 */
let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

export async function parseMermaid(text: string): Promise<DiagramIR> {
  if (!text.trim()) throw new MermaidParseError('The diagram is empty.');
  const mermaid = await loadMermaid();
  const prepared = prepareSource(text);
  const ir = await exclusive(async () => {
    const read = async (source: string) => {
      const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
      // Read the db before releasing it to the next parse.
      return toIR(diagram.type, diagram.db);
    };
    try {
      return await read(prepared);
    } catch (err) {
      if (err instanceof MermaidParseError) throw err;
      const e = toParseError(err);
      // Mermaid trims leading blank lines (including our blanked frontmatter).
      if (e.line !== undefined) throw new MermaidParseError(e.message, e.line + leadingBlankLines(prepared));
      const at = await culprit(read, prepared);
      if (at) throw new MermaidParseError(`Could not read line ${at.line}: ${at.text}`, at.line);
      throw new MermaidParseError(`Could not read this diagram: ${e.message}`);
    }
  });
  untangle(ir);
  if (ir.kind !== 'state') settleTypes(ir.nodes);
  await adapt(() => attachIcons(ir));
  ir.title ??= frontmatterTitle(text);
  return ir;
}

/**
 * Longest diagram searched for the line behind an error that names none, and how long
 * the search may take. It repeats on every edit while the error stays, on the page's
 * main thread, so past this the error simply names no line.
 */
const MAX_SEARCHED_LINES = 400;
const MAX_SEARCH_MS = 100;

/**
 * Some failures carry no position: an architecture group inside a missing parent, a
 * crash inside Mermaid or in reading its db. The line to blame is the one whose
 * removal lets the diagram through. Runs inside the caller's `exclusive` slot.
 */
async function culprit(read: (source: string) => Promise<unknown>, source: string): Promise<{ line: number; text: string } | undefined> {
  const lines = source.split('\n');
  if (lines.length > MAX_SEARCHED_LINES) return undefined;
  const deadline = performance.now() + MAX_SEARCH_MS;
  for (const [i, text] of lines.entries()) {
    if (performance.now() > deadline) return undefined;
    if (!text.trim()) continue;
    const without = lines.map((l, k) => (k === i ? '' : l)).join('\n');
    try {
      await read(without);
      return { line: i + 1, text: text.trim().slice(0, 80) };
    } catch {
      // This line was not it.
    }
  }
  return undefined;
}

/**
 * Attaching icons failed on an input this adapter does not expect. Still a problem
 * with the diagram, so callers get a MermaidParseError.
 */
async function adapt<T>(read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof MermaidParseError) throw err;
    throw new MermaidParseError(`Could not read this diagram: ${(err as Error)?.message ?? String(err)}`);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toIR(type: string, db: any): DiagramIR {
  switch (type) {
    case 'flowchart-v2':
    case 'flowchart':
    case 'flowchart-elk':
      return flowchartToIR(db);
    case 'sequence':
      return sequenceToIR(db);
    case 'stateDiagram':
    case 'state':
      return stateToIR(db);
    case 'architecture':
      return architectureToIR(db);
    case 'er':
      return erToIR(db);
    case 'class':
    case 'classDiagram':
      return classToIR(db);
    default:
      throw new MermaidParseError(`"${type}" diagrams are not supported yet. Supported: ${SUPPORTED}.`, 1);
  }
}

/** Resolve every icon the labels use; icons Font Awesome Free lacks are removed from the text. */
async function attachIcons(ir: DiagramIR): Promise<void> {
  const labelled: { label?: string }[] = [...ir.nodes, ...ir.edges, ...ir.groups];
  const keys = labelled.flatMap((x) => (x.label && hasIcons(x.label) ? iconKeys(x.label) : []));
  if (!keys.length) return;
  const icons = await resolveIcons(keys);
  for (const x of labelled) {
    if (!x.label || !hasIcons(x.label)) continue;
    for (const key of iconKeys(x.label)) if (!icons[key]) x.label = removeIcon(x.label, key);
  }
  if (Object.keys(icons).length) ir.icons = icons;
}

function frontmatterTitle(text: string): string | undefined {
  const fm = /^\s*---\s*\n([\s\S]*?)\n\s*---/.exec(text);
  const title = fm && /^title:\s*(.+)$/m.exec(fm[1]);
  return title ? title[1].trim().replace(/^(["'])(.*)\1$/, '$2') : undefined;
}

function toParseError(err: unknown): MermaidParseError {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = err as any;
  const message: string = e?.message ?? String(err);
  let line: number | undefined = e?.hash?.loc?.first_line ?? e?.hash?.line;
  if (line === undefined) {
    const m = /line (\d+)/i.exec(message);
    if (m) line = Number(m[1]);
  }
  if (/No diagram type detected/i.test(message)) {
    return new MermaidParseError(`Unrecognized diagram header. Supported: ${SUPPORTED}.`, 1);
  }
  return new MermaidParseError(summarize(message), line);
}

/** Turn a jison dump ("...^\nExpecting 'A', 'B', got 'EOF'") into one readable line. */
function summarize(message: string): string {
  const got = /Expecting (.+), got '([^']+)'/.exec(message);
  if (got) {
    const expected = [...got[1].matchAll(/'([^']+)'/g)].map((m) => m[1].toLowerCase().replace(/_/g, ' '));
    const found = got[2] === 'EOF' ? 'end of input' : got[2] === 'NEWLINE' ? 'end of line' : `"${got[2].toLowerCase()}"`;
    const hint = expected.length <= 4 ? ` (expected ${expected.join(', ')})` : '';
    return `Unexpected ${found}${hint}`;
  }
  return message.replace(/^Parse error on line \d+:\s*/i, '').trim();
}

function leadingBlankLines(text: string): number {
  const lead = /^(?:[ \t]*\r?\n)*/.exec(text)![0];
  return (lead.match(/\n/g) ?? []).length;
}
