import { iconKeys, plainText } from '../icons/fa';
import { classify, typed } from '../ir/classify';
import { type IRStyle, mergeStyles, parseStyle, safeLink } from '../ir/style';
import type { DiagramIR, Direction, EdgeStroke, IREdge, IRGroup, IRNode, NodeShape } from '../ir/types';
import { own } from '../own';
import { cleanLabel } from './text';

/**
 * Mermaid shape names (classic syntax and v11 `@{ shape: … }` names/aliases)
 * mapped onto the shape families we draw. Unlisted shapes render as rectangles.
 */
const SHAPE_MAP: Record<string, NodeShape> = {
  square: 'rect', rect: 'rect', proc: 'rect', process: 'rect',
  round: 'rounded', rounded: 'rounded', event: 'rounded', stadium: 'rounded', pill: 'rounded', terminal: 'rounded', ellipse: 'rounded',
  cylinder: 'cylinder', cyl: 'cylinder', db: 'cylinder', database: 'cylinder', das: 'cylinder', 'h-cyl': 'cylinder',
  'horizontal-cylinder': 'cylinder', 'lin-cyl': 'cylinder', disk: 'cylinder', 'lined-cylinder': 'cylinder',
  datastore: 'cylinder', 'bow-rect': 'cylinder', 'stored-data': 'cylinder',
  diamond: 'diamond', diam: 'diamond', decision: 'diamond', question: 'diamond',
  circle: 'circle', circ: 'circle', doublecircle: 'circle', 'dbl-circ': 'circle', 'double-circle': 'circle', 'cross-circ': 'circle',
  'crossed-circle': 'circle', summary: 'circle',
  hexagon: 'hexagon', hex: 'hexagon', prepare: 'hexagon',
  subroutine: 'subroutine', 'fr-rect': 'subroutine', subproc: 'subroutine', subprocess: 'subroutine', 'framed-rectangle': 'subroutine',
  processes: 'subroutine', procs: 'subroutine', 'st-rect': 'subroutine', 'stacked-rectangle': 'subroutine', 'div-rect': 'subroutine',
  'divided-rectangle': 'subroutine', 'div-proc': 'subroutine',
  'sm-circ': 'start', start: 'start', 'small-circle': 'start',
  'framed-circle': 'end', stop: 'end', 'fr-circ': 'end',
  'f-circ': 'junction', junction: 'junction', 'filled-circle': 'junction',
  fork: 'fork', join: 'fork',
  doc: 'document', document: 'document', docs: 'document', documents: 'document', 'st-doc': 'document', 'stacked-document': 'document',
  'lin-doc': 'document', 'lined-document': 'document', 'tag-doc': 'document', 'tagged-document': 'document',
  lean_right: 'parallelogram', lean_left: 'parallelogram', 'lean-r': 'parallelogram', 'lean-l': 'parallelogram',
  'lean-right': 'parallelogram', 'lean-left': 'parallelogram', 'in-out': 'parallelogram', 'out-in': 'parallelogram',
  trapezoid: 'trapezoid', inv_trapezoid: 'trapezoid', 'trap-b': 'trapezoid', 'trap-t': 'trapezoid', priority: 'trapezoid',
  'manual-input': 'trapezoid', 'sl-rect': 'trapezoid', 'sloped-rectangle': 'trapezoid', 'curv-trap': 'trapezoid', display: 'trapezoid',
  'inv-trapezoid': 'trapezoid', 'trapezoid-bottom': 'trapezoid', 'trapezoid-top': 'trapezoid', 'manual': 'trapezoid',
  comment: 'note', 'brace-r': 'note', braces: 'note', brace: 'note', 'brace-l': 'note',
  text: 'text',
};

/** Shapes whose meaning implies a data store. */
const STORAGE_SHAPES = new Set(['cylinder', 'cyl', 'db', 'database', 'das', 'h-cyl', 'horizontal-cylinder', 'lin-cyl', 'disk', 'lined-cylinder', 'datastore', 'bow-rect', 'stored-data']);

