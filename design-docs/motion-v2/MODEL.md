# CandyMotion world model

**Proposed specification for review.** The [core design](CORE.DESIGN.md) fixes the direction. This document proposes the observable rules. [Participation](PARTICIPATION.md) defines each side of the contracts. [Authoring examples](authoring.ts) exercise their types. [Conformance](CONFORMANCE.md) gives predictions a second implementation can check.

## A world as seen by an author

An author gives a world **descriptions**. The world resolves them into **bindings**. A computation consumes bound values and proposes **results**. Only acceptance changes the published simulation result.

Take a metal strip hanging from a spring. Give it geometry, a mechanical representation and mass. Connect the anchors and apply gravity. A presenter reads the accepted pose. When the strip scrapes a stop, the presenter can draw a spray of sparks along the contact tangent.

Change the spray’s intensity or remove the presenter. The strip keeps swinging with the same contact history. Disconnect the spring and the strip falls. Remove the strip while a spring still requires its anchor and the edit fails unless the same edit also resolves the connection.

## Precedents for these choices

| Working precedent | What to carry into CandyMotion |
| --- | --- |
| Houdini builds a rigid object by attaching data to a simpler object. A solver uses the data it recognizes. [Objects, data and solvers](https://www.sidefx.com/docs/houdini/dyno/top10_medium.html) · [Apply Data](https://www.sidefx.com/docs/houdini/nodes/dop/applydata.html) | Start with a subject, attach independent descriptions, and ship useful assemblies as ordinary compositions. Require typed bindings for the data each consumer actually needs. |
| Houdini derives solve order from directed relationships and handles mutual influence as a group. [Solve order](https://www.sidefx.com/docs/houdini/dyno/top10_medium.html#solve-order-and-simultaneous-solving) | Express the direction and time of each required input. Give a simultaneous group to an integration that knows how to solve it. |
| SideFX warns that applying two rigid solvers can advance a body twice. [Multiple Solver](https://www.sidefx.com/docs/houdini/nodes/dop/multisolver.html) | Permit independent motion and damage on one body. Reject duplicate evolution of the same mechanical state at admission. |
| Houdini separates the simulation step, substeps and global time scaling. [DOP Network](https://www.sidefx.com/docs/houdini/nodes/obj/dopnet.html) | Keep the numerical step independent of playback. Add explicit wake requests so a live application can stop polling. |
| Houdini separates [network evaluation from simulation](https://www.sidefx.com/docs/hdk/_h_d_k__data_flow__d_o_p.html). Blender [tracks dependencies of evaluated data](https://developer.blender.org/docs/features/core/depsgraph/). | Resolve values and relationships for the accepted configuration. Reuse unaffected work. A solver consumes physical inputs without evaluating host expressions. |
| Blender defines [attribute domains](https://docs.blender.org/manual/en/5.0/modeling/geometry_nodes/attributes_reference.html) and [captures values](https://docs.blender.org/manual/en/5.0/modeling/geometry_nodes/attribute/capture_attribute.html). Houdini [matches pieces by attribute](https://www.sidefx.com/docs/houdini/nodes/sop/xformpieces.html) and [interpolates from source elements](https://www.sidefx.com/docs/houdini/nodes/sop/attribinterpolate.html). | Carry a typed domain and explicit source correspondence across conversions. Preserve only requested historical values. |
| Unreal distinguishes [finding, claiming and using a slot](https://dev.epicgames.com/documentation/unreal-engine/smart-objects-in-unreal-engine---overview?lang=en-US). | Claims express assignment. An application supplies the selection policy. Contact and attachment depend on actual motion. |
| Unreal separates [layout and paint invalidation](https://dev.epicgames.com/documentation/en-us/unreal-engine/invalidation-in-slate-and-umg-for-unreal-engine) and [render representations](https://dev.epicgames.com/documentation/en-us/unreal-engine/threaded-rendering-in-unreal-engine). | Pick against presented geometry, then resolve the current lifetime before acting. Rebuild drawing resources independently. |
| Houdini turns [impact records into points](https://www.sidefx.com/docs/houdini/nodes/sop/dopimportrecords) and generates [secondary spray](https://www.sidefx.com/docs/houdini/nodes/sop/whitewatersolver.html). | Reuse derived data as effect inputs. A physical transfer requires its own explicit operation. |
| Blender distinguishes [resumable fluid caches](https://docs.blender.org/manual/en/5.3/physics/fluid/type/domain/cache.html). Houdini exposes [frozen geometry](https://www.sidefx.com/docs/houdini/hom/hou/Geometry). | Distinguish borrowing, retaining a result and resuming the computation that produced it. |

For example, construct a vessel by attaching geometry, mechanical properties and a liquid boundary. The same geometry can supply a containment query, surface extraction and display. A fixed tank and a freely moving cup differ in their mechanical attachments. Each author can replace an attachment independently as long as consumers still receive the declared capabilities.

## Which decision belongs where

A fact belongs with the party that can define it from its own inputs. If two consumers need the same decision, express the result once and let both depend on it. A calculation involving several participants belongs with the physical law or numerical method that relates them. A rule true of **every** combination belongs to the world. The application chooses the combination.

| Decision | Who can make it and what changes locally |
| --- | --- |
| Which capabilities exist and how they connect | The author selects descriptions and providers. Changing the spring to a hinge changes the assembly. |
| Meaning of a value or operation | The domain contract defines subject, quantity, frame and valid use. Independent implementations depend on that contract. |
| Which state advances together | The numerical integration declares its state and interval requirements. A supported coupled Salva/Rapier advance can cover liquid and rigid motion together. |
| Magnitude and destination of a transfer | The relevant physical operation determines both sides. Its receiving computations define how to incorporate contributions. Native coupling can do both internally. |
| Which combination is valid and visible | The world resolves membership, requirements, conflicts, timing and acceptance across the complete proposal. |
| Why work remains | Each computation reports its outstanding needs. The world derives the next simulation action. The host implements the requested wake. |
| Why material disappears | A lifetime law, sink, transfer or explicit edit supplies the cause. The world retires the affected bindings on acceptance. |
| What a user sees and can do | A presenter projects observations. The application chooses current bindings, actions and any sequence of edits. |

**Dependencies.** Domain authors define independently reusable value and capability contracts. A domain operation depends on just those values. An integration depends on its native API, the domain contracts and the world participation contracts. The runtime depends on the participation contracts and treats domain values through their declarations. The application supplies the implementations. Presentation depends on observation. An operation can be called on values without constructing a world. No central enumeration of physical domains, feature-specific execution stage or shared mutable registry is required.

`// [LAW:one-way-deps] A new calculation changes the author’s assembly without changing the runtime or existing providers.`

## Description and binding

| Author supplies | Meaning after acceptance | What invalidates a use |
| --- | --- | --- |
| Subject with representations | One addressable lifetime with explicit associations to other subjects | Withdrawal or replacement of that lifetime |
| Property | Value attached to a compatible subject, such as stiffness | Loss of its required subject or capability |
| Geometry | Shape, frame, element domains and supported queries | Missing required query, mapping or compatible pose |
| State | Initial value plus exactly one rule for its evolution, possibly inside a solver | A competing rule over any overlapping subject, quantity and time |
| Relationship | Named roles bound to specific compatible endpoints | Removal or loss of a required endpoint |
| Field | A sample at a point and time, with defined boundary behavior | Missing spatial or time mapping, or a requested operation the field lacks |
| Computation | Declared inputs, evaluation and destinations for results | Unsatisfied input, ambiguous output or unsolvable dependency |
| Observation | A query over an accepted revision or a subscription to accepted occurrences | End of the subscription or retirement of the observed binding |

**Identity.** A description can be reused. Each installation has fresh identities. Within an edit, local references name descriptions being installed together. Successful admission resolves them to world-scoped, lifetime-scoped references. A reference identifies a subject. A binding additionally identifies a supported use of that subject. Editing a value preserves the subject. Replacing a representation ends its own lifetime and requires resolving affected uses. A stale or foreign reference never designates the new occupant of a storage slot.

An application key, view, material, material region, body and relationship have distinct identities. Associations express their cardinality. One body can carry several regions. An unchanged region keeps its identity across a change of body. Subdividing a region gives its children distinct identities and records their origin. A local anchor attached to a particular region can be explicitly remapped with that region. A body-only connection needs a declared new endpoint or disconnection. No choice follows from a UI key. A reference into a packed population follows its designated member across compaction when the author requests individual identity.

**Capabilities.** A requirement names a semantic operation on a subject, its input and result types, the time of its inputs and, where relevant, units, frame and direction of transfer. The author binds it to a provider. A provider may expose more. Two providers that fit require an explicit choice or an explicit operation combining them. Registration order cannot select between them. Domain contracts can be published by an independent author. Sharing the contract suffices for interoperability.

A value in metres still needs a frame. A force also needs its application point in a compatible frame on the intended target. A frame transformation is an explicit mapping with source and destination. A screen location alone cannot exert force. A world checks dynamically supplied identities and endpoint associations at admission. The computation receives the resolved physical values.

**State and cost.** Store the independent variable. A speed reading can be derived from velocity. Native representations can stay native. A population can supply aligned bulk values for a declared selection and interval. Storage order, allocation and native handles are private.

`// [LAW:types-are-the-program] Requirements distinguish compatible units, subjects, instants and operations before live membership is resolved.`

## Geometry and correspondence

An operation can build, select, cut or measure geometry on values alone. The same operation can run on a bound selection. An attribute belongs to a representation and a domain such as a shape, piece, point, face, corner or instance. A selection and its attributes must refer to compatible elements of the same representation. A point shared by two faces can have two distinct corner coordinates. A surface location identifies its face as well as its local position. Changing domain needs an explicit operation such as interpolation, projection or reduction. Array offsets have meaning only within their supplied selection.

A conversion declares which source and result it relates and the direction of each supported query. For a cut, classify a requested sample as inherited with source coordinates or newly exposed without source ink. In the other direction an old attachment location can have zero, one or several surviving matches. Preserve the relevant coordinates, frame and domain through each step. Compose mappings only where their intermediate representations agree. A match by proximity alone supplies no ancestry.

| Required use | Resolution |
| --- | --- |
| Artwork to region | Sample the source at surviving coordinates, clipping to actual coverage. Newly exposed material needs its own appearance rule. |
| Anchor to new body | Rebind a unique survivor. For a missing or shared anchor require a declared choice, replacement or release. Reject a proposed edit that leaves a required endpoint unresolved. |
| Detail driven by a proxy | Bind detailed samples to a declared proxy and its frame. A proxy query alone cannot recover clipped detail. |
| Historical attribute | Capture the requested value and source mapping while valid. Live bindings continue to follow later changes. A retained value conveys no live authority. |

Provide only the correspondence a conversion promises. A measurement that returns an area need not retain a mesh. A required mapping that a provider cannot supply fails at binding. A mapping invalidated during a physical change is resolved along with that change under [acceptance and failure](#the-dependency-rule).

`// [LAW:locality-or-seam] Conversion establishes correspondence once. Each consumer defines the meaning of losing its own endpoint.`

## Assignment and arrival

A target supplies geometry and eligibility inputs. Candidate search and compatibility produce possible pairs. An authored policy chooses among them, declaring how to handle existing claims, ties and surplus. A claim relates a piece and a destination with the declared capacity. Check exclusivity against the final proposed set. A swap can succeed atomically. Two claims for one exclusive slot reject together. Changed geometry can preserve a claim while moving its target. Removing an endpoint requires releasing or replacing affected claims in that edit.

Attraction consumes an assignment and current motion. A change of target supplies new inputs without resetting pose or momentum. Measure approach, clearance and occupied area from actual geometry. A connection requires its own valid endpoints and an explicit operation. Claiming a slot alone proves neither arrival nor attachment. Read surviving choices from accepted claims. Retain additional policy state only when it changes future decisions. Waiting on an unchanged obstruction permits sleep.

## Edits

A persistent world starts empty at simulation time zero. Its observable history is a sequence of accepted revisions. An edit can change configuration, values or membership without advancing time. A numerical interval advances time. Both use the same publication boundary.

1. Resolve the proposed final membership including additions, replacements, redirects and withdrawals. Check every required use against that membership. A required relationship survives only with usable endpoints. A subscription ends when its subject retires. A removable subscription cannot keep the subject alive.
2. Check competing writes and dependencies over that complete result. Two independent assignments to the same value within one edit conflict. Contributions require a declared combination rule. Separately submitted edits are ordered and checked against the world each actually encounters.
3. Prepare affected resources and bindings. Rejection names the proposal, subject, unsatisfied requirement or conflicting declarations, and cause. Release provisional acquisitions. Preserve previous bindings, work, time and observations. No new live reference escapes.
4. On success publish one revision with the resulting bindings, physical facts, occurrences and outstanding work. Release superseded resources once their last accepted use ends. Return the new bindings or a rejection to the submitter.

Unchanged inputs keep their bindings. A changed scalar can invalidate dependent readings without rebuilding the execution plan. A changed connection requires resolving affected dependencies. A failed edit must still permit subsequent edits. Disposal ends outstanding work, connections and access to live state. Each provider frees what it acquired, including on partial installation failure. Detached observations already copied remain values.

**Withdrawal has a scope.** Cancelling a sequence withdraws its pending instructions and subscriptions. An installed spring, accepted impulse or material lifetime is a separate physical fact. To remove a temporary constraint the author submits a disconnection identifying it. A request to remove an entire group must specify that group and leave its surviving dependents valid. Removing a view releases only its view resources.

`// [LAW:parse-dont-validate] The world resolves dynamic requirements across the proposed edit once and returns usable bindings.`

## The dependency rule

A calculation on values needs its inputs. Sampling a curve also takes an explicit instant in its declared time domain. Both can be evaluated directly and in any sampling order. A computation whose next decision depends on past choices declares that state and its supported continuation, including any limitation. A reusable definition may have multiple independent installations. Computations receive resolved inputs without consulting the host. A time-dependent consumer declares its own evaluation needs.

| A computation requests | Supplied value | Consequence |
| --- | --- | --- |
| Accepted input | Value at the start of the interval after edits at that boundary | Available even if another operation will change it |
| Current result | Output of a named computation for this interval | Producer must precede this consumer |
| Contributions | All outputs bound to a receiving rule for this interval | Receiver defines allowed multiplicity, combination and any ordering |
| Simultaneous solution | Several unknowns related by a numerical model | One integration solves the group and exposes its results together |
| Accepted observation | Reading from a published revision | A response can affect only a later revision |

For each current input, follow the declared producer. Reject any remaining cycle with the participating requirements. An explicit previous value must have an initial value. The scheduler cannot insert a delay to make a loop run. If updating two connected bodies requires iteration, their solver owns that iteration. Claims to evolve the same physical quantity conflict even when made through different capabilities or overlapping selections.

For independent producers, any execution order that preserves the declared results is valid. An order-sensitive reduction requires an explicit order from the receiver or assembly. A domain that permits numerical variation states the quantities, bounds, conditions and comparison method. Declaration order and display cadence supply no physical ordering.

**One interval.** Given accepted state at `t`, take the next permitted interval ending at `u`. Resolve its prescribed inputs and contributions. Compute required results, evolve participating state once, then resolve consequences such as connectivity changes and transfers. Check the complete resulting membership and outstanding requirements. Accept time `u` and all results together. A consequence using an evolved result cannot feed back into that same evolution except inside a declared coupled computation. An integration may substep privately. A newly separated body first advances independently in the next interval.

**Failure.** Reject incompatible declarations before execution. A rejected proposal has no published side effects. Providers that may reject after numerical advancement must support staging or recovery of the previous state for that proposal. A non-recoverable native fault stops advancement and reports the last complete revision and cause. Never offer a half-advanced world as live, retry the interval against mutated state or publish the proposed occurrences. Recovery needs a valid continuation or a fresh world. Atomic publication requires no universal per-step deep copy.

`// [LAW:dataflow-not-control-flow] The required value and its time determine ordering. A numerical integration determines its internal algorithm.`

## Transfers and topology

A contribution is input to an evolution rule. A result already integrated by a solver is evidence of what happened. Feeding that evidence back as a contribution would apply it twice.

| Physical case | Required description | Accepted result |
| --- | --- | --- |
| External source or loss | Origin or exit condition, subject, signed amount, unit and instant or interval | One explained change to the simulated total |
| Internal transfer | One quantity, amount and two compatible endpoints | Matching debit and credit or neither |
| Native coupled exchange | Integration, covered states and available exchange observations | One advance, one attributable interaction and no extra impulse |
| Material redistribution | Source regions and destination mapping | New membership and assignments of mass and momentum in one result |

A force acts over an interval. An impulse already represents a change in momentum. The receiver integrates the former and applies the latter once. An internal exchange carries a shared result even when the two receivers use different representations. A read-only field can prescribe wind. Two-way drag additionally requires a receiver for the reaction.

For a cut, determine surviving connectivity, apply [the region correspondence](#geometry-and-correspondence), update the affected mechanical representations and resolve any attachments as one proposed result. Account for external impulses and the resulting linear and angular momentum about a common origin. If a region is subdivided, record lineage and the partition of its quantities. On collection the receiver may start moving as the donor retires. Failure of either side rejects the whole proposed change. The world checks bindings and completeness. The domain model supplies the physics and numerical error contract.

`// [LAW:single-enforcer] One interaction supplies both endpoints or the already integrated result.`

A geometric query can establish an overlap. A contact model can report a contact and relative surface velocity. Only a provider that supplies solved impulse can satisfy an impulse requirement. Missing measurements are unavailable, including pressure or shear that the model cannot establish. Derive slip or abrasion from declared inputs. A scrape can cue drawing independently of a request to shed material.

A physical part in flight retains one integration at a time. A liquid sample can stay in the liquid solve or transfer to a separate representation. Transfer to flight, back into a receiver or out of the domain updates inventory and momentum once at acceptance. A reconstructed free surface, foam and decorative spray can all be derived without claiming material.

## Clock and work

**Proposed timing choice.** A world declares a fixed positive step. Public simulation instants are integer ticks on that grid. Authors can choose a finer grid or explicitly map a duration to a tick. Reject an unrepresentable exact deadline, an input for a past tick or a solver that cannot honor the interval. A solver can report a physical occurrence inside an interval. The world publishes it with that result. An effect that must change the remainder of the same interval belongs inside the numerical computation.

A headless author can request a number of ticks. A host instead supplies monotonic elapsed durations and ordered inputs. Apply the old rate to elapsed time up to a rate change. Accumulate scaled elapsed time with the saved remainder. Consume complete steps and retain the remainder. Pausing suspends time consumption and adds no paused duration. Resume from the same tick and remainder. Edits at the current instant remain possible. A host can spread catch-up over calls while retaining any outstanding elapsed time. Frame loss cannot change the intervals or discard work.

1. Complete and publish the interval ending at a tick before applying edits for that tick. At tick zero start with the initial admission.
2. Process queued inputs and edits for the tick in their declared submission order. Each sees the preceding accepted result. Process still-live due requests in their declared order. Cancellation accepted before dispatch wins. Distinct submissions are distinct requests.
3. An observation response enters a later edit, never the revision being delivered. Queue it after the current dispatch. Drain due edits before leaving the tick. A participant must consume its wake and either make progress, wait on a change or request a later time. Report a repeated, unchanged immediate request as a scheduling error. A future wake cannot be due at the tick currently being serviced.
4. Decide what must happen next from the resulting work. Skip inactive spans only up to the earliest queued input, deadline or requested time. With no intervals required, sleeping through a span changes the clock alone. On a host wake account for elapsed time **before** applying a new live input. Never integrate a newly woken body over time it spent asleep.

Each computation declares zero or more outstanding needs with a cause. On evaluation its new set replaces its previous set. Withdrawal removes its needs. A scheduled input itself counts as due work. At rest a body can be a dependency of future work without demanding advancement.

| Need | World service | Host when this is the only need |
| --- | --- | --- |
| Further evolution | Advance over each required interval with the needed upstream inputs | Request the next step while unpaused |
| Future tick | Keep the deadline until dispatched or withdrawn | Request one wake at the earliest deadline while unpaused |
| Changed input or fact | Reevaluate on a relevant accepted change | No timer |
| No work | Retain installed state | No timer |

An accepted dependency change prompts evaluation even in a sleeping world. A solver decides which bodies are awake. A fading glow can request presentation frames while every body sleeps. A paused host suppresses physical timers but retains physical needs. The host wake is a request to consult the clock and outstanding work again. Early, late, duplicate or cancelled timers cannot deliver a physical operation by themselves.

With step `h`, current tick `n`, deadline `d`, substep remainder `r` and positive rate `s`, the unpaused delay is `max(0, ((d − n) h − r) / s)` after consuming any backlog. Recompute when rate, pause, deadline or current time changes. Inspection reports the same reasons and deadlines that produced this request. A condition that can change purely with time must declare the interval or deadline it needs.

`// [LAW:no-ambient-temporal-coupling] Elapsed durations, simulation deadlines and ordered inputs make timing reproducible without display callbacks.`

## Observation and effects

A value query reads one accepted revision including its time. A subscription to a value yields an initial reading and updates on declared changes. A condition waiting for truth observes the current value first. If false it can wait for the inputs to change. It cannot infer a past occurrence from a current value.

An occurrence stream starts at subscription. Preserve each matching occurrence exactly once per live subscription until delivered or withdrawn. Order by accepted revision, physical instant within that revision, declared producer order for ties and producer-local sequence. Bind an explicit tie order when merging producers whose events must be ordered. Reject ambiguous merges. Preserve equal payloads as distinct identities. A retirement occurrence carries the retired identity and cause as data. Deliver final facts of the retiring revision before ending a subject subscription. Explicit unsubscription cancels outstanding delivery on that subscription. Detached readers never receive new facts.

Observe only accepted data, including for a slow reader between paints. A reader can consume a batch by advancing its own cursor. Borrowed data expires at the end of the declared access period. Retain an independent value before that period ends. Compaction or disposal cannot change the captured result. It cannot consume another reader’s batch or rerun a transfer. A retained cursor requires retaining its unread occurrences or reporting the reader’s loss of continuity explicitly. No passive observer obliges a per-frame history of every value.

Derived measurements such as coverage, slip and connectivity are operations on declared inputs. Expose their selected inputs and results for inspection at evaluation or by an explicit query on available values. A later query cannot invent an uncaptured past value. Reading these results cannot reserve a slot or advance a solver.

Inspection exposes current membership, associations, installed work, changed quantities, causes and pending requests. While delivering a revision, its consequences link to their input or producer and the relevant transfer, withdrawal or occurrence. A recorder can retain that evidence for later queries. An idle world can answer why it needs no step without running one. Historical recording is optional.

### Layout and displayed input

A layout adapter supplies a coherent fitted revision from RichJS, committed DOM or React layout, or direct artwork. Reactive adapters supply current readings or individual occurrences. An optional MobX binding can provide a reading without imposing that dependency on direct authors. Include unanimated placements, clipping, source spans, shaped clusters and their local coverage for the operations requested. A cluster may cover several characters or have several shapes. Wrapping, wide characters, joins and spacing come from the fit. Font outlines, string offsets and occupied terminal cells are different domains. Preserve an admission through reorder. Removal followed by insertion creates a fresh admission even under the same key.

Pending or failed input supplies no partial replacement. A previous accepted fit can remain visible while valid. Report failure to the host. Retiring a binding immediately ends its action eligibility. A live color update can change paint alone. A refit can change a destination. Reshaping physical material requires a separate accepted edit. A presenter can vary seeded lettering, reveal direction and duration using presentation time. Capture departing ink before replacing the live source.

1. The presenting view associates the completed frame with its camera, clipping, depth, displayed coverage and target admissions. Pick the frontmost target under the frame’s clipping, depth and hit rules. Holes and pass-through decorations expose what was behind them. Preserve that selection even if its action subsequently becomes unavailable.
2. The host tracks each gesture and pointer capture independently. Distinguish click, drag, release and cancellation. A drag may request a grip using a mapped material location resolved against current accepted geometry. A surviving anchor can follow a refit. End capture on cancellation or view loss. Withdraw a gesture’s temporary grip through its explicit disconnection rule.
3. At dispatch check current eligibility for that admission and view. A retired view, invalidated output or ended admission invalidates its old hits, even after recovery. Resolve that admission’s current action once. Reject an obsolete or unmappable hit without redirecting it to a replacement or a newly exposed surface. Keyboard and accessible activation use the same current binding without a pointer. A failed external effect is reported to the host and cannot undo a physical result or trigger automatic replay.

### Views and resources

A view reads an accepted result and can prepare independent drawing data. Keep surface shape, depth and normals separate from authored roughness, emission, transmission and absorption. A renderer chooses how to batch instances, approximate lights, draw shadows, and render reflection, scattering and refraction. Declare what the technique can deliver, including limitations on internal reflection and caustics. Report unavailable requested effects. Drawing data can be shared where compatible. Schedule presentation work per affected view and combine requests for the same opportunity. An embedding host supplies its actual presentation opportunity, including a visible native panel backed by a hidden document.

A loaded library or device may serve multiple worlds or views. Share initialization among concurrent users of that resource. A failed initialization reports its cause, releases partial acquisitions and permits retry. Load optional fluid and graphics dependencies on demand. Native integrations own native storage and handle validity. A view owns its output, frame and input registration. Keep shared resources through their last in-flight use. Disposing one world leaves other users of the library intact. On device loss invalidate dependent representations, stop hit delivery there and rebuild from valid inputs before accepting new hits. Repainting must not duplicate an occurrence or restore a retired action.

`// [LAW:effects-at-boundaries] The observer sees a complete result before a host can act on it.`

### Sparks and glow

A presenter can start an effect from an authored cue or an accepted occurrence. Sample the [appearance curve](CORE.DESIGN.md#heat-as-a-visual-effect) at elapsed presentation time, including while the world sleeps. A pure visual burst needs no world edit or energy input. Drawing it twice must not duplicate a physical event. When the last effect ends the presenter stops requesting frames on its behalf.

For a fragment that must bounce or be collected, use a physical particle and observe its motion. Fading the glow leaves its membership and trajectory alone. Withdrawal of a view releases its effects. These visual effects contribute no physical work or checkpoint state.

## Continuation

A recording supports inspection or playback. A drawing cache supports redraw. A checkpoint resumes evolution. Optional history groups accepted changes into undo boundaries within a declared retention budget. To omit an earlier edit, restore a compatible preceding checkpoint and reapply subsequent inputs in order, reporting any now-invalid targets. Invalidate dependent future results on that branch. Never infer an operation history from visible frames.

Ask for a guarantee before capture. **Exact** means the same logical identities, accepted physical values, occurrences in order and outstanding work under the same declared environment and future simulation inputs. **Numerical agreement** identifies compared quantities, error bounds and the supported conditions in advance. Discrete outcomes and ordering must still agree unless a different requested contract explicitly defines those differences. An unavailable guarantee is a refusal identifying the limiting participant. Matching visible positions alone supplies neither guarantee.

| Contributor | Information required at the accepted boundary |
| --- | --- |
| World | Configuration, associations, logical identities, lifetime distinctions, revision and ordering information |
| Clock | Tick, step, accumulated time including any backlog, playback and pause state |
| Execution | Scheduled inputs, requests, waits, dependencies, outstanding physical observations and delivery positions |
| Computations | State including retained assignments, causal history, random sequences, numerical configuration, native relationships and solver continuation data |
| Assembly | Compatible definitions and versions needed to interpret the saved data and bind computations again |

Restore as a new world, with a mapping from saved identities to fresh live bindings. Validate the whole continuation before exposing it. Keep branches independent. A saved simulation subscription can retain unread occurrences. A new external subscriber starts afresh. Host callbacks, timers, view resources and application effects stay outside. Recompute host requests on reconnect. Undo or replay can select a saved branch without replaying external effects. Optional sequencing with scheduled simulation consequences must supply those consequences and continuation like any computation. Its absence imposes no checkpoint fields on physics.

## Boundaries to measure

A conforming design must admit a persistent plan, local value invalidation, independent bulk selections and native advancement without per-element JavaScript objects or an unconditional whole-world snapshot. With unchanged membership, measure affected computations, native calls, copied bytes and allocations for an input change and for another camera. Double the population size and compare the same simulation with glow enabled, disabled and headless. Measure initialization, steady execution, submission, output copy, input latency and visible cadence separately. Compare interrupted and resumed runs and check disposal in both orders. The effect must add zero per-particle simulation storage, physical evaluations or physical wakes. Measure idle scheduling by recording host requests and evaluations during a controlled quiet interval. The required idle counts are zero. Report the workload and observed costs before choosing storage optimizations. A performance finding alone cannot change observable semantics.
