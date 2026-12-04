import { clickValue } from "../click/wire-value.js";

// [LAW:types-are-the-program] A set is stored in a string-valued setting. Only
// the domain that orders its members can mint a canonical compound spelling.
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
  parse(raw: string): MemberSelection<M, E> | I | null;
  membersOf(selection: MemberSelection<M, E> | I): readonly M[];
  // Toggle an explicit selection. A caller resolves inheritance before
  // toggling, so the first local edit retains the other inherited members.
  toggle(selection: string, member: string): MemberSelection<M, E> | null;
}

// [LAW:one-source-of-truth] The declaration orders both composition and saved
// spellings. Its editor grammar and runtime parser accept every ordering and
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
  function decode(raw: string): readonly M[] | null {
    if (raw === empty) return [];
    if (isMember(raw)) return [raw];
    if (!compound.test(raw)) return null;
    const names = raw.split("+");
    return members.filter((m) => names.includes(m));
  }
  function encode(names: readonly M[]): MemberSelection<M, E> {
    return names.length > 1
      ? (names.join("+") as Compound<M>)
      : (names[0] ?? empty);
  }
  const choices = `${JSON.stringify(empty)} or distinct ${noun} joined by "+" (${members.join(", ")})`;
  return {
    members,
    empty,
    inherit,
    description: inherit
      ? `${JSON.stringify(inherit.value)} (${inherit.label}), ${choices}`
      : choices,
    schema: [{ enum: singletons }, { pattern: compound.source }],
    parse(raw) {
      if (inherit && raw === inherit.value) return inherit.value;
      const names = decode(raw);
      return names === null ? null : encode(names);
    },
    // [LAW:parse-dont-validate] The parser has already proved and ordered
    // this selection. Draws can read the members without validating again.
    membersOf: (selection) =>
      selection === empty || selection === inherit?.value
        ? []
        : (selection.split("+") as M[]),
    toggle(raw, member) {
      const names = decode(raw);
      return names === null || !isMember(member)
        ? null
        : encode(members.filter((m) => names.includes(m) !== (m === member)));
    },
  };
}
