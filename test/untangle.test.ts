import { describe, expect, test } from 'vitest';
import { render } from '../src/node';
import { parseMermaid } from '../src/parse';
import { checkScene } from './helpers/invariants';

/** Ids shared by a node and a group, and groups that contain each other (used to exhaust memory). */
const drawn = async (src: string) => {
  const { scene } = await render(src);
  checkScene(scene);
  const ids = [...scene.nodes, ...scene.groups].map((x) => x.id);
  expect(new Set(ids).size, 'ids are unique').toBe(ids.length);
  return scene;
};
const parents = (s: { nodes: { id: string; parent?: string }[]; groups: { id: string; parent?: string }[] }) =>
  Object.fromEntries([...s.groups, ...s.nodes].map((x) => [x.id, x.parent]));

describe('a group and a node with one id', () => {
  test('a class inside the namespace of its own name', async () => {
    const s = await drawn('classDiagram\n  namespace Foo {\n    class Foo\n    class Bar\n  }\n  Foo --> Bar');
    expect(parents(s)).toEqual({ 'Foo.group': undefined, Foo: 'Foo.group', Bar: 'Foo.group' });
    expect(s.groups[0].label).toBe('Foo');
    expect(s.edges[0]).toMatchObject({ from: 'Foo', to: 'Bar' });
  });

  test('a class beside the namespace of its own name', async () => {
    const s = await drawn('classDiagram\n  namespace Foo {\n    class Bar\n  }\n  class Foo\n  Foo --> Bar');
    expect(parents(s)).toEqual({ 'Foo.group': undefined, Foo: undefined, Bar: 'Foo.group' });
  });

  test('an entity inside the subgraph of its own name', async () => {
    const s = await drawn('erDiagram\n  subgraph A\n    A {\n      string id\n    }\n    B\n  end\n  A ||--o{ B : has');
    expect(parents(s)).toEqual({ 'A.group': undefined, A: 'A.group', B: 'A.group' });
  });

  test('the new group id avoids ids already in use', async () => {
    const s = await drawn('classDiagram\n  namespace Foo {\n    class Foo\n  }\n  class `Foo.group`');
    expect(s.groups.map((g) => g.id)).toEqual(['Foo.group2']);
  });
});

describe('groups inside each other', () => {
  test.each([
    ['flowchart', 'flowchart LR\n  subgraph A\n    B\n  end\n  subgraph B\n    A\n  end\n  A --> x'],
    ['ER', 'erDiagram\n  subgraph A\n    B\n    X\n  end\n  subgraph B\n    A\n    Y\n  end\n  X ||--o{ Y : has'],
  ])('%s: the loop is cut, and both are drawn', async (_, src) => {
    const s = await drawn(src);
    expect(s.groups).toHaveLength(2);
    expect(s.groups.filter((g) => !g.parent)).toHaveLength(1);
  });

  test('ordinary nesting is untouched', async () => {
    const ir = await parseMermaid('flowchart LR\n  subgraph A\n    subgraph B\n      x\n    end\n    y\n  end');
    expect(parents(ir)).toEqual({ A: undefined, B: 'A', x: 'B', y: 'A' });
  });
});
