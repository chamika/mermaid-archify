import { readFileSync } from 'node:fs';
import mermaid from 'mermaid';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { describeIcons, iconKeys, plainText } from '../src/icons/fa';
import { MermaidParseError, parseMermaid } from '../src/parse';

const sample = (name: string) => readFileSync(`${process.cwd()}/src/samples/${name}.mmd`, "utf8");

describe('flowchart', () => {
  test('nodes, nested subgraphs, shapes, edge styles', async () => {
    const ir = await parseMermaid(sample('architecture-flowchart'));
    expect(ir.kind).toBe('flowchart');
    expect(ir.title).toBe('Checkout Platform');
    expect(ir.direction).toBe('LR');
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.db).toMatchObject({ label: 'Postgres', shape: 'cylinder', type: 'database', parent: 'data' });
    expect(byId.user).toMatchObject({ type: 'frontend', parent: undefined });
    expect(byId.auth.type).toBe('security');
    expect(byId.queue).toMatchObject({ shape: 'hexagon', type: 'messagebus' });
    expect(byId.cdn).toMatchObject({ type: 'cloud', parent: 'edge' });
    expect(byId.stripe.type).toBe('external');
    expect(ir.groups.find((g) => g.id === 'data')).toMatchObject({ parent: 'platform', label: 'Data' });
    const pub = ir.edges.find((e) => e.from === 'api' && e.to === 'queue')!;
    expect(pub).toMatchObject({ stroke: 'dotted', label: 'publish', arrowEnd: true, arrowStart: false });
    expect(ir.edges.filter((e) => e.from === 'cdn')).toHaveLength(1);
    expect(new Set(ir.edges.map((e) => e.id)).size).toBe(ir.edges.length);
  });

  test('graph TD, open and double arrows, br labels', async () => {
    const ir = await parseMermaid('graph TD\n  A["one<br/>two"] --- B\n  B <--> C');
    expect(ir.direction).toBe('TB');
    expect(ir.nodes[0].label).toBe('one\ntwo');
    expect(ir.edges[0]).toMatchObject({ arrowEnd: false, arrowStart: false });
    expect(ir.edges[1]).toMatchObject({ arrowEnd: true, arrowStart: true });
  });
});

describe('flowchart styles and clicks', () => {
  const src = [
    'flowchart LR',
    '  classDef hot fill:#f96,stroke:#333,stroke-width:4px',
    '  classDef database stroke:#a21caf',
    '  classDef fat stroke-width:5px,color:red',
    '  A:::hot --> B',
    '  B --> C[(Orders)]:::database',
    '  C --> D',
    '  D e1@--> E',
    '  class D hot',
    '  class e1 fat',
    '  style A fill:#fff,background:red',
    '  linkStyle default stroke:blue',
    '  linkStyle 0 stroke:red,stroke-width:2px',
    '  click A "https://example.com/a" "Go to A" _blank',
    '  click B href "javascript:alert(1)" "evil"',
    '  click C cb "callback tip"',
    '  click D "/docs/runbook"',
  ].join('\n');

  test('node styles follow Mermaid precedence; unsafe CSS dropped', async () => {
    const ir = await parseMermaid(src);
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    // classDef first, then `style` overrides fill; `background` is not allowed.
    expect(byId.A.style).toEqual({ fill: '#fff', stroke: '#333', strokeWidth: 4 });
    expect(byId.D.style).toEqual({ fill: '#f96', stroke: '#333', strokeWidth: 4 });
    // A semantic class keeps its meaning and gains the author colours.
    expect(byId.C).toMatchObject({ type: 'database', style: { stroke: '#a21caf' } });
    expect(byId.E.style).toBeUndefined();
    expect(ir.nodes.every((n) => !n.classes.includes('clickable'))).toBe(true);
  });

  test('edge styles: default, then classes, then linkStyle; line styling only', async () => {
    const ir = await parseMermaid(src);
    expect(ir.edges.map((e) => e.style)).toEqual([
      { stroke: 'red', strokeWidth: 2 },
      { stroke: 'blue' },
      { stroke: 'blue' },
      { stroke: 'blue', strokeWidth: 5 },
    ]);
  });

  test('links and tooltips; unsafe links rejected; callbacks keep only the tooltip', async () => {
    const ir = await parseMermaid(src);
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.A).toMatchObject({ link: 'https://example.com/a', tooltip: 'Go to A' });
    expect(byId.B.link).toBeUndefined();
    expect(byId.B.tooltip).toBe('evil');
    expect(byId.C.link).toBeUndefined();
    expect(byId.C.tooltip).toBe('callback tip');
    expect(byId.D).toMatchObject({ link: '/docs/runbook' });
    expect(byId.D.tooltip).toBeUndefined();
  });
});

