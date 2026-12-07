import Ajv from "ajv";
import { memberDomain } from "../../src/config/member-domain";

// [LAW:verifiable-goals] Non-effect names exercise the same grammar of
// ordered, distinct members as the live bar, including names with meaning in a JSON Schema pattern.
const choices = {
  members: ["c.$", "a(b)", "b|z"],
  empty: "off",
  noun: "names",
} as const;
const global = memberDomain(choices);
const local = memberDomain({
  ...choices,
  inherit: { value: "follow", key: "colors", label: "the parent's choices" },
});

test("editor suggestions include all singletons and inherit only where declared", () => {
  expect(global.schema[0].enum).toEqual(["off", ...choices.members]);
  expect(local.schema[0].enum).toEqual(["follow", "off", ...choices.members]);
  expect(global.parse("follow")).toBeNull();
  expect(local.parse("follow")).toBe("follow");
  // Inheritance is the setting's, never a selection a draw lists or a toggle edits.
  expect(local.parseSelection("follow")).toBeNull();
  expect(local.parseSelection("off")).toBe("off");
});

test("schema and parser agree on distinct members, even when names contain regex metacharacters", () => {
  const validate = new Ajv().compile({ type: "string", anyOf: local.schema });
  const examples: Record<string, string | null> = {
    "a(b)+b|z+c.$": "a(b)+b|z+c.$",
    "b|z+c.$": "b|z+c.$",
    "c.$+b|z": "c.$+b|z",
    "c.$+c.$": null,
    "a(b)+b|z+a(b)": null,
    "cx+a(b)": null,
    "c.$+a(b)\n": null,
    "a(b)+off": null,
    "off+": null,
    "follow+a(b)": null,
    "": null,
  };
  for (const [spelling, expected] of Object.entries(examples)) {
    expect(local.parse(spelling)).toBe(expected);
    expect(validate(spelling)).toBe(expected !== null);
  }
});

test("a selection keeps its written order: a member switched on goes last, one switched off leaves the rest in place", () => {
  const toggle = (raw: string, member: (typeof choices.members)[number]) => {
    const selection = global.parse(raw);
    if (selection === null) throw new Error(`unparsed ${raw}`);
    return global.toggle(selection, member);
  };
  expect(toggle("a(b)", "c.$")).toBe("a(b)+c.$");
  expect(toggle("c.$", "a(b)")).toBe("c.$+a(b)");
  expect(global.membersOf(global.parse("a(b)+c.$")!)).toEqual(["a(b)", "c.$"]);
  expect(toggle("b|z+a(b)+c.$", "a(b)")).toBe("b|z+c.$");
  expect(toggle("b|z+c.$", "a(b)")).toBe("b|z+c.$+a(b)");
  expect(toggle("a(b)+c.$", "c.$")).toBe("a(b)");
  expect(toggle("a(b)", "a(b)")).toBe("off");
  expect(toggle("off", "c.$")).toBe("c.$");
});

test("only a member is a member", () => {
  expect(choices.members.every(global.isMember)).toBe(true);
  for (const name of ["off", "follow", "a(b)+c.$", "c", ""])
    expect(global.isMember(name)).toBe(false);
});
