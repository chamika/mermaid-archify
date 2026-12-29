import type { DiagramIR } from './types';

/**
 * Makes the IR safe to walk: every node and group has an id of its own, and groups
 * nest as a tree. Mermaid guarantees neither: a class may share its namespace's
 * name, an entity its subgraph's, and two subgraphs may list each other.
 */
export function untangle(ir: DiagramIR): void {
  const nodeIds = new Set(ir.nodes.map((n) => n.id));
  const taken = new Set([...nodeIds, ...ir.groups.map((g) => g.id)]);
  // Edges and pins name the node, so the group is the one that gives way.
  const renamed = new Map<string, string>();
  for (const g of ir.groups) {
    if (!nodeIds.has(g.id)) continue;
    if (!renamed.has(g.id)) {
      let id = `${g.id}.group`;
      for (let n = 2; taken.has(id); n++) id = `${g.id}.group${n}`;
      taken.add(id);
      renamed.set(g.id, id);
    }
    g.id = renamed.get(g.id)!;
  }
  if (renamed.size) for (const x of [...ir.nodes, ...ir.groups]) if (x.parent) x.parent = renamed.get(x.parent) ?? x.parent;

  // Of groups inside each other, the first declared becomes the outer one.
  const groups = new Map(ir.groups.map((g) => [g.id, g]));
  for (const g of ir.groups) {
    const seen = new Set([g.id]);
    for (let at = g.parent; at; at = groups.get(at)?.parent) {
      if (at === g.id) {
        g.parent = undefined;
        break;
      }
      if (seen.has(at)) break; // a cycle further up, cut when its own members are visited
      seen.add(at);
    }
  }
}