describe('sequence', () => {
  test('participants, messages, blocks, notes, activations', async () => {
    const ir = await parseMermaid(sample('sequence'));
    expect(ir.kind).toBe('sequence');
    expect(ir.title).toBe('Cache-miss request');
    expect(ir.nodes.map((n) => n.id)).toEqual(['U', 'W', 'A', 'C', 'D']);
    expect(ir.nodes[0]).toMatchObject({ shape: 'actor', label: 'Shopper', type: 'frontend' });
    expect(ir.nodes.find((n) => n.id === 'C')!.type).toBe('database');
    const kinds = ir.events!.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'message')).toHaveLength(ir.edges.length);
    expect(kinds).toContain('blockStart');
    expect(kinds).toContain('blockSection');
    expect(kinds).toContain('blockEnd');
    expect(kinds.filter((k) => k === 'activate')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'deactivate')).toHaveLength(2);
    const note = ir.events!.find((e) => e.kind === 'note');
    expect(note).toMatchObject({ over: ['A', 'C'], placement: 'over' });
    const asyncSet = ir.events!.find((e) => e.kind === 'message' && e.label.startsWith('SET'));
    expect(asyncSet).toMatchObject({ arrow: 'async', stroke: 'solid' });
    const miss = ir.edges.find((e) => e.label === 'miss')!;
    expect(miss).toMatchObject({ from: 'C', to: 'A', stroke: 'dotted' });
  });
});

describe('state', () => {
  test('pseudo-states, composite state as group, tones', async () => {
    const ir = await parseMermaid(sample('state'));
    expect(ir.kind).toBe('state');
    expect(ir.groups).toEqual([expect.objectContaining({ id: 'Running' })]);
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.root_start.shape).toBe('start');
    expect(byId.root_end.shape).toBe('end');
    expect(byId.Fetching.parent).toBe('Running');
    expect(byId.Failed.type).toBe('security');
    expect(byId.Succeeded.type).toBe('backend');
    expect(byId.Queued.type).toBe('external');
    expect(byId.Running).toBeUndefined();
    expect(ir.edges.find((e) => e.from === 'Running' && e.to === 'Failed')!.label).toBe('step error');
  });
});

describe('architecture-beta', () => {
  test('services, junctions, nested groups, sides, arrows', async () => {
    const ir = await parseMermaid(sample('architecture-beta'));
    expect(ir.kind).toBe('architecture');
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.db).toMatchObject({ type: 'database', parent: 'data' });
    expect(byId.cdn.type).toBe('external');
    expect(byId.fanout.shape).toBe('junction');
    expect(ir.groups.find((g) => g.id === 'data')!.parent).toBe('api');
    expect(ir.edges[0]).toMatchObject({ from: 'cdn', to: 'lb', fromSide: 'R', toSide: 'L', arrowEnd: true });
    expect(ir.edges.find((e) => e.to === 'fanout')!.arrowEnd).toBe(false);
  });
});

describe('errors', () => {
  test('syntax error carries a line', async () => {
    const err = await parseMermaid('flowchart LR\n  A --> B\n  B -->> C -->').catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBe(3);
  });
  test('unsupported type', async () => {
    const err = await parseMermaid('pie\n "a": 1').catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.message).toMatch(/not supported/);
  });
  test('garbage header', async () => {
    const err = await parseMermaid('hello world').catch((e) => e);
    expect(err.message).toMatch(/Unrecognized/);
  });
});

describe('error lines stay aligned with the source', () => {
  test('frontmatter and comments do not shift the reported line', async () => {
    const src = '---\ntitle: T\n---\nflowchart LR\n  %% a comment\n  A --> B\n  B -->';
    const err = await parseMermaid(src).catch((e) => e);
    expect(err.line).toBe(7);
    expect(err.message).toBe('Unexpected end of input');
  });
  test('frontmatter title still read', async () => {
    expect((await parseMermaid('---\ntitle: "Hello"\n---\nflowchart LR\n  A-->B')).title).toBe('Hello');
  });
});

describe('label cleanup', () => {
  test('LaTeX backslash sequences are not turned into line breaks', async () => {
    const ir = await parseMermaid('flowchart LR\n  A["$$\\nu + \\nabla$$"]');
    expect(ir.nodes[0].label).toBe('$$\\nu + \\nabla$$');
  });
  test('Font Awesome tokens become icons, text kept', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[fa:fa-ban forbidden] --> B["fab:fa-github GitHub"]');
    expect(ir.nodes.map((n) => plainText(n.label))).toEqual(['forbidden', 'GitHub']);
    expect(ir.nodes.map((n) => iconKeys(n.label))).toEqual([['fa:ban'], ['fab:github']]);
  });
  test('icon names that are Object.prototype members are unknown icons, not crashes', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[fa:fa-constructor Car] --> B[fa:fa-__proto__ x] --> C[fa:fa-toString y] --> D[fa:fa-car z]');
    expect(ir.nodes.map((n) => plainText(n.label))).toEqual(['Car', 'x', 'y', 'z']);
    expect(Object.keys(ir.icons ?? {})).toEqual(['fa:car']);
  });
  test('Mermaid entity codes are decoded', async () => {
    const ir = await parseMermaid('sequenceDiagram\n  A->>B: I #9829; you #infin; times #quot;more#quot;');
    expect(ir.edges[0].label).toBe('I ♥ you ∞ times "more"');
  });
  test('CJK labels wrap by display width', async () => {
    const { wrap, cells } = await import('../src/layout/measure');
    expect(cells('负责人审批')).toBe(10);
    expect(cells('abc')).toBe(3);
    const lines = wrap('负'.repeat(30), 22);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(cells(l)).toBeLessThanOrEqual(22);
  });
});

