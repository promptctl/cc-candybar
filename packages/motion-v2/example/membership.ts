import {
  createWorld,
  type Outcome,
  type Lifetime,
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

// A queued edit keeps a live target, never a key or storage location.
const savedEdit = () => stage.set(a, 12);
const replacedAt = stage.revision;
const replacement = result(stage.replace(a, sheet));
if (replacement === a || stage.revision !== replacedAt + 1)
  throw Error("replacement lifetime");
const staleAt = stage.revision;
function inactive(target: object, ...attempts: Outcome<unknown>[]) {
  for (const attempt of attempts)
    if (
      attempt.accepted ||
      attempt.target !== target ||
      attempt.revision !== stage.revision ||
      attempt.cause !== "inactive reference"
    )
      throw Error("retired reference accepted");
}
inactive(a, savedEdit());
for (const ref of [a, foreign]) {
  inactive(
    ref,
    stage.read(ref),
    stage.set(ref, 13),
    stage.withdraw(ref),
    stage.replace(ref, sheet),
  );
}
if (
  stage.revision !== staleAt ||
  result(stage.read(replacement)) !== 3 ||
  result(stage.read(b)) !== 3 ||
  result(copy.read(foreign)) !== 3
)
  throw Error("rejected command changed membership");
result(stage.set(replacement, 8));
result(stage.withdraw(b));
const installedAgain = result(stage.install(sheet));
inactive(b, stage.set(b, 0));
if (
  result(stage.read(installedAgain)) !== 3 ||
  result(stage.read(replacement)) !== 8
)
  throw Error("reinstall reused a lifetime");
pending.push(() => result(stage.withdraw(fixture)));
const withdrawal = stage.revision;
inactive(fixture, stage.set(fixture, { width: 9, label: "C" }));
if (stage.revision !== withdrawal + 1) throw Error("edited during retirement");

function noLifetimeControl() {
  // @ts-expect-error Read access does not include withdrawal.
  stage.withdraw(reader);
  // @ts-expect-error The other world cannot replace the selected subject.
  createWorld(elsewhere).replace(replacement, sheet);
}

// Retiring a mixed group one admission at a time needs no value-specific code.
const label = result(stage.install({ id: sheet.id, initial: "caption" }));
const group = [installedAgain, label];
for (const member of group) result(stage.withdraw(member));
inactive(label, stage.read(label));
inactive(installedAgain, stage.read(installedAgain));
const nextMember = result(stage.install(sheet));
const updated = result(
  stage.replace(nextMember, { id: sheet.id, initial: "new" }),
);
if (result(stage.read(updated)) !== "new") throw Error("replacement type");

function releaseOnly(member: Lifetime<typeof scope>) {
  // @ts-expect-error Authority over a lifetime conveys no data reading.
  stage.read(member);
  // @ts-expect-error Authority over a lifetime grants no value writes.
  stage.set(member, 0);
}
