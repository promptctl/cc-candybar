# Schema design for `@promptctl/motion`

These experiments concern the existing package. Use their failure cases to challenge the [CandyMotion v2 design](../motion-v2/README.md). Define v2 contracts in its own namespace without importing these types.

The experiments below used `2b7eb5198`. For the implemented API, see [changing a moving stop’s speed](../../packages/motion/README.md#change-a-moving-stops-speed) and [adjusting contact](../../packages/motion/README.md#push-through-a-row-of-jobs). Liquid and air remain proposals.

## Applying the design to a new behavior

- Put the input on the behavior that consumes it. `hold("gate", { speed })` associates a value or reading with its target and owner in one expression. The [setting schema](../../packages/motion/src/values.ts) supplies both the TypeScript input and the runtime bounds. Use the checked output in the solver. A change to speed leaves the current destination intact.
- Use a reading for a current value and a stream for separate occurrences. A kick takes `Stream<Impulse>`. The producer assigns units with `impulse(x, y)`. Each registration contributes, even when two producers emit identical impulses.
- Keep definitions reusable. Each [world](../../packages/motion/src/groups.ts) samples a shared reading once and checks the resulting settings and choices together. Two selectors driven by the same reading can hand off a drive. A failed choice retains the previous owners and values. Separate readings remain independent, even within `world.batch`.
- Distinguish settings from material identity. Friction and restitution can change independently on an existing surface. Changing the density or cuts of a live sheet would redefine the material and requires a physical operation of its own.

## Original design experiments

**Recommendation.** Use Zod Mini to define the values that enter motion. Give relationships equally precise types. A single declaration of an input should tell TypeScript which sources can connect, tell the resolver how many owners to admit, and determine what the receiving code can safely read.

Two examples show why relationships matter as much as values.

- Drag acts at the point where we sampled relative velocity. Today the proposed callback can return a different point.
- A change to lettering can stand alone. Today the proposed type requires the author to ask for an assembly to get a scramble.

The first signature gives the contributor a decision someone else has already made. The second withholds a decision the author needs. A third test applies when either changes in a running world. **Can a legal edit preserve every relationship it leaves alone?**

[Package][pkg] refers to the implementation at `2b7eb5198`. [Draft][draft] refers to the proposed API at the same revision. **Checked** identifies an isolated result. Everything else is a proposal.

| Question | Where the answer belongs |
| --- | --- |
| Is this a valid value of the declared kind? | A Zod schema at the input boundary |
| Can this source supply that property on that control? | The capabilities of the composed behaviors, projected into TypeScript and consulted at runtime |
| Can these claims coexist right now? | The world's resolver, with the current owners and lifetimes |
| Which facts can the recipient rely on? | The accepted representation, with checked values and bound endpoints |

A proposed edit can be invalid. Only the resolver can turn it into a live relationship. This distinction lets callers ask for a change without ever exposing a partially valid world.

## 1. Put the point of application in the relationship

The [draft drag API][drag] requires every load to carry a point. This passes its type check.

```ts
const misplaced: Response<Patch, Gas, Load> = (patch, gas) => ({
  ...drag(patch, gas),
  at: [0, 0]
})
```

For an off-centre patch, moving that force to the origin can change the torque. Validating both coordinates still permits the mistake. Branding both points as world coordinates still permits it.

**Proposed.** Give the law exactly the two outputs it determines. The sampled pair retains the application point, body and gas interpolation weights. Keep load construction private to the pair. Its essential step is small.

```ts
type DragResult = Readonly<{ force: Vec; slope: number; at?: never }>
type DragLaw = Response<Readonly<Patch>, Readonly<Gas>, DragResult>

function resolveDrag(a: Patch, b: Gas, law: DragLaw): Load {
  const [x, y] = a.point
  const { force, slope } = law(a, b)
  return { at: [x, y], force, slope }
}
```

**Checked.** TypeScript rejects both an inline `at` and a previously constructed `Load` returned by the new law. Simply dropping `at` from the result type lets the stored object through structural typing. I also passed a JavaScript callback that returned a different `at` and mutated the input point. Capturing coordinates before calling the law preserved the original application point in the result. This establishes only that property. It makes no claim about the force calculation or the paired reaction.

Keep `at` on the internal load. Keep a point argument on a user-directed impulse. In one operation the point is established by sampling. In the other, choosing it is the purpose of the call.

The same distinction determines the shape of a new exchange. A conduction law returns a signed heat rate and slope. The contact owns the two surfaces and the sign convention. A transfer of material needs its own result carrying the quantities that move together. Giving each law access to arbitrary ledger destinations would reopen the original hole. **Untested** beyond the drag signature.

## 2. Give validated values a useful lifetime

The [package][browser] accepts `impulse(key, point: Vec, impulse: Vec)`. Both calls below compile. Both pairs pass the [numerical checks][dynamics]. Whether they hit a moving piece depends on the fit.

```ts
const uvPair: Vec = [0.25, 0.75]
const amount: Vec = [0.03, 0.06]
current.impulse("tokens", uvPair, amount)
current.impulse("tokens", amount, uvPair)
```

**Proposed.** Parse at the point where meaning is known. Carry that meaning all the way to the operation that needs it.

```ts
import * as z from "zod/mini"

const uv = z.number().check(z.gte(0), z.lt(1))
const Point = z.readonly(z.tuple([uv, uv])).brand<"ControlPoint">()
const Impulse = z.readonly(z.tuple([z.number(), z.number()])).brand<"NewtonSeconds">()
type Point = z.output<typeof Point>
type Impulse = z.output<typeof Impulse>

const hit = Point.parse(uvPair)
const push = Impulse.parse(amount)
typed.impulse("tokens", hit, push)
// @ts-expect-error An impulse cannot supply a local point
typed.impulse("tokens", push, hit)
```

Public constructors can hide the parser. The signature at the receiving end must still require the distinct outputs. A fallback overload taking two `Vec` arguments would accept the original mistake again.

Apply the same principle to [material settings][rules]. Sheet density is in kg/m². Gas density is in kg/m³. Each accepts a positive number. The ordered cuts constraint applies to a collection as a whole, so give the **checked sequence** a type and keep its elements immutable.

```ts
const Areal = z.number().check(z.positive()).brand<"KgPerSquareMetre">()
const Volume = z.number().check(z.positive()).brand<"KgPerCubicMetre">()
const Cuts = z.readonly(z.array(z.number().check(z.gt(0), z.lt(1)))
  .check(z.refine(xs => xs.every((x, i) => i === 0 || xs[i - 1]! < x))))
  .brand<"OrderedCuts">()
const Sheet = z.readonly(z.object({ density: Areal, cuts: Cuts }))
```

**Checked limitation.** A parsed gas density cannot fill the density field of `z.output<typeof Sheet>`. Yet `Areal.parse(Volume.parse(1.225))` succeeds. [Brands are static][brands]. Once someone deliberately reinterprets a raw number, its original unit is gone. Keep [input types][infer] at authoring boundaries and output types between systems. Require a meaningful conversion, such as multiplying volumetric density by thickness, where units actually change.

A valid `Sheet` can still be an illegal replacement for a live support. The [existing lifetime check][dynamics] has the information needed to decide that. Putting it into a Zod refinement would make the meaning of the same value vary with the current world.

## 3. Derive the legal connections

For each receiving property, declare the value schema, how values arrive and how many sources may be installed. Those are independent decisions. A stream may have one exclusive producer. A reading may participate in a reduction with other readings.

Here is what two contributors would declare, showing only the inputs relevant to the example. `panel` uses their declarations directly. Adding a vessel to a control brings its fill input along.

```ts
const Fill = z.number().check(z.gte(0), z.lte(1)).brand<"FillFraction">()
const solid = {
  inputs: [{ name: "kick", via: "stream", count: "many", value: Impulse }]
} as const satisfies Behavior
const vessel = {
  inputs: [{ name: "fill", via: "reading", count: "one", value: Fill }]
} as const satisfies Behavior

const panel = {
  tokens: [solid, vessel],
  cost: [solid]
} as const
```

A *port* is a named input on a control. `one` requires a single source while active. `many` permits zero or more registrations and preserves their multiplicity. A future optional exclusive input would permit zero or one. A reduction over several readings would need to specify how to combine them.

The important part is the correlation. Three independent unions for the key, property and source produce their Cartesian product. Instead, choose a key, choose one of **its** properties, then derive the source type from **that** declaration.

```ts
type Key = keyof typeof panel
type Inputs<K extends Key> = (typeof panel)[K][number]["inputs"][number]
type Connect = {
  [K in Key]: { key: K } & Binding<Inputs<K>>
}[Key]

const valid: Connect = { key: "tokens", port: "fill", source: fraction }
// @ts-expect-error This cost control has no fill input
const missing: Connect = { key: "cost", port: "fill", source: fraction }
// @ts-expect-error The input requires a reading
const incompatible: Connect = { key: "tokens", port: "fill", source: shots }
```

**Checked.** I enumerated the legal connections independently, then compared both the compiler and a small runtime resolver with those expectations. Both agreed on all eight combinations.

| Target | `Reading<number>` | `Stream<Vec>` |
| --- | --- | --- |
| `tokens.fill` | Accepted | Rejected |
| `tokens.kick` | Rejected | Accepted |
| `cost.fill` | Rejected | Rejected |
| `cost.kick` | Rejected | Accepted |

**Then I changed only `cost: [solid]` to `cost: [solid, vessel]`.** The compiler and resolver admitted exactly one more connection, `cost.fill` from a numeric reading. Nothing in the connection types or resolver changed. This is the most useful evidence for deriving the legal combinations.

The runtime probe looked up the target's declared input, matched the source's delivery mode and parsed a supplied value. With zero, one or two registrations for each input, it accepted exactly the three of nine combinations with one fill owner. It also rejected an out-of-range fill and a nonfinite impulse. It used known source descriptors. It did not implement live subscriptions.

<details>
<summary>How the same declaration determines the author and receiver types</summary>

```ts
type Port = Readonly<{
  name: string
  via: "reading" | "stream"
  count: "one" | "many"
  value: z.ZodMiniType
}>
type Behavior = { readonly inputs: readonly Port[] }
type Source<P extends Port, V> = P["via"] extends "reading" ? Reading<V> : Stream<V>
type Binding<P extends Port> = P extends Port
  ? { port: P["name"]; source: Source<P, z.input<P["value"]>> }
  : never

type Installed<P extends Port> = {
  readonly [Q in P as Q["name"]]: Q["count"] extends "one"
    ? Source<Q, z.output<Q["value"]>>
    : readonly Source<Q, z.output<Q["value"]>>[]
}
```

An author can supply a plain `Reading<number>`. A receiver of an installed fill input sees a single `Reading<FillFraction>`, where `FillFraction` means the output of `Fill`. A receiver of kicks sees a collection of checked streams. `Binding` distributes over the available inputs so each keeps its own source type. `Installed` uses cardinality to select a single source or a collection. The compiler rejects an array of fill owners and an unchecked reading in the installed position.

**Still required at runtime.** The adapter must parse each new reading or occurrence before making it observable. Checking one call to `get()` and casting the original reading would let its next invalid value through. Cache the last accepted value. On an invalid update, report the source, key, property and failing path. Admit a later valid value even if it equals the last accepted one. A rejected occurrence contributes nothing. Two equal accepted occurrences remain two.

</details>

**Still a design choice.** Use the static projection when a caller knows the composition. Keep `use` and `select` open to behaviors selected later. A key that acquires a vessel at runtime must be able to acquire fill too. Resolve against the candidate behaviors in that case. For a given key, two declarations of the same input name require an explicit shared identity or a conflict. Merging their types into a union could silently widen the input.

## 4. Separate a well-formed link from a live one

The [draft][draft] accepts `frame.velocity(flow, point)` for an `Air` definition that was never installed in the frame's world. A valid definition says what can be installed. A query needs an installed instance.

**Proposed.** Have installation issue an opaque reference for that instance. The same reusable definition can yield two independent references. Key the relationship to the receiving world, the specific installation and its lifetime. A retained frame must also be valid for the requested sample.

```ts
declare const scope: unique symbol
type Local<W> = { readonly [scope]: (world: W) => W }
type Medium<W> = Local<W> & { readonly kind: "air" }
type Sample<W> = Local<W> & {
  velocity: (air: Medium<W>, at: Vec) => Vec
}
```

**Checked limitation.** With two distinct `unique symbol` types, TypeScript rejects querying one world's sample with the other's medium. Two instances carrying the same static scope type still compile. The signature above illustrates the boundary. I would keep any scope parameter internal unless real call sites can infer it naturally. Validate membership and lifetime at use even when the types line up.

A rule that names a placement can legitimately wait for that placement. A one-shot operation addressed to a retired instance cannot silently reconnect to its replacement. Keep those two references distinct. The former expresses intent by key. The latter grants access to one particular binding.

## 5. Make legal handoffs expressible

Two individually well-typed fill sources can still compete. Conversely, replacing the sole source requires both a release and a claim. A check after each instruction would reject one ordering for a missing owner and the other for a duplicate.

**Proposed.** Model a change of ownership as one replacement of the affected relationship. Use the [existing group resolver][groups] for a single group. If several independent groups must exchange claims, give that operation a common candidate and check cardinality on its final set. [`world.batch`][batch] shares a timestamp. It provides no rollback for effects that have already run.

| Situation | What the resolver should preserve |
| --- | --- |
| Two installations of the same source claim one exclusive input | Count owners by registration. Sharing a source object cannot hide a conflict. |
| The old owner releases and the new owner claims in one change | Admit either ordering. Publish exactly one owner. |
| An unrelated kick arrives during preparation | Preserve the kick and apply the still-valid change to current state. |
| Another owner won the same input, or a key was removed and reused | Reject the stale replacement. Preserve the winner. |
| An inactive key is awaiting placement | Retain its declared claims. Resolve its live endpoints only when available. |

A delayed proposal needs only the identities and versions of the relationships it relied on. A whole-world revision check would turn unrelated motion into a conflict. Recheck affected claims against the latest installation. Preserve event order and multiplicity. A rejected proposal must have no observable effect. This requires separating preparation from publication. Zod cannot provide atomicity or recover from a failure inside an external call.

**Evidence boundary.** The [package tests][tests] already exercise conflicting claims and reentrant replacement within the current group mechanism. Cross-group handoff and selective revalidation are proposals. Introduce them only where a single group cannot express a real ownership transfer.

## 6. Test for legal states the schema accidentally excludes

The [draft's `Changes` union][draft] admits an ink effect inside `assemble`. It rejects `const letters: Changes = scramble()`. It also has one policy for the whole selection. A caller who wants to scramble `tokens` while `cost` exits has no direct expression for that combination.

**Proposed extension.** Use a union for mutually exclusive choices within one property. Use independent properties for choices that can coexist. Derive eligible keys from the host. Keep the trigger on its own exit and entrance.

```ts
type Enter = Omit<Arrival, "ink"> & { readonly ink?: never }
type Transition = "instant" | Breakup | Enter |
  (Omit<Chain, "enter"> & { enter: Enter })
type Policy = Readonly<{ transition?: Transition; ink?: Ink | "instant" }>
type Policies<K extends string> = Readonly<{
  defaults?: Policy
  byKey?: Readonly<Partial<Record<K, Policy>>>
}>

const changes: Policies<"tokens" | "cost"> = {
  byKey: {
    tokens: { ink: scramble() },
    cost: { transition: shatterExit }
  }
}
```

Resolve each property separately. Omission inherits that property. An explicit `"instant"` suppresses an inherited effect. If an author uses the draft's `assemble({ supply, ink })` convenience, normalize its ink into the same property. Reject two explicit writers at the same scope. Otherwise a convenience method becomes a second way to own lettering.

**Checked.** Standalone ink, independent keyed choices, and a chain plus ink compile. A second embedded ink, an unknown trigger and an unknown literal key fail. **Speculative.** This proves a useful shape for declarations. It does not establish how a shared departure should coordinate several per-key triggers. A group trigger must retain the identity of that group. Splitting it into independent per-key chains could change when assembly begins.

## 7. What Zod earns

Zod pays for itself when one declaration drives author input, parsing, downstream types and diagnostics. The relationship design still works with handwritten parsers. The case for Zod weakens wherever we would maintain a matching TypeScript interface, a separate validator and a separate list of valid connections.

**Measured in isolation.** I bundled seven exported parsing functions for the point, impulse, fill fraction, two densities, cut sequence and sheet above. Both APIs passed the same 18 positive and 28 negative inputs. The sheet retained an immutable copy of its cut sequence after mutation of the caller's array.

| Import in the isolated build | Minified bytes | Gzip bytes |
| --- | ---: | ---: |
| `import * as z from "zod/mini"` | 18,615 | 6,269 |
| `import * as z from "zod"` | 76,423 | 23,138 |
| `import { z } from "zod/mini"` | 427,952 | 85,123 |
| `import { z } from "zod"` | 454,495 | 92,706 |

The two larger builds retained substantially more locale code in the esbuild metafile. The experiment used Zod 4.6.7, esbuild 0.28.2, browser ESM, ES2022, minification, no legal comments and gzip level 9. These are standalone sizes. The incremental cost in Candybar, parse throughput and editor inference cost remain unmeasured.

**I recommend Zod Mini with namespace imports behind the package API.** Parse settings and externally supplied changes at admission. Keep resolved references and validated values between calls. A drag evaluation needs direct access to its sampled arguments. Rebuilding schemas or parsing every intermediate vector there would buy no additional evidence about ownership.

## What would make this design convincing

- **Safety.** A contributor cannot redirect sampled drag. A wrong unit, source kind or target fails at the earliest boundary that can know the difference. A stale instance cannot affect its successor.
- **Coverage.** For a finite declaration, compare the compiler and dynamic resolver against an independently enumerated set of legal connections. Include both positive and negative cases. The eight-case probe used fixed source descriptors. The next proof needs real readings and streams, including a failing update followed by recovery.
- **Continuity.** A legal change preserves unrelated work. A refused change leaves the next observable result unchanged. Verify both under reentrant replacement.
- **Extensibility.** Add a new physical contributor through capabilities already present. It should require no edits to existing material definitions or central list of material pairs. Adding a genuinely new quantity may require a new relationship and result type.
- **Cost.** Check the packed consumer, declaration files and representative update path. If a mapped type makes dynamic authoring impractical, retain the runtime rule and narrow the static projection to facts available at the call site.

The most important test is the next relationship. Can its author declare what it needs, receive only compatible inputs, and return a result that can reach only the intended participants?

<details>
<summary>Evidence and TypeScript context for the examples</summary>

The snippets use TypeScript 5.9.3 in strict mode with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. The package probes used the actual `World`, `Reading`, `Stream` and `Vec` definitions. The draft probes used the TypeScript blocks from [production-api.md][draft]. The following declarations supply context for reading the TypeScript blocks here together. The new signatures are type experiments. They do not install new package behavior.

```ts
import type { World, Reading, Stream, Vec } from "@promptctl/motion"
declare const current: World<"tokens">
declare const typed: { impulse(key: "tokens", at: Point, amount: Impulse): void }
declare const fraction: Reading<number>, shots: Stream<Vec>

type Patch = { point: Vec; velocityAtPoint: Vec; projected: number; drag: number }
type Gas = { velocity: Vec; density: number }
type Load = { at: Vec; force: Vec; slope: number }
type Response<A, B, T> = (a: A, b: B) => T
declare const drag: Response<Patch, Gas, Load>

type Ink = { kind: "scramble" }
type Breakup = { kind: "shatter"; front: "left-to-right" | "right-to-left"; speed: number }
type Arrival = { kind: "assemble"; supply: "new" | "recover"; ink?: Ink }
type Trigger = "firstOpening" | "lastBreak" | "cold"
type Chain = { kind: "chain"; exit: Breakup; at: Trigger; enter: Arrival }
declare const shatterExit: Breakup
declare function scramble(): Ink
```

</details>

[pkg]: https://github.com/promptctl/cc-candybar/tree/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion
[draft]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/design-docs/motion/production-api.md#check-the-examples
[drag]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/design-docs/motion/production-api.md#contributing-a-physical-relationship
[browser]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion/src/browser.ts
[dynamics]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion/src/dynamics.ts
[rules]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion/src/rules.ts
[groups]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion/src/groups.ts
[batch]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/packages/motion/src/time.ts
[tests]: https://github.com/promptctl/cc-candybar/blob/2b7eb5198f27ed27d424f85dcb5f457a94da3943/test/unit/motion-inputs.test.ts
[brands]: https://zod.dev/api#branded-types
[infer]: https://zod.dev/basics#inferring-types