test('concurrent state regions get stable, unlabelled ids', async () => {
  const src = 'stateDiagram-v2\n  state Active {\n    [*] --> A\n    --\n    [*] --> B\n    --\n    [*] --> C\n  }';
  const [one, two] = [await parseMermaid(src), await parseMermaid(src)];
  expect(one.groups.map((g) => g.id)).toEqual(two.groups.map((g) => g.id));
  expect(one.groups.filter((g) => g.parent === 'Active').map((g) => [g.id, g.label])).toEqual([
    ['Active.region1', ''],
    ['Active.region2', ''],
    ['Active.region3', ''],
  ]);
  expect(one.nodes.find((n) => n.id === 'C')!.parent).toBe('Active.region3');
  expect(one.edges.map((e) => e.from)).toContain('Active.region3_start');
});

test('Mermaid v11 shape names map to shape families', async () => {
  const src = [
    'flowchart LR',
    '  a@{ shape: cyl, label: "Orders" }',
    '  b@{ shape: docs, label: "Reports" }',
    '  c@{ shape: lean-r, label: "Input" }',
    '  d@{ shape: trap-t, label: "Manual" }',
    '  e@{ shape: sm-circ }',
    '  f@{ shape: text, label: "Plain" }',
    '  g@{ shape: brace-r, label: "Remark" }',
    '  h@{ shape: datastore, label: "Things" }',
    '  i@{ shape: bolt, label: "Zap" }',
  ].join('\n');
  const ir = await parseMermaid(src);
  const shape = Object.fromEntries(ir.nodes.map((n) => [n.id, n.shape]));
  expect(shape).toEqual({ a: 'cylinder', b: 'document', c: 'parallelogram', d: 'trapezoid', e: 'start', f: 'text', g: 'note', h: 'cylinder', i: 'rect' });
  expect(ir.nodes.find((n) => n.id === 'h')!.type).toBe('database');
});

test('state transition text honours literal \\n line breaks', async () => {
  const ir = await parseMermaid('stateDiagram-v2\n  A --> B: first\\nsecond');
  expect(ir.edges[0].label).toBe('first\nsecond');
});

test('state notes become note nodes with a plain connector', async () => {
  const ir = await parseMermaid('stateDiagram-v2\n  A --> B\n  note right of A : check this\n  note left of B\n    multi\n    line\n  end note');
  const notes = ir.nodes.filter((n) => n.shape === 'note');
  expect(notes.map((n) => [n.id, n.label])).toEqual([
    ['A__note', 'check this'],
    ['B__note', 'multi\nline'],
  ]);
  const links = ir.edges.filter((e) => e.from.includes('__note') || e.to.includes('__note'));
  expect(links.every((e) => e.stroke === 'dotted' && !e.arrowEnd && !e.arrowStart)).toBe(true);
});

describe('type markers only where the source gives evidence', () => {
  const types = async (src: string) => Object.fromEntries((await parseMermaid(src)).nodes.map((n) => [n.id, n.type]));

  test('a process flow stays plain (the Mermaid docs "Christmas" example)', async () => {
    const src = [
      'flowchart TD',
      '    A[Christmas] -->|Get money| B(Go shopping)',
      '    B --> C{Let me think}',
      '    C -->|One| D[Laptop]',
      '    C -->|Two| E[iPhone]',
      '    C -->|Three| F[fa:fa-car Car]',
    ].join('\n');
    expect(Object.values(await types(src))).toEqual(Array(6).fill('plain'));
  });

  test('a stray keyword in a process flow is not promoted to a component type', async () => {
    expect(await types('flowchart LR\n  A[Login] --> B[Check cart] --> C[Pay] --> D[Done]')).toEqual({
      A: 'plain',
      B: 'plain',
      C: 'plain',
      D: 'plain',
    });
  });

  test('explicit evidence always shows, even in a process flow', async () => {
    expect(await types('flowchart LR\n  A[Start] --> B[(Orders)] --> C[Ship it]:::external --> D[Done]')).toEqual({
      A: 'plain',
      B: 'database',
      C: 'external',
      D: 'plain',
    });
  });

  test('an architecture-like diagram keeps its keyword types', async () => {
    expect(await types('flowchart LR\n  W[Web app] --> G[API gateway] --> S[Order service] --> P[Postgres]\n  S --> K[Kafka]')).toEqual({
      W: 'frontend',
      G: 'cloud',
      S: 'backend',
      P: 'database',
      K: 'messagebus',
    });
  });

  test('states without an outcome word are plain, outcome words keep their tone', async () => {
    expect(await types('stateDiagram-v2\n  [*] --> Still\n  Still --> Crash\n  Crash --> Done')).toMatchObject({
      Still: 'plain',
      Crash: 'security',
      Done: 'backend',
    });
  });
});

