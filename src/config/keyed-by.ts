// [LAW:types-are-the-program] exception: Object.keys and fromEntries erase
// literal keys. A declaration table has exactly its own string keys, and
// the constructor visits each of those once, in declaration order.
export function keyedBy<Table extends object>(table: Table) {
  type Key = Extract<keyof Table, string>;
  const names: readonly Key[] = Object.keys(table) as Key[];
  const record = <T>(value: (key: Key) => T): Readonly<Record<Key, T>> =>
    Object.fromEntries(names.map((key) => [key, value(key)])) as Record<Key, T>;
  return { names, record };
}
