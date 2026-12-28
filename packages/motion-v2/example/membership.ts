import {
  createWorld,
  type Outcome,
  type Reading,
  type Reference,
} from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

const scope = Symbol("stage"),
  elsewhere = Symbol("other");
const stage = createWorld(scope),
  copy = createWorld(scope);
const sheet = { id: Symbol("sheet"), initial: 3 };
const a = result(stage.install(sheet));
const b = result(stage.install(sheet));
const foreign = result(copy.install(sheet));
result(stage.set(a, 5));
if (
  a === b ||
  result(stage.read(a)) !== 5 ||
  result(stage.read(b)) !== 3 ||
  result(copy.read(foreign)) !== 3 ||
  stage.revision !== 3 ||
  copy.revision !== 1
)
  throw Error("shared membership");

const before = stage.revision;
for (const attempt of [stage.read(foreign), stage.set(foreign, 11)]) {
  if (
    attempt.accepted ||
    attempt.target !== foreign ||
    attempt.revision !== before ||
    attempt.cause !== "inactive reference"
  )
    throw Error("unidentified foreign command");
}
if (
  stage.revision !== before ||
  result(stage.read(a)) !== 5 ||
  result(copy.read(foreign)) !== 3
)
  throw Error("foreign edit");

const initial = { width: 3 };
const panel = result(
  stage.install({ id: sheet.id, initial }, (p) => ({ ...p })),
);
initial.width = 0;
const seen = result(stage.read(panel));
if (seen.width !== 3) throw Error("aliased input");
seen.width = 99;
if (result(stage.read(panel)).width !== 3) throw Error("aliased read");
const next = { width: 4 };
result(stage.set(panel, next));
next.width = 2;
if (result(stage.read(panel)).width !== 4) throw Error("aliased replacement");

function rejected() {
  // @ts-expect-error Reusable description is not a live reference.
  stage.read(sheet);
  // @ts-expect-error Only the admitting scope can use this reference.
  createWorld(elsewhere).set(a, 8);
  // @ts-expect-error A writer for numbers cannot be widened to accept text.
  const widened: Reference<typeof scope, number | string> = a;
  // @ts-expect-error The selected admission requires a number.
  stage.set(a, "5");
  // @ts-expect-error Structured inputs need their author's retention policy.
  stage.install({ id: sheet.id, initial });
  // @ts-expect-error A rejected result has no usable reference.
  stage.read(stage.install(sheet).result);
}

function retain(this: void, dimensions: { width: number }) {
  if (this !== undefined) throw Error("capture received private storage");
  return { ...dimensions };
}
const saved = result(
  stage.install({ id: sheet.id, initial: { width: 2 } }, retain),
);
result(stage.set(saved, { width: 6 }));
if (result(stage.read(saved)).width !== 6) throw Error("capture");

const pending: Array<() => void> = [];
const fixture = result(
  stage.install(
    { id: sheet.id, initial: { width: 1, label: "A" } },
    (value) => {
      pending.shift()?.();
      return { ...value };
    },
  ),
);
const reader: Reading<typeof scope, { width: number }> = fixture;
const at = stage.revision;
pending.push(() => result(stage.set(fixture, { width: 2, label: "B" })));
const previously = stage.read(reader);
const currently = stage.read(reader);
if (
  previously.revision !== at ||
  result(previously).width !== 1 ||
  currently.revision !== at + 1 ||
  result(currently).width !== 2
)
  throw Error("read crossed revisions");

function readOnly() {
  // @ts-expect-error Reading a width grants no right to replace the fixture.
  stage.set(reader, { width: 6 });
  // @ts-expect-error A spread of a live handle is not a live admission.
  stage.read({ ...fixture });
}