describe('Font Awesome icons', () => {
  test('flowchart icons become markers with resolved path data', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[fa:fa-car Car] -->|fa:fa-bolt fast| B[fab:fa-github Repo]');
    expect(plainText(ir.nodes[0].label)).toBe('Car');
    expect(iconKeys(ir.nodes[0].label)).toEqual(['fa:car']);
    expect(iconKeys(ir.edges[0].label!)).toEqual(['fa:bolt']);
    expect(Object.keys(ir.icons!).sort()).toEqual(['fa:bolt', 'fa:car', 'fab:github']);
    const [w, h, d] = ir.icons!['fa:car'];
    expect(w).toBeGreaterThan(0);
    expect(h).toBeGreaterThan(0);
    expect(d).toMatch(/^M/);
  });

  test('icons can sit mid-label and on their own', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[A fa:fa-camera-retro perhaps?] --> B[fa:fa-spinner]');
    expect(describeIcons(ir.nodes[0].label)).toBe('A [fa:camera-retro] perhaps?');
    expect(describeIcons(ir.nodes[1].label)).toBe('[fa:spinner]');
  });

  test('old FA4 names resolve through the shims, brands fall back from fa:', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[fa:fa-cogs Build] --> B[fa:fa-twitter Tweet] --> C[fa:fa-area-chart Stats]');
    expect(Object.keys(ir.icons!).sort()).toEqual(['fa:area-chart', 'fa:cogs', 'fa:twitter']);
  });

  test('unknown icons are removed from the text, not left as tokens', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[fa:fa-not-a-real-icon Thing] --> B[fak:fa-custom-kit Kit]');
    expect(ir.nodes.map((n) => n.label)).toEqual(['Thing', 'Kit']);
    expect(ir.icons).toBeUndefined();
  });

  test('icons are dropped where Mermaid does not render them (sequence)', async () => {
    const ir = await parseMermaid('sequenceDiagram\n  A->>B: fa:fa-car drive');
    expect(ir.edges[0].label).toBe('drive');
  });
});

test('icon names count as keyword evidence for component types', async () => {
  const ir = await parseMermaid('flowchart LR\n  A[fa:fa-server Alpha] --> B[fa:fa-database Beta] --> C[fa:fa-server Gamma]');
  expect(ir.nodes.map((n) => n.type)).toEqual(['backend', 'database', 'backend']);
});

