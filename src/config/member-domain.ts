import { clickValue } from "../click/wire-value.js";

// [LAW:types-are-the-program] An ordered selection of distinct members, stored
// in a string-valued setting. Only the domain mints a compound.
type Compound<M extends string> = string & { readonly __members: M };
export type MemberSelection<M extends string, E extends string> =
  | E
  | M
  | Compound<M>;

export interface MemberDomain<
  M extends string = string,
  E extends string = string,
  I extends string = string,
> {
  readonly members: readonly M[];
  readonly empty: E;
  readonly inherit?: { readonly value: I; readonly key: string };
  readonly description: string;
  readonly schema: readonly [
    { readonly enum: readonly string[] },
    { readonly pattern: string },
  ];
  // The setting's value: inheritance where the domain has it, or a selection.
  parse(raw: string): MemberSelection<M, E> | I | null;
  // [LAW:types-are-the-program] A selection of the domain's own, never its
  // inheritance: what a draw lists and a toggle edits.
  parseSelection(raw: string): MemberSelection<M, E> | null;
  isMember(name: string): name is M;
  membersOf(selection: MemberSelection<M, E>): readonly M[];
  // A member switched on goes last, and one switched off leaves the rest in
  // their order.
  toggle(selection: MemberSelection<M, E>, member: M): MemberSelection<M, E>;
}

// [LAW:one-source-of-truth] A selection's written order is its order: the one
// it composes in, saves in and reports. The declaration orders only the menu's
// listing. The editor grammar and runtime parser accept every ordering and
// reject a repeated member, including one separated by other names.
export function memberDomain<
  M extends string,
  E extends string,
  I extends string = never,
>(options: {
  readonly members: readonly M[];
  readonly empty: E;
  readonly noun: string;
  readonly inherit?: {
    readonly value: I;
    readonly key: string;
    readonly label: string;
  };
}): MemberDomain<M, E, I> {
  const { empty, inherit, noun } = options;
  const members = Object.freeze([...options.members]);
  const singletons = [...(inherit ? [inherit.value] : []), empty, ...members];
  if (
    members.length === 0 ||
    singletons.some(
      (name) => clickValue.parse(name) === null || name.includes("+"),
    ) ||
    new Set(singletons).size !== singletons.length
  )
    throw new Error(`Invalid member domain: ${JSON.stringify(singletons)}`);
  const word = `(?:${members.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
  const repeated = `(?:${word}\\+)*(${word})(?:\\+${word})*\\+\\1(?:\\+|$)`;
  const compound = new RegExp(
    `^(?!${repeated})${word}(?:\\+${word})+(?![\\s\\S])`,
  );
  const known: ReadonlySet<string> = new Set(members);
  const isMember = (name: string): name is M => known.has(name);
  const membersOf = (selection: MemberSelection<M, E>): readonly M[] =>
    selection === empty ? [] : (selection.split("+") as M[]);
  // [LAW:parse-dont-validate] A selection is spelled as written, so proving
  // it is the whole parse: the brand records the proof.
  const parseSelection = (raw: string): MemberSelection<M, E> | null =>
    raw === empty || isMember(raw) || compound.test(raw)
      ? (raw as MemberSelection<M, E>)
      : null;
  const choices = `${JSON.stringify(empty)} or distinct ${noun} joined by "+", applied in the order written (${noun}: ${members.join(", ")})`;
  return {
    members,
    empty,
    inherit,
    description: inherit
      ? `${JSON.stringify(inherit.value)} (${inherit.label}), ${choices}`
      : choices,
    schema: [{ enum: singletons }, { pattern: compound.source }],
    parse: (raw) =>
      inherit && raw === inherit.value ? inherit.value : parseSelection(raw),
    parseSelection,
    isMember,
    // [LAW:parse-dont-validate] The parser has already proved this selection.
    // Draws can read the members without validating again.
    membersOf,
    toggle(selection, member) {
      const names = membersOf(selection);
      const next = names.includes(member)
        ? names.filter((name) => name !== member)
        : [...names, member];
      return next.length > 1
        ? (next.join("+") as Compound<M>)
        : (next[0] ?? empty);
    },
  };
}
