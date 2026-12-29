/**
 * Look up text from a diagram in a table. Own keys only: `table[key]` would also find
 * Object.prototype's members, so a class named `constructor` would match.
 */
export const own = <V>(table: Record<string, V> | undefined, key: string): V | undefined =>
  table && Object.hasOwn(table, key) ? table[key] : undefined;