describe('erDiagram', () => {
  test('sample: entities, attributes, cardinalities', async () => {
    const ir = await parseMermaid(sample('er'));
    expect(ir).toMatchObject({ kind: 'er', title: 'Order data model', direction: 'TB' });
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(ir.nodes.every((n) => n.shape === 'compartment' && n.type === 'database')).toBe(true);
    expect(byId.CUSTOMER.compartments).toEqual([
      {
        title: 'attributes',
        cols: ['type', 'name', 'keys', 'comment'],
        rows: [
          { cells: ['uuid', 'id', 'PK', ''] },
          { cells: ['string', 'email', 'UK', 'login and receipts'] },
          { cells: ['string', 'name', '', ''] },
        ],
      },
    ]);
    expect(byId.LINE_ITEM.compartments![0].rows[0].cells).toEqual(['uuid', 'order_id', 'PK, FK']);
    // `A ||--o{ B`: the left token belongs to A, the right one to B.
    const places = ir.edges.find((e) => e.label === 'places')!;
    expect(places).toMatchObject({ from: 'CUSTOMER', to: 'ORDER', stroke: 'solid', ends: { start: 'one', end: 'zeroOrMore' } });
    expect(ir.edges.find((e) => e.label === 'ships to')).toMatchObject({ stroke: 'dotted', ends: { start: 'zeroOrMore', end: 'zeroOrMore' } });
    expect(ir.edges.find((e) => e.label === 'enrolled in')!.ends).toEqual({ start: 'zeroOrOne', end: 'zeroOrOne' });
    expect(ir.edges.find((e) => e.label === 'contains')!.ends).toEqual({ start: 'one', end: 'oneOrMore' });
  });

  test('aliases, styles, explicit types and subgraphs', async () => {
    const ir = await parseMermaid(
      [
        'erDiagram',
        '  direction LR',
        '  p["Person"] {',
        '    string name',
        '  }',
        '  p ||--o{ q:::queue : owns',
        '  style p stroke:#f00',
        '  subgraph core["Core"]',
        '    p',
        '  end',
      ].join('\n'),
    );
    expect(ir.direction).toBe('LR');
    const [p, q] = ir.nodes;
    expect(p).toMatchObject({ id: 'p', label: 'Person', type: 'database', parent: 'core', style: { stroke: '#f00' } });
    expect(q).toMatchObject({ id: 'q', type: 'messagebus', classes: ['queue'] });
    expect(ir.groups).toEqual([{ id: 'core', label: 'Core', parent: undefined }]);
  });

  test('a relationship to a subgraph targets the group', async () => {
    const ir = await parseMermaid('erDiagram\n  subgraph g\n    A ||--|| B : x\n  end\n  g ||--|| C : y');
    expect(ir.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C']);
    expect(ir.edges[1]).toMatchObject({ from: 'g', to: 'C' });
  });
});

describe('classDiagram', () => {
  test('sample: members, methods, annotations, relations', async () => {
    const ir = await parseMermaid(sample('class'));
    expect(ir).toMatchObject({ kind: 'class', title: 'Payments domain' });
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(ir.nodes.every((n) => n.type === 'plain')).toBe(true);
    expect(byId.PaymentMethod).toMatchObject({ shape: 'compartment', annotation: 'interface' });
    expect(byId.Customer.compartments).toEqual([
      { title: 'members', cols: ['member'], rows: [{ cells: ['+String email'] }, { cells: ['+List<Order> orders'] }] },
    ]);
    expect(byId.Ledger.compartments![0]).toMatchObject({ title: 'methods', rows: [{ cells: ['+record(Payment p)'], style: 'underline' }] });
    const rel = (from: string, to: string) => ir.edges.find((e) => e.from === from && e.to === to)!;
    // Edges point at their marked end: the implementer points at the interface.
    expect(rel('Card', 'PaymentMethod')).toMatchObject({ stroke: 'dotted', ends: { end: 'inherit' } });
    expect(rel('LineItem', 'Order')).toMatchObject({ label: 'contains', ends: { end: 'compose', startLabel: '1..*', endLabel: '1' } });
    expect(rel('Order', 'Customer')).toMatchObject({ ends: { end: 'aggregate', startLabel: '*', endLabel: '1' } });
    expect(rel('Order', 'PaymentMethod')).toMatchObject({ stroke: 'dotted', ends: { end: 'open' } });
    expect(rel('Order', 'Ledger')).toMatchObject({ stroke: 'solid', arrowEnd: true, arrowStart: false });
  });

  test('namespaces, notes, lollipops, generics, styles and links', async () => {
    const ir = await parseMermaid(
      [
        'classDiagram',
        '  namespace Shapes {',
        '    class Square~T~ {',
        '      +area() double*',
        '    }',
        '  }',
        '  Square --() Drawable',
        '  Square -- Circle',
        '  note for Square "sides are equal"',
        '  note "free note"',
        '  class Circle:::database',
        '  style Circle fill:#f96',
        '  click Circle href "https://example.com" "Docs"',
      ].join('\n'),
    );
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.Square).toMatchObject({ label: 'Square<T>', parent: 'Shapes' });
    expect(byId.Square.compartments![0].rows[0]).toEqual({ cells: ['+area() : double'], style: 'italic' });
    expect(byId.Circle).toMatchObject({ type: 'database', style: { fill: '#f96' }, link: 'https://example.com/', tooltip: 'Docs' });
    const iface = ir.nodes.find((n) => n.hint === 'interface')!;
    expect(iface).toMatchObject({ label: 'Drawable', shape: 'text' });
    expect(ir.edges.find((e) => e.to === iface.id)).toMatchObject({ from: 'Square', ends: { end: 'lollipop' } });
    expect(ir.edges.find((e) => e.to === 'Circle')).toMatchObject({ from: 'Square', arrowEnd: false, ends: {} });
    expect(ir.nodes.filter((n) => n.shape === 'note').map((n) => [n.label, n.parent])).toEqual([
      ['sides are equal', 'Shapes'],
      ['free note', undefined],
    ]);
    expect(ir.edges.find((e) => e.to === 'Square' && e.stroke === 'dotted')).toBeDefined();
  });
});

describe('concurrency', () => {
  // Mermaid's dbs are shared per diagram type and architecture's parser is async.
  const arch = (i: number) => `architecture-beta\n  service s${i}(server)[S${i}]\n  service d${i}(database)[D${i}]\n  s${i}:R --> L:d${i}`;
  const sources = [arch(1), 'flowchart LR\n  a1 --> b1', arch(2), 'sequenceDiagram\n  A->>B: hi', arch(3), 'flowchart LR\n  A -->'];

  test('overlapping parses of every diagram kind give the same results as sequential ones', async () => {
    const kinds = [
      'flowchart LR\n  a --> b',
      'sequenceDiagram\n  A->>B: hi',
      'stateDiagram-v2\n  [*] --> S1\n  S1 --> S2',
      'classDiagram\n  class K1\n  class K2\n  K1 --> K2',
      'erDiagram\n  E1 ||--o{ E2 : has',
      'architecture-beta\n  service s1(server)[S1]\n  service s2(database)[S2]\n  s1:R --> L:s2',
    ];
    // Twice over with different ids, so one kind's db has to be cleared between its parses.
    const sources = [...kinds, ...kinds.map((k) => k.replace(/\b(a|b|A|B|S1|S2|K1|K2|E1|E2|s1|s2)\b/g, '$1x'))];
    const ids = (ir: { nodes: { id: string }[]; edges: unknown[] }) => `${ir.nodes.map((n) => n.id).join()}|${ir.edges.length}`;
    const sequential: string[] = [];
    for (const src of sources) sequential.push(ids(await parseMermaid(src)));
    expect((await Promise.all(sources.map(parseMermaid))).map(ids)).toEqual(sequential);
    expect(sequential.every((r) => !r.endsWith('|0'))).toBe(true);
  });

  test('overlapping parses give the same results as sequential ones', async () => {
    const outcome = (p: Promise<unknown>) => p.then((ir) => ({ ir }), (err: Error) => ({ err: err.message }));
    const together = await Promise.all(sources.map((s) => outcome(parseMermaid(s))));
    const apart = [];
    for (const s of sources) apart.push(await outcome(parseMermaid(s)));
    expect(together).toEqual(apart);
    expect(together.filter((o) => 'err' in o)).toHaveLength(1);
  });
});