export function normalizeDirection(d: string | undefined): Direction {
  switch ((d ?? '').toUpperCase()) {
    case 'LR':
      return 'LR';
    case 'RL':
      return 'RL';
    case 'BT':
      return 'BT';
    default:
      return 'TB';
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function flowchartToIR(db: any): DiagramIR {
  const groups: IRGroup[] = [];
  const parentOf = new Map<string, string>();
  const groupIds = new Set<string>(db.getSubGraphs().map((s: { id: string }) => s.id));

  // Mermaid registers inner subgraphs first, so the first claim is the innermost.
  for (const sg of db.getSubGraphs()) {
    for (const member of sg.nodes as string[]) {
      if (member !== sg.id && !parentOf.has(member)) parentOf.set(member, sg.id);
    }
  }
  const classDefs: Map<string, { styles?: string[] }> = db.getClasses?.() ?? new Map();
  const classStyles = (classes: string[]): (IRStyle | undefined)[] => classes.map((c) => parseStyle(classDefs.get(c)?.styles));

  for (const sg of db.getSubGraphs()) {
    // `class G c` lands on the subgraph, `style G …` on a vertex record with the subgraph's id.
    const vertex = db.getVertices().get(sg.id);
    const classes: string[] = [...new Set<string>([...(sg.classes ?? []), ...(vertex?.classes ?? [])])].filter((c) => c !== 'clickable');
    const style = mergeStyles(...classStyles(classes), parseStyle(vertex?.styles));
    groups.push({
      id: sg.id,
      label: cleanLabel(sg.title, { icons: true }) || sg.id,
      parent: parentOf.get(sg.id),
      ...(classes.length && { classes }),
      ...(style && { style }),
      ...(sg.dir && { direction: normalizeDirection(sg.dir) }),
    });
  }

  const nodes: IRNode[] = [];
  for (const v of db.getVertices().values()) {
    if (groupIds.has(v.id)) continue;
    const label = cleanLabel(v.text, { icons: true }) || v.id;
    // Mermaid tags every `click` target with `clickable`; it carries no meaning.
    const classes: string[] = (v.classes ?? []).filter((c: string) => c !== 'clickable');
    const hint = v.type ?? 'square';
    nodes.push({
      id: v.id,
      label,
      shape: own(SHAPE_MAP, hint) ?? 'rect',
      // Icon names (fa-server, fa-database) are keyword evidence, like the label words.
      ...typed(classify({ label: [plainText(label), ...iconKeys(label).map((k) => k.split(':')[1])].join(' '), id: v.id, classes, shape: STORAGE_SHAPES.has(hint) ? 'cylinder' : hint })),
      parent: parentOf.get(v.id),
      classes,
      hint,
      ...optional({
        // Mermaid's precedence: classDefs in class order, then `style` statements.
        style: mergeStyles(...classStyles(classes), parseStyle(v.styles)),
        link: safeLink(v.link),
        tooltip: tooltipOf(db, v.id),
      }),
    });
  }

  const defaultEdgeStyle = parseStyle(db.getEdges().defaultStyle);

  const edges: IREdge[] = [];
  const seen = new Map<string, number>();
  for (const e of db.getEdges()) {
    const type: string = e.type ?? 'arrow_point';
    const marker = type.endsWith('_circle') ? 'circle' : type.endsWith('_cross') ? 'cross' : 'arrow';
    const base = e.id ?? `L_${e.start}_${e.end}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    edges.push({
      id: n ? `${base}_${n}` : base,
      from: e.start,
      to: e.end,
      label: cleanLabel(e.text, { icons: true }) || undefined,
      stroke: (e.stroke === 'dotted' || e.stroke === 'thick' ? e.stroke : 'solid') as EdgeStroke,
      arrowEnd: type !== 'arrow_open',
      arrowStart: type.startsWith('double_'),
      ...(marker !== 'arrow' && { marker }),
      ...(e.stroke === 'invisible' && { invisible: true }),
      ...optional({ style: edgeStyle(mergeStyles(defaultEdgeStyle, ...classStyles(e.classes ?? []), parseStyle(e.style))) }),
    });
  }

  return {
    kind: 'flowchart',
    title: db.getDiagramTitle?.() || undefined,
    direction: normalizeDirection(db.getDirection?.()),
    nodes,
    edges,
    groups,
  };
}

/** Edges keep only line styling: Mermaid appends `fill:none`, and label colours stay themed. */
function edgeStyle(s: IRStyle | undefined): IRStyle | undefined {
  if (!s) return undefined;
  const { stroke, strokeWidth, dash } = s;
  return optional({ stroke, strokeWidth, dash }) as IRStyle | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tooltipOf(db: any, id: string): string | undefined {
  const raw: unknown = db.getTooltip?.(id);
  if (typeof raw !== 'string') return undefined;
  const tip = plainText(cleanLabel(raw)).replace(/\s+/g, ' ').trim();
  return tip ? (tip.length > 300 ? `${tip.slice(0, 299)}…` : tip) : undefined;
}

/** Drop undefined fields so IR and Scene JSON stay lean; undefined when nothing is left. */
function optional<T extends object>(o: T): Partial<T> | undefined {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
  return Object.keys(out).length ? out : undefined;
}