describe('escaped text and directives', () => {
  test('#lt;…#gt; is text: it survives in every diagram type', async () => {
    const label = async (src: string, pick: (ir: Awaited<ReturnType<typeof parseMermaid>>) => string | undefined) => pick(await parseMermaid(src));
    expect(await label('flowchart LR\n  A["Map#lt;K, V#gt;"]', (ir) => ir.nodes[0].label)).toBe('Map<K, V>');
    expect(await label('flowchart LR\n  A -- "#lt;#lt;uses#gt;#gt;" --> B', (ir) => ir.edges[0].label)).toBe('<<uses>>');
    expect(await label('sequenceDiagram\n  A->>B: get #lt;T#gt;', (ir) => ir.edges[0].label)).toBe('get <T>');
    expect(await label('stateDiagram-v2\n  A --> B : a #lt;b#gt; c', (ir) => ir.edges[0].label)).toBe('a <b> c');
    expect(await label('classDiagram\n  A --> B : uses #lt;T#gt;', (ir) => ir.edges[0].label)).toBe('uses <T>');
    // Real markup is still dropped.
    expect(await label('flowchart LR\n  A["<b>bold</b> and #lt;i#gt;"]', (ir) => ir.nodes[0].label)).toBe('bold and <i>');
  });

  test('multi-line %%{ }%% directives are skipped and keep line numbers', async () => {
    const ir = await parseMermaid('%%{\n  init: {\n    "theme": "dark"\n  }\n}%%\nflowchart LR\n  A-->B');
    expect(ir.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    const err = await parseMermaid('%%{\n  init: { "theme": "dark" }\n}%%\nflowchart LR\n  A-->').catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBe(5);
  });

  test('code points out of range, controls and bidi overrides cannot reach a label', async () => {
    const ir = await parseMermaid('flowchart LR\n  A["x #1114112; y"] --> B["a#0;b#8238;c#55296;d"]');
    expect(ir.nodes.map((n) => n.label)).toEqual(['x � y', 'abc�d']);
  });
});

describe('author styling on states and groups', () => {
  test('state classDef, class, ::: and style apply, accumulate and keep every description', async () => {
    const ir = await parseMermaid(
      'stateDiagram-v2\n  classDef bad fill:#f00,color:#fff\n  classDef loud stroke:#00f\n  A --> B\n  class A bad\n  class A loud\n  B:::bad\n  style B fill:#0f0\n  S2 : desc one\n  S2 : desc two',
    );
    const byId = Object.fromEntries(ir.nodes.map((n) => [n.id, n]));
    expect(byId.A.classes).toEqual(['bad', 'loud']);
    expect(byId.A.style).toMatchObject({ fill: '#f00', color: '#fff', stroke: '#00f' });
    expect(byId.B.style).toMatchObject({ fill: '#0f0' });
    expect(byId.S2.label).toBe('desc one\ndesc two');
  });

  test('flowchart subgraphs and composite states take style and class', async () => {
    const flow = await parseMermaid('flowchart LR\n  classDef zone fill:#eef,stroke:#00f\n  subgraph G [Payments]\n    a --> b\n  end\n  subgraph H\n    c\n  end\n  class G zone\n  style H stroke:#f00');
    expect(flow.groups.find((g) => g.id === 'G')).toMatchObject({ classes: ['zone'], style: { fill: '#eef', stroke: '#00f' } });
    expect(flow.groups.find((g) => g.id === 'H')?.style).toMatchObject({ stroke: '#f00' });
    const state = await parseMermaid('stateDiagram-v2\n  classDef zone fill:#eef\n  state C {\n    x --> y\n  }\n  class C zone');
    expect(state.groups[0]).toMatchObject({ id: 'C', style: { fill: '#eef' } });
  });
});

describe('state tones', () => {
  const tones = async (names: string[]) => {
    const ir = await parseMermaid(`stateDiagram-v2\n${names.map((n, i) => `  ${n} --> S${i}`).join('\n')}`);
    return names.map((n) => ir.nodes.find((x) => x.id === n)!.type);
  };
  test('outcome words match at a word start, and negations cancel them', async () => {
    expect(await tones(['Incomplete', 'Unhealthy', 'Inactive', 'Unpaid', 'Hook', 'Rerun', 'Latest'])).toEqual(Array(7).fill('plain'));
    expect(await tones(['Completed', 'PaymentDone', 'order_paid', 'Retrying', 'Invalid'])).toEqual(['backend', 'backend', 'backend', 'frontend', 'security']);
  });
  test('pseudo-states take no tone from their composite', async () => {
    const ir = await parseMermaid('stateDiagram-v2\n  state Active {\n    [*] --> Working\n    Working --> [*]\n  }');
    expect(ir.nodes.filter((n) => n.shape === 'start' || n.shape === 'end').map((n) => n.type)).toEqual(['plain', 'plain']);
  });
});

describe('component guesses', () => {
  test('a keyword in a decision is not a component, and half typed is not a component map', async () => {
    const ir = await parseMermaid('flowchart LR\n  A[Start] --> B{Is cache warm?}\n  B -->|yes| C[Return index]\n  B -->|no| D[Rebuild]');
    expect(ir.nodes.map((n) => n.type)).toEqual(['plain', 'plain', 'plain', 'plain']);
  });
});

describe('sequence features', () => {
  const messages = async (src: string) => (await parseMermaid(src)).events!.filter((e) => e.kind === 'message');
  test('autonumber numbers messages as Mermaid does: start, step, off', async () => {
    const ms = await messages('sequenceDiagram\n  A->>B: one\n  autonumber 10 5\n  A->>B: two\n  B-->>A: three\n  autonumber off\n  A->>B: four\n  autonumber\n  A->>B: five');
    expect(ms.map((m) => m.kind === 'message' && m.label)).toEqual(['one', '10 two', '15 three', 'four', '25 five']);
  });
  test('half arrows: stick heads are line heads, reverse ones point at the sender', async () => {
    const ms = await messages('sequenceDiagram\n  A-|\\B: top\n  A-\\\\B: stick\n  A/|-B: back');
    expect(ms.map((m) => m.kind === 'message' && [m.from, m.to, m.arrow])).toEqual([
      ['A', 'B', 'arrow'],
      ['A', 'B', 'async'],
      ['B', 'A', 'arrow'],
    ]);
  });
  test('create, destroy and box are read', async () => {
    const ir = await parseMermaid('sequenceDiagram\n  box Aqua Front\n    participant A\n  end\n  A->>B: hi\n  create participant C\n  B->>C: make\n  destroy C\n  C-xB: bye');
    const ms = ir.events!.filter((e) => e.kind === 'message');
    expect(ms.map((m) => m.kind === 'message' && [m.creates, m.destroys])).toEqual([[undefined, undefined], ['C', undefined], [undefined, 'C']]);
    expect(ir.groups).toEqual([{ id: 'box1', label: 'Front', hint: 'box', style: { fill: 'aqua' } }]);
    expect(ir.nodes.map((n) => n.parent)).toEqual(['box1', undefined, undefined]);
  });
});

describe('errors that carry no position', () => {
  // The search for the line has a wall-clock budget. The clock stands still here so these
  // tests are about which line is found, whatever else the machine is doing.
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockReturnValue(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Parse `source`, counting how many times Mermaid is asked to read something. */
  async function counted(source: string) {
    const api = mermaid.mermaidAPI;
    let reads = 0;
    const counting = {
      ...api,
      getDiagramFromText: (...args: Parameters<typeof api.getDiagramFromText>) => {
        reads++;
        return api.getDiagramFromText(...args);
      },
    };
    mermaid.mermaidAPI = counting;
    try {
      const err = await parseMermaid(source).catch((e) => e);
      return { err, reads };
    } finally {
      mermaid.mermaidAPI = api;
    }
  }

  /** Mermaid reports a missing parent group without saying where. */
  const BAD = 'group g(cloud)[G] in nowhere';

  test('an error without a position names the line behind it', async () => {
    const err = await parseMermaid(`architecture-beta\n  service a(server)[A]\n  service b(server)[B]\n  ${BAD}\n  a:R --> L:b`).catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBe(4);
    expect(err.message).toBe(`Could not read line 4: ${BAD}`);
  });

  test('blanked front-matter does not shift the line', async () => {
    const err = await parseMermaid(`---\ntitle: T\n---\narchitecture-beta\n  service a(server)[A]\n  ${BAD}`).catch((e) => e);
    expect(err.line).toBe(6);
  });

  test('later parses are not held up by the search', async () => {
    await parseMermaid(`architecture-beta\n  ${BAD}`).catch(() => undefined);
    expect((await parseMermaid('flowchart LR\n  A --> B')).nodes).toHaveLength(2);
  });

  test('two bad lines: no single line to blame', async () => {
    const err = await parseMermaid(`architecture-beta\n  ${BAD}\n  group h(cloud)[H] in nowhere`).catch((e) => e);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBeUndefined();
    expect(err.message).toMatch(/^Could not read this diagram/);
  });

  test('the search stops when its time is up', async () => {
    const source = `architecture-beta\n  service a(server)[A]\n  service b(server)[B]\n  service c(server)[C]\n  service d(server)[D]\n  ${BAD}`;
    expect((await counted(source)).err.line).toBe(6);

    let now = 0;
    vi.mocked(performance.now).mockImplementation(() => (now += 60));
    const { err, reads } = await counted(source);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBeUndefined();
    expect(err.message).toMatch(/^Could not read this diagram/);
    expect(reads).toBeLessThanOrEqual(3);
  });

  test('a very long diagram is not searched at all', async () => {
    const body = Array.from({ length: 401 }, (_, i) => `  service s${i}(server)[S]`).join('\n');
    const { err, reads } = await counted(`architecture-beta\n${body}\n  ${BAD}`);
    expect(err).toBeInstanceOf(MermaidParseError);
    expect(err.line).toBeUndefined();
    expect(reads).toBe(1);
  });

  test('ordinary syntax errors keep their own message and line', async () => {
    const err = await parseMermaid('flowchart LR\n  A -->').catch((e) => e);
    expect(err.line).toBe(2);
    expect(err.message).not.toMatch(/Could not read/);
  });
});

describe('direction lines inside groups', () => {
  test('flowchart subgraphs and composite states keep theirs', async () => {
    const f = await parseMermaid('flowchart TB\n  subgraph S\n    direction LR\n    a --> b\n  end\n  subgraph T\n    c --> d\n  end');
    expect(f.groups.find((g) => g.id === 'S')!.direction).toBe('LR');
    expect(f.groups.find((g) => g.id === 'T')!.direction).toBeUndefined();
    const s = await parseMermaid('stateDiagram-v2\n  direction TB\n  state C {\n    direction LR\n    a --> b\n  }');
    expect(s.direction).toBe('TB');
    expect(s.groups.find((g) => g.id === 'C')!.direction).toBe('LR');
  });
});

describe('labels that read as actions are not components', () => {
  const types = async (src: string) => Object.fromEntries((await parseMermaid(src)).nodes.map((n) => [n.id, n.type]));

  test('a process flow stays plain', async () => {
    expect(await types('flowchart LR\n  A[User signs up] --> B[Send email] --> C[Login page]')).toEqual({ A: 'plain', B: 'plain', C: 'plain' });
    expect(await types('flowchart LR\n  A[Customer places order] --> B[Update database] --> C[Notify admin]')).toEqual({ A: 'plain', B: 'plain', C: 'plain' });
  });

  test('a component map keeps its guesses, verbs in its names or not', async () => {
    expect(await types('flowchart LR\n  A[Web App] --> B[API Gateway] --> C[(Orders)] --> D[Auth Service]')).toEqual({ A: 'frontend', B: 'cloud', C: 'database', D: 'security' });
    expect(await types('flowchart LR\n  A[Send Service] --> B[Load Balancer] --> C[Update Worker]')).toEqual({ A: 'backend', B: 'cloud', C: 'backend' });
  });

  test('an action inside a component map is plain, and explicit types always stay', async () => {
    expect(await types('flowchart LR\n  A[Web App] --> B[Auth Service] --> C[Send email] --> D[(Users)]')).toMatchObject({ A: 'frontend', B: 'security', C: 'plain', D: 'database' });
    expect(await types('flowchart LR\n  A[Send email]:::queue --> B[Next]')).toMatchObject({ A: 'messagebus' });
  });
});

describe('angle brackets in labels', () => {
  const label = async (src: string) => (await parseMermaid(src)).edges[0].label;

  test.each(['x < 5 and y > 3', 'latency <1ms> ok', 'A <-> B', 'n <= 3, m >= 4', 'p<0.05 & q>1'])('%s is text in every kind of diagram', async (text) => {
    expect(await label(`sequenceDiagram\n  A->>B: ${text}`)).toBe(text);
    expect(await label(`stateDiagram-v2\n  A --> B: ${text}`)).toBe(text);
    expect(await label(`classDiagram\n  A --> B : ${text}`)).toBe(text);
    expect(await label(`flowchart LR\n  A -->|"${text}"| B`)).toBe(text);
  });

  test('tags and comments are still markup', async () => {
    expect(await label('sequenceDiagram\n  A->>B: a <b class="x">bold</b> <i>word</i>')).toBe('a bold word');
    expect(await label('sequenceDiagram\n  A->>B: one<br/>two')).toBe('one\ntwo');
    expect(await label('sequenceDiagram\n  A->>B: a <!-- hidden --> b')).toBe('a  b');
  });
});

describe('names that every JavaScript object has', () => {
  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('%s is an ordinary class, icon, colour and entity', async (name) => {
    const f = await parseMermaid(`flowchart LR\n  A["#${name};"]:::${name} --> B\n  style B fill:${name.toLowerCase()}`);
    expect(f.nodes[0]).toMatchObject({ type: 'plain', label: `&${name};` });
    expect(f.nodes[1].style).toBeUndefined();
    const c = await parseMermaid(`classDiagram\n  class A:::${name}\n  A --> B`);
    expect(c.nodes[0].type).toBe('plain');
    const a = await parseMermaid(`architecture-beta\n  service a(${name})[Thing]`);
    expect(a.nodes[0].type).toBe('plain');
  });
});
