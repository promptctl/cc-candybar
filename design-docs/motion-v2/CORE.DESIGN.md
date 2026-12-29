# CandyMotion v2 core design

**Approved.** This document sets the architectural direction for new CandyMotion work. The recommendations below record the design and its rationale. The [implementation boundary and migration order](README.md) apply throughout. Specify the contracts first, build the systems and components in an isolated namespace, then migrate capabilities. Neither motion codebase may import the other.

CandyMotion is a **data-driven TypeScript framework for composing geometry, physical motion and presentation in live applications.** The [world model](MODEL.md) proposes the specific contracts for review.

The central idea is that a world contains physical objects, properties, geometry, relationships, fields and operations. Solvers advance those representations through time. Authors construct behavior by composing those things.

A cup, a button, a burning piece of paper, a mechanical arm and a shattered status line can all be constructed from that vocabulary.

The framework doesn't need to understand any of those particular applications.

Start with an author's data. A fitted label can be partitioned and inspected without a world. Its regions can supply a physical approximation, artwork and pickable surfaces. Each representation serves its own consumers. The operation that changes representation establishes how the result corresponds to its source.

There are three aspects of Houdini's architecture I would adopt almost wholesale, and three I would deliberately change.

| Adopt from Houdini | Adapt for CandyMotion |
|---|---|
| Data, relationships and operations as the fundamental building blocks. | Statically typed capabilities and relationships in place of arbitrary named attributes wherever possible. |
| Independent solvers that can participate in a shared simulation. | Persistent, incrementally editable simulations suitable for live applications. |
| High-level functionality constructed through composition of lower-level functionality. | An event-driven runtime that can become completely idle without sacrificing simulation state. |

I would also borrow Blender's separation of reusable computational operations from their execution environments, and Unreal's distinction between application features and engine facilities.

The result would look something like this.

---

# 1. The architecture

```text
                         Application
              React · RichJS · DOM · Headless
                              │
                              ▼
                    Motion Authoring
         Shatter · Assemble · Follow · Grab · Pour
                              │
                              ▼
                   Simulation Description
       Objects · Geometry · Properties · Relationships
              Fields · Sources · Operations
                              │
                              ▼
                    Simulation Runtime
       Identity · Composition · Time · Execution
            Transactions · History · Activity
                              │
                  ┌───────────┴───────────┐
                  ▼                       ▼
          Domain Operations          Physical Solvers
          Geometry                   Rapier
          Material models            Salva
          Forces                     Particle integration
          Momentum exchange          Field simulation
          Constraint creation        Elasticity
                  │                       │
                  └───────────┬───────────┘
                              ▼
                     Simulation State
                              │
               ┌──────────────┼──────────────┐
               ▼              ▼              ▼
          Presentation    Observation    Interaction
```

This diagram traces one use of a world. Geometry operations also run on supplied values before installation, on inputs resolved for a simulation, or on accepted observations after a step. A view may project that data at its own cadence. Host input returns through an explicit edit. Section 7 describes source dependencies.

The most important architectural decision is establishing a shared **simulation representation**. That representation is what independently developed functionality can compose through.

`// [LAW:composability] Independently useful operations share the vocabulary of the physical domain.`

---

# 2. The fundamental concepts

Before identifying specific physical systems, I would establish the following architectural concepts.

These are the kinds of things CandyMotion understands.

| Concept | Definition | Examples |
|---|---|---|
| **World** | An independent environment in which physical state evolves. | A status line, dashboard, interactive surface. |
| **Object** | An independently identifiable participant in a simulation. | A rigid body, particle population, fluid volume. |
| **Geometry** | A spatial representation of something. | Polygon, mesh, point cloud, surface, collision shape. |
| **Property** | A value associated with a declared domain. | Spring stiffness, face friction, corner artwork coordinate. |
| **State** | A quantity that evolves through simulation. | Position, velocity, accumulated damage. |
| **Relationship** | An association between compatible endpoints. | Joint, bond, destination claim. |
| **Field** | A quantity defined over a spatial domain. | Air velocity, pressure. |
| **Source** | A prescribed contribution to a simulation. | External force, inflow, particle emitter. |
| **Sink** | A prescribed means of removing a physical quantity or material. | Drain, outlet, absorption. |
| **Operation** | A reusable computation over defined inputs. | Diffusion, attraction, geometry cutting, sampling. |
| **Solver** | A computation that advances physical state according to a numerical model. | Rigid-body solver, liquid solver, particle integrator. |
| **Observation** | A fact obtained from the simulation. | Contact impulse, broken bond, displacement. |
| **Composition** | A reusable arrangement of the preceding concepts. | Grip, vessel, shatter, welding, assembly. |

These concepts have different reasons to exist.

An operation doesn't need to have identity. A property doesn't need a lifecycle. A relationship needn't execute every frame. A composition doesn't automatically require a solver.

This is the first way I would prevent the architecture from accumulating unnecessary systems.

`// [LAW:decomposition] The architectural distinctions follow differences in domain behavior.`

## 2.1. What is a system?

I would use **system** primarily as an informal term for a coherent body of functionality.

I would give the actual software constructs more precise names.

For example:

| Informal system name | What it actually consists of |
|---|---|
| Rigid-body system | Rapier solver, body representations, constraints and an integration with the world. |
| Particle system | Particle storage, emission operations, forces and integration. |
| Fracture system | Geometry operations, material failure models, bonds and topology changes. |
| Rendering system | Geometry projection, materials, lighting and a rendering backend. |
| Transition system | An optional authoring library for coordinating changes over time. |

There would be no requirement that all of these implement a common `System` interface.

Their individual constituents have much more meaningful contracts.

---

# 3. Organizing the actual systems and capabilities

The comparisons with Houdini, Blender and Unreal inform these choices. The [model](MODEL.md#precedents-for-these-choices) links the specific precedents and the adaptations needed for live applications.

The names in these tables describe proposed architectural homes. They do not imply an individual package, class or runtime manager for every row.

## 3.1. World, simulation and system participation

**Primary influence — Houdini's SIM architecture.**

| Capability | Recommended architectural home | How it should work |
|---|---|---|
| Create an independent simulation | **CandyMotion World** | Establish independent physical state, execution and resources. |
| Identify physical participants | **World** | Issue identities scoped to the world and the participant's lifetime. |
| Describe a physical object | **Simulation data** | Compose geometry, properties, state and supported relationships. |
| Associate additional physical properties | **Typed property data** | Supply the data required by the relevant operations. |
| Connect objects | **Relationship data** | Explicitly identify endpoints and the physical relationship between them. |
| Add a new physical operation | **Domain operation library** | Define its required inputs and resulting contributions. |
| Add a new numerical formulation | **Solver integration** | Implement the solver participation contract. |
| Establish dependencies | **Simulation composition** | Derive dependencies from the inputs and outputs of the participating operations. |
| Determine execution order | **World execution scheduler** | Construct an execution plan from those dependencies. |
| Apply changes atomically | **World transaction boundary** | Resolve and accept a complete simulation change as one operation. |
| Observe physical results | **World observation interface** | Expose accepted state and occurrences through typed observations. |
| Release native resources | **Individual solver integrations** | Release the resources associated with each integration at disposal. |
| Dispose of the world | **World** | Coordinate disposal of its participating resources and connections. |

The world would be the environment in which a simulation exists.

It would have no knowledge of shattering, welding, transitioning a label, simulating machinery or filling a glass.

It would understand that a simulation contains relationships, computations, evolving state and dependencies.

### The data-driven part

Suppose someone wants to introduce a glowing rigid body suspended from a spring.

Conceptually, the description would contain:

| Data | Value |
|---|---|
| Geometry | A rectangle |
| Mechanical representation | Dynamic rigid body |
| Material density | 1,200 kg/m³ |
| Mechanical relationship | Spring connecting the body to a fixed anchor |
| Appearance | A glow that fades after contact |

The mechanical integration resolves the spring and contacts. A presenter can use the observed geometry, pose and contact time to draw the glow. Either can change independently.

Authors can combine these capabilities without introducing a new type of simulation object.

`// [LAW:one-type-per-behavior] Different compositions of existing capabilities are represented by different values.`

---

## 3.2. Time, execution, activity and lifetime

**Primary influence — Houdini simulation time, Blender evaluation dependencies, Unreal Slate scheduling.**

This is one of the places where our requirements warrant a meaningful departure from Houdini.

CandyMotion is intended to run continuously inside a live application, potentially for days. It needs to use essentially no CPU while idle and resume immediately when something becomes relevant.

I would divide these responsibilities as follows.

| Capability | Recommended architectural home |
|---|---|
| Obtain wall-clock time | Host clock adapter |
| Convert elapsed time into simulation time | World clock |
| Maintain fractional simulation time | World clock |
| Pause, resume and change playback rate | World clock |
| Define the simulation interval | World clock |
| Determine solver-specific substeps | Relevant solver |
| Order computations within an interval | World execution scheduler |
| Determine whether a rigid body is sleeping | Rapier |
| Determine whether a fluid calculation has ongoing work | Fluid solver integration |
| Determine whether a particle population has ongoing work | Particle simulation |
| Determine whether a future operation is scheduled | World scheduler |
| Determine whether the world requires another simulation step | World scheduler, derived from participating work |
| Determine whether a display requires repainting | Presentation runtime |
| Schedule browser animation frames and wake-up timers | Host scheduling adapter |
| Determine whether a physical object continues to exist | Its physical lifetime conditions and explicit world operations |
| Determine whether material has left the simulation | Applicable boundary or sink operation |
| Capture the state needed to resume a solver | Relevant solver integration |
| Capture a complete world checkpoint | World checkpoint facility |
| Maintain undo and redo history | Optional history facility over accepted world changes |

### Activity should be data

Every computation that requires continuing execution should express its future requirements through a common scheduling vocabulary.

For example:

| Activity | Meaning |
|---|---|
| **Continuous** | Further simulation steps are required. |
| **Scheduled** | Work is required at a particular simulation time. |
| **Dependent** | Work becomes relevant when a specified input or physical fact changes. |
| **Idle** | No outstanding work exists. |

A participant may contribute several independent requirements.

The scheduler combines them to determine the next necessary action. There is no separate mutable world-running flag that individual features have to maintain.

`// [LAW:one-source-of-truth] World activity derives from actual outstanding work.`

`// [LAW:no-ambient-temporal-coupling] Future execution requirements are explicit simulation data.`

### What happens in our original example?

| Situation | Result |
|---|---|
| A transition is waiting for a condition that cannot currently change. | World may sleep. |
| A transition has completed while debris is still falling. | World continues advancing. |
| A fragment rests while its glow fades. | Only the presenter needs frames. |
| A fragment rests indefinitely on a floor. | It remains in the world and may sleep. |
| A fragment crosses an outlet. | The outlet operation removes it. |
| A sleeping body is struck. | The physical solver wakes the affected bodies. |
| The application changes a target while the world is idle. | The input change requests evaluation. |
| Physics is entirely at rest while lettering is animating. | Presentation continues independently. |
| All computations are waiting on external input. | No continuous execution is required. |

This is also how I would handle the distinction between physical speed and playback speed.

A crack propagation velocity is a physical parameter. Changing it can legitimately change the simulation's outcome.

Playback speed determines how quickly simulation time passes relative to wall-clock time. Given identical simulation-time inputs, changing playback speed should preserve the physical result.

Those two controls belong to separate domains.

---

## 3.3. Rigid bodies, attachments, joints, grips and drives

**Primary influence — Houdini constraint relationships and Unreal's Physics Handle composition.**

I would make Rapier the foundation of rigid-body dynamics and represent the available physical relationships using typed descriptions that correspond to the actual supported solver capabilities.

| Capability | Recommended architectural home | Classification |
|---|---|---|
| Position and orientation | Rapier | Solver state |
| Linear and angular velocity | Rapier | Solver state |
| Mass and inertia | Rapier | Physical body properties |
| Gravity | Rapier | External acceleration |
| Collision detection | Rapier | Solver capability |
| Contact resolution | Rapier | Solver capability |
| Friction and restitution | Rapier | Contact properties |
| Mechanical constraints | Rapier | Solver capability |
| Anchor point | Relationship data | Spatial value |
| Joint | Rapier constraint integration | Relationship |
| Hinge | Joint configuration | Relationship |
| Slider | Joint configuration | Relationship |
| Fixed connection | Joint configuration | Relationship |
| Spring | Supported spring or constraint formulation | Relationship |
| Motor | Supported joint actuation | Constraint capability |
| Prescribed motion | Kinematic motion input | Source |
| Apply a force | Mechanical operation | Operation |
| Apply an impulse | Mechanical operation | Operation |
| Follow a target | Controller composed with mechanical operations | Behavior |
| Grip | Temporary constraint, anchor and target composition | Behavior |
| Release | Removal of the relevant relationship | Operation |
| Cut an attachment | Disconnection of a relationship | Operation |
| Break under load | Material or constraint failure operation | Physical model |
| Deform elastically | Elastic material and constraint formulation | Specialized physical computation |

The critical choice here is to make **relationships first-class data**.

A spring connecting two bodies is an independently meaningful relationship.

A spring connecting a body to a moving target is another configuration of the same underlying physical relationship where the solver permits it.

A grip can use these relationships.

A suspension can use these relationships.

A machine can use these relationships.

A shatter effect can rely on breakable relationships.

### How I would answer your earlier questions

| Question | My recommendation |
|---|---|
| **How does drive relate to transition?** | A drive supplies physical actuation. A transition can configure a drive. Drives remain independently usable. |
| **How is joint different from grip?** | A joint is a physical relationship. A grip is an interaction composed from a relationship, an anchor and a target. |
| **How is grip different from attach?** | A grip is temporary controlled interaction. Physical attachment describes a relationship that may be established for many purposes. |
| **Do they each need a system?** | No. They can be implemented through reusable mechanical relationships, operations and compositions. |
| **Who calculates what happens when a driven body hits a stop?** | Rapier, using the applied mechanical configuration. |
| **Who decides what target the body should pursue?** | The author or the particular higher-level behavior supplying that target. |

I would reserve the word **drive** for an actual physical actuation mechanism. A layout target, pointer position and desired trajectory should have their own precise representations.

`// [LAW:domain-language] Mechanical relationships, their inputs and the behaviors that use them have distinct meanings.`

---

## 3.4. Fracture, separation and material identity

**Primary influence — Houdini's separation of geometry, constraint networks and rigid-body simulation.**

I would organize fracture around **material geometry and connectivity**.

A connected physical structure consists of material regions with relationships between them. Fracture changes that connectivity.

The applications of this representation extend well beyond shattering a label.

```text
Material geometry

   A ───── B ───── C ───── D ───── E

After failure of one bond

   A ───── B ───── C       D ───── E

Resulting connected regions

   └─────── 1 ─────┘       └── 2 ──┘
```

The same representation can support cutting, tearing, breaking, detaching, welding and reassembly.

| Capability | Recommended architectural home |
|---|---|
| Partition material into regions | Geometry operations |
| Determine the shape of a cut | Geometry operations |
| Represent neighboring regions | Material topology |
| Represent bonds between regions | Relationship data |
| Describe strength and toughness | Material properties |
| Evaluate a material failure criterion | Material model |
| Accumulate damage | Evolving material state |
| Propagate a crack | Fracture computation over material topology |
| Sever a connection | Topology operation |
| Identify newly independent regions | Connectivity analysis |
| Preserve mass through separation | Physical material transfer operation |
| Preserve momentum through separation | Mechanical integration of the topology change |
| Simulate independent fragment motion | Rapier |
| Determine when a fragment leaves the world | Boundary or sink operation |
| Shed physical material under abrasion | Material transfer from the donor |
| Preserve inherited artwork and identify new surfaces | Geometry correspondence consumed by the presenter |
| Record that a bond broke | Physical observation generated by the failure operation |
| Determine that an authored departure has reached a milestone | Composition observing the relevant material facts |

### I would make material identity independent of rigid-body identity

This is especially important for CandyMotion.

Consider one material sheet consisting of twenty regions.

Initially, those twenty regions might be represented by one rigid body.

After a fracture, they might be represented by seven independently moving rigid bodies.

After reassembly, they might form a single connected structure again.

The material can retain its identity throughout these changes.

| Identity | What it identifies |
|---|---|
| Application key | A logical UI element that may recur |
| Admission identity | One lifetime of that element or subject |
| Material identity | A particular physical occurrence of material |
| Material region | A portion of that material |
| Rigid-body identity | A mechanical representation participating in the solver |
| Relationship identity | A particular physical connection |
| Presentation identity | A displayed instance in a particular view and frame |

These identities need to be distinguishable by construction.

Otherwise, the rest of the architecture will constantly struggle with the question of whether a piece still belongs to a button, a drawing, a transition, or a solver body.

The connection between those things should be represented explicitly.

`// [LAW:types-are-the-program] Different physical and application identities cannot substitute for one another.`

### Why this is useful beyond fracture

| Feature | Shared underlying operations |
|---|---|
| Shatter | Partition geometry, evaluate damage, remove bonds. |
| Open a split star along its luminous seam | Remove a mechanical relationship. |
| Break an overloaded support | Evaluate failure and remove a relationship. |
| Tear a sheet | Propagate damage through connectivity. |
| Weld two fragments | Establish material connectivity. |
| Assemble lettering | Assign destinations, attract material and establish connections. |
| Abrasion | Transfer material into independently moving pieces. |

I would prioritize this shared material representation over the introduction of independent shatter, welding, cutting and assembly systems.

---

## 3.5. Particles, air, visual effects and physical exchange

**Primary influence — Houdini POPs, fields and microsolvers.**

This is where I would most aggressively adopt Houdini's data-driven approach.

### Particles

A population represents many elements. Some may be stationary, some may move together and others may evolve independently.

It can carry properties and state appropriate to the particles being simulated.

| Particle data | Examples |
|---|---|
| Spatial state | Position, velocity |
| Mechanical properties | Mass, radius, drag coefficient |
| Orientation | Angle, angular velocity, orientation-dependent area |
| Lifetime information | Age, prescribed lifetime where relevant |
| Identity | Stable particle or material identity where required |

These would be typed collections of data, with the physical storage organized for bulk processing.

A view supplies the appearance. The same particles can look like dark grit in one view and glowing embers in another.

### Particle capabilities

| Capability | Recommended architectural home |
|---|---|
| Particle storage | Particle data representation |
| Particle generation | Source operation |
| Initial velocity | Source operation sampling the emitting point and applying the authored launch velocity |
| Ballistic flight | Particle integrator |
| External acceleration | Force or acceleration operation |
| Drag | Aerodynamic force model |
| Attraction | Force operation |
| Buoyancy | Appropriate physical interaction model |
| Particle collision | Collision integration appropriate to the selected particle model |
| Material emission | Source or physical transfer operation |
| Collection | Sink or physical transfer operation |
| Particle expiration | Lifetime condition |
| Removal | Application of an accepted removal operation |
| Activity | Derived from the population's evolving state and installed operations |
| Snapshot | Particle storage and any stateful integrator continuation data |

The particle integrator should be able to advance a population without knowing whether the particles are sparks, dust, seeds or fragments of lettering.

Those descriptions emerge through the data and applied operations.

`// [LAW:dataflow-not-control-flow] Particle behavior is constructed from data and the operations applied to it.`

### Air and spatial fields

I recommend a reusable representation of spatial fields with operations appropriate to their mathematical structure.

| Field | Quantity represented |
|---|---|
| Velocity | Vector |
| Pressure | Scalar |
| Density | Scalar |
| Concentration | Scalar |
| Distance from a surface | Scalar |
| External acceleration | Vector |

Operations over those fields might include:

| Operation | Purpose |
|---|---|
| Sampling | Evaluate a quantity at a location. |
| Deposition | Contribute a quantity to a spatial region. |
| Advection | Transport a quantity through a velocity field. |
| Diffusion | Spread a quantity through its domain. |
| Gradient | Determine spatial variation. |
| Divergence | Determine local expansion or compression. |
| Projection | Enforce a velocity constraint. |
| Boundary evaluation | Establish interaction with surrounding geometry. |

A field is a mathematical representation. It may be analytic, sampled, grid-based or supplied by a native solver.

I would avoid requiring every field to use the same storage representation. Its public interface should expose the operations the consumer legitimately requires.

### Heat as a visual effect

**Prioritize convincing sparks, hot surfaces and cooling colors at low cost.** Authors can trigger a spark burst directly or from a contact, scrape or break. A presenter can use the impact point, direction and relative speed to vary streak length, spread and brightness. Let a bright core fade through orange to a dim trail. Give a cut edge a slower glow. A steel surface can spark immediately regardless of the energy of the impact.

Use the familiar color and opacity ramps from [Houdini POP Color](https://www.sidefx.com/docs/houdini/nodes/dop/popcolor.html). Sample a curve at the age of the effect. Its input can also be an authored intensity. Keep these values in presentation. A view may draw an entire shower from one event. When individual pieces need collisions or collection, draw the effect on observed particle motion.

CandyMotion has no requirement to balance energy. Sparks, glowing materials and fading trails require no simulated heat transfer. In a headless world these effects add no fields, solver work, checkpoint data or wake requests. A rising current can come from a prescribed velocity field.

### Physical exchange

Represent the quantities that actually pass between simulated participants.

| Interaction | Physical exchange |
|---|---|
| Two-way aerodynamic drag | Momentum between a body and simulated air. |
| Liquid pressure | Momentum between fluid and a rigid body. |
| Material emission from abrasion | Material and momentum transferred into physical particles. |
| Physical collection | Material and momentum transferred into the receiver. |

An exchange describes the participating endpoints and the quantity transferred.

A prescribed external source has different semantics from an exchange between two simulated objects. The representation should express that distinction.

For example, applying drag from an externally prescribed wind field doesn't require simulating atmospheric feedback. Applying drag against a dynamically simulated volume of air may require a corresponding momentum transfer into that volume.

Those are two physically meaningful arrangements.

The operation implementing a two-way exchange should produce its corresponding contributions together so the transfer cannot accidentally be applied at only one end.

`// [LAW:types-are-the-program] An internal physical exchange represents both sides of the transfer.`

`// [LAW:single-enforcer] The exchange calculation establishes the shared physical result once.`

I would also preserve the use of native, already coupled solvers wherever they provide the complete interaction. CandyMotion should account for the result without independently reproducing the same exchange.

---

## 3.6. Liquids, vessels and coupled physical systems

**Primary influence — Houdini's fluid and rigid-body solver relationships.**

I recommend preserving the division of numerical responsibility between Rapier and Salva.

They are the intended underlying physical libraries for these domains. The architecture should let their native representations and supported interactions remain intact.

| Capability | Recommended architectural home |
|---|---|
| Liquid particle representation | Salva |
| Liquid integration | Salva |
| Pressure | Salva |
| Density calculations | Salva |
| Viscosity | Salva |
| Spatial neighborhood searches | Salva |
| Rigid-body representation | Rapier |
| Rigid-body motion | Rapier |
| Vessel shape | Geometry |
| Vessel collision boundaries | Rapier colliders and fluid boundary integration |
| Supported two-way fluid–rigid interaction | Salva's native coupling with Rapier |
| Exposing native capabilities | JavaScript/WASM bindings |
| Simulation-time coordination | CandyMotion World |
| Liquid sources | Source operations |
| Liquid outlets | Sink operations |
| Fill measurements | Geometry and fluid observation operations |
| Surface extraction | Geometry operations over available fluid data |
| Transparent appearance | Rendering materials |
| Light absorption and refraction | Rendering computation |
| A ready-to-use vessel | Reusable CandyMotion composition |

The distinction between native simulation and CandyMotion integration is particularly important here.

I would treat a coupled numerical calculation as a **single execution dependency** wherever its implementation requires the solvers to cooperate internally.

We should avoid trying to break a physically coupled calculation into independently scheduled CandyMotion callbacks just to make its organization appear more modular.

A coupled calculation can have a perfectly coherent software boundary.

### What a vessel would be

A vessel is a composition of:

```text
Vessel
 ├── Geometry
 ├── Rigid-body properties
 ├── Collision boundaries
 ├── Fluid interaction
 ├── Liquid source or initial volume
 ├── Measurement operations
 └── Optional appearance
```

A stationary tank, a swinging glass, a leaking container and a floating measuring cup can reuse the same underlying functionality.

The convenience of constructing a vessel is valuable. I would expose it as a composition.

I would put the physics into the same libraries used by every other physical object.

`// [LAW:composability] A vessel assembles independently useful geometry, mechanical and fluid capabilities.`

---

## 3.7. Transitions, assembly and orchestration

**Primary influence — Houdini's separation of network evaluation from simulation, with Unreal's reusable feature composition.**

I would make transitions an optional library built entirely on top of the public simulation capabilities.

This is a stronger recommendation than simply moving a few responsibilities out of transition-related code.

**An independent author should be able to implement a transition using the same published capabilities available to the rest of the application.**

It should have no privileged access to simulation internals.

| Capability | Recommended architectural home |
|---|---|
| Detect that a drawing has changed | Host or layout integration |
| Identify the previous and replacement drawing | Application binding |
| Select a transition | Authored change policy |
| Select an exit behavior | Transition composition |
| Select an entrance behavior | Transition composition |
| Define destinations | Layout, arrangement or authored target data |
| Select eligible pairings | Compatibility and spatial queries |
| Choose among competing pairings | Authored assignment policy over candidates and surviving claims |
| Reserve an exclusive destination | Relationship between a piece and a slot, checked on acceptance |
| Measure occupied area and remaining gaps | Coverage operation over actual geometry |
| Determine attraction forces | Physical force model |
| Determine the resulting trajectories | Physical solver |
| Create a fracture | Geometry and material operations |
| Determine whether material has physically broken | Material failure computation |
| Determine whether a receiving footprint is clear | Spatial query |
| Define an authored milestone | Expression over observations |
| Sequence the next behavior | Transition composition |
| Interrupt an outstanding sequence | Cancellation of future authored operations |
| Decide whether existing material survives | Physical lifetime conditions |
| Decide whether the simulation advances | World scheduler |
| Resolve changing text | Content and presentation behavior |
| Draw surviving material | Presentation |
| Maintain the current application action | Host binding |

### The transition's actual representation

I would represent a transition through a combination of:

- Operations to introduce into the world.
- Input values.
- Relationships to establish or withdraw.
- Conditions to observe.
- Subsequent operations to request.
- Outstanding authored work that can be cancelled.

That lets a transition be quite sophisticated without requiring any specialized physical authority.

Consider the following three conceptual sequences.

| Feature | Composition |
|---|---|
| Shatter | Introduce an initiating load, observe material failure, allow fragments to evolve. |
| Assemble | Establish targets, assign material, apply attraction and establish connections. |
| Shatter and assemble | Compose both behaviors with an observation determining the handoff. |

All of these can be implemented using the same underlying physical capabilities.

And, crucially, an application that simply wants to simulate something breaking can do so without installing any transition functionality.

`// [LAW:one-way-deps] Authored behavior depends on simulation capabilities. Simulation capabilities have no dependency on authored behavior.`

---

## 3.8. Geometry and correspondence

Use Houdini’s procedural geometry and Blender’s attribute domains. A geometry operation can construct, select, partition, transform, sample or measure data without a running world. A consumer asks for the geometric capabilities it uses. A single shape can supply different collision, display and sampling representations.

| Decision | Where the information comes from |
| --- | --- |
| Which source text, joins and empty space produced the shape | Host fitting and shaping, including source spans and cluster geometry |
| Which values apply to a piece, point, face, corner or instance | Typed attributes on the declared domain |
| Which portions survive a cut, refit or change of representation | The conversion supplies the required correspondence, including losses and subdivisions |
| Which anchors or artwork survive | Each consumer applies its own rule to that correspondence |
| What remains fixed while inputs change | An explicit capture retains the requested value at the chosen instant |
| Which portions are connected or covered | Ordinary computations over geometry and relationships |

Detailed artwork may follow a cheap simulation proxy. Clip against surviving coverage and preserve holes. Keep local coordinates distinct from material lineage and both distinct from storage position. A reordering alone cannot break a connection. A new physical split can.

`// [LAW:one-way-deps] A conversion describes the correspondence it establishes without importing its consumers.`

## 3.9. Views, input and resource lifetime

Use Unreal’s separation of layout, paint and input. Fit against unanimated content. A change to the drawing can invalidate paint alone. An author can turn changed placement into a target or explicitly request a physical resize. A departing piece can retain captured ink while the live application supplies new lettering.

The view knows which surface was visible under its camera, crop and clipping when a frame was presented. A gesture interprets pointer events. The host resolves a live action or requests a grip at the corresponding surviving material point. Physical motion after release and the lifetime of an application action follow different facts. Retain keyboard, focus and accessible actions when motion is disabled.

Separate observed geometry, authored appearance and rendering technique. A renderer can share meshes, batch instances, approximate light from many sparks, shade moving glass or add spray over a liquid. A droplet that changes measured fill must be accounted for in the liquid solve or through an explicit transfer. The [heat guidance](#heat-as-a-visual-effect) applies equally to secondary effects.

An application can share a graphics device or an initialized native library. Individual worlds, integrations, views and surfaces release only the resources they acquired once their users finish. Replacing a view or recovering a device leaves physical continuation intact. A headless author needs no graphics environment. Load optional functionality only where used.

## 3.10. Intermediate results and execution cost

Authoring, numerical storage and drawing may group the same data differently. Resolve descriptions and expressions to the required values before numerical work. Preserve bulk access, spatial pruning, private substeps and shared computation across views. Independent users can inspect the selection, inputs and result of a calculation through declared outputs. Retaining past values is a separate request.

A calculation on supplied data, a sample at a supplied time and a decision that depends on prior history need different inputs. Only the last needs retained computational state. A time sample alone creates no recurring work. Its consumer declares when another evaluation matters.

---

# 4. How the simulation should actually execute

I would adopt Houdini's fundamental separation between **constructing the simulation** and **advancing the simulation**.

CandyMotion would add an explicit boundary for live application changes and another for presentation.

## 4.1. Four distinct environments

| Environment | Purpose |
|---|---|
| **Authoring** | Construct descriptions of desired behavior and physical relationships. |
| **Simulation** | Advance physical state through time. |
| **Observation** | Expose accepted state, occurrences and measurements. |
| **Presentation** | Turn observations into the user-visible experience. |

These environments can operate at different frequencies.

The simulation may advance at 120 Hz.

The display may render at 60 Hz.

An application label may update every five seconds.

A scheduled event may occur once tomorrow.

None of those frequencies should implicitly determine another.

## 4.2. The simulation execution cycle

For an accepted simulation interval, I recommend the following conceptual dataflow.

| Stage | Inputs | Outputs |
|---|---|---|
| 1. Resolve inputs | External readings, occurrences, accepted edits | Inputs associated with the simulation instant |
| 2. Evaluate prescribed behavior | Targets, sources, animated properties, relationships | Physical inputs for the interval |
| 3. Evaluate physical operations | Relevant physical state and properties | Forces, transfers, constraint inputs and other contributions |
| 4. Advance solvers | Accepted interval and physical inputs | Evolved solver state |
| 5. Resolve physical consequences | Solver results and material conditions | Failure, emission, transfers and topology changes |
| 6. Commit | Complete proposed result and outstanding needs | Accepted state, occurrences and work together |
| 7. Observe | Accepted revision | Readings, ordered deliveries and explanations of work |
| 8. Schedule | Outstanding activity and deadlines | Next necessary execution |

This is the logical order of work.

An individual solver may perform several of these operations internally, iterate a coupled calculation, or subdivide the interval. The runtime should preserve those numerical requirements.

The important constraint is that every operation can describe which data it requires and which data it produces.

`// [LAW:dataflow-not-control-flow] The execution structure follows the dependencies between computations.`

## 4.3. The execution plan should be derived

I would avoid hand-maintaining a list like:

```text
updateTransitions()
updateFracture()
updateParticles()
updateAir()
updateLiquids()
updateBodies()
updateAssembly()
```

That structure makes every newly introduced capability a change to the central world implementation. It also makes ordering an implicit repository-wide contract.

Instead, participating computations describe their requirements.

| Computation | Requires | Produces |
|---|---|---|
| Aerodynamic drag | Relative motion, projected area, air properties | Mechanical force and applicable reaction |
| Contact response | Contact geometry and relative motion | Mechanical impulse |
| Spring loading | Endpoint positions, velocities and stiffness | Forces at the endpoints |
| Material failure | Stress or damage state, material properties | Connectivity changes |

The runtime constructs valid execution relationships from the composition.

For a live application, this plan should be retained while the relevant composition remains unchanged. Changing the target of a spring should supply a different input value to the existing computation.

Adding a previously absent physical relationship may require updating the plan.

This is another reason I prefer the Houdini model.

### Mutual dependencies

There is an important distinction between three cases.

| Dependency | Treatment |
|---|---|
| One computation needs another's result | Ordered evaluation. |
| A calculation explicitly consumes the previous accepted state | Temporal data dependency. |
| Several physical quantities must be solved together | Coupled numerical operation or solver. |

A general dependency graph cannot solve a simultaneous physical equation merely by ordering its nodes.

For example, significant fluid–rigid feedback may require a specialized numerical integration strategy. The coupled solver is responsible for that strategy.

The world-level execution plan can treat that coupled computation as one participant.

---

# 5. The participation contracts I recommend

Having established the vocabulary, we can now answer the question we originally set out to answer.

**What does something need to provide to participate in a CandyMotion world, and what does CandyMotion provide for it?**

I would define several distinct participation contracts.

| Participant | What it provides | What the framework provides |
|---|---|---|
| **Simulation object** | Initial physical description and supported representations. | Identity, membership, relationships and lifetime integration. |
| **Property data** | Typed values and applicable domain. | Association with the relevant participants. |
| **Geometry** | Spatial data, frame, element domains and supported queries. | When installed, association with subjects, poses and compatible consumers. |
| **Relationship** | Typed endpoints, parameters and relationship semantics. | Endpoint resolution and coordinated installation or withdrawal. |
| **Field** | Spatial sampling and any supported contribution operations. | Spatial context and association with consuming computations. |
| **Source or sink** | Prescribed contributions or removal conditions. | Time, execution context and application of accepted changes. |
| **Operation** | Defined inputs and resulting values or contributions. | Resolved inputs and composition with downstream operations. |
| **Stateful computation** | State evolution, continuation data and future activity requirements. | Simulation time, scheduling, checkpoint coordination and restoration. |
| **Solver** | Numerical advancement, native state, observations and continuation capabilities. | Accepted intervals, resolved physical inputs and integration with other computations. |
| **Observer** | A measurement or condition over declared inputs. | Consistent accepted observations and dependency-driven reevaluation. |
| **Composition** | An arrangement of existing capabilities, inputs and relationships. | Construction, installation and withdrawal of the described work. |
| **Presenter** | Projection, view resources, displayed hit mapping where interactive and repaint demand. | Consistent simulation observations and presentation scheduling. |
| **Host adapter** | External values, occurrences, time or application effects. | Defined boundaries for introducing inputs and consuming outputs. |

This would be my starting point for designing actual interfaces.

I would be especially careful about making an operation implement obligations that exist solely because another kind of participant needs them.

For example:

- A geometry cutting operation has no checkpoint state.
- An immutable material property has no wake-up requirement.
- A relationship may be represented entirely in a native solver.
- A stateless drag calculation has no disposal responsibility.
- A fluid solver has substantial continuation and resource requirements.
- A transition may have scheduled future work without having any physical state of its own.

The interfaces should express these differences directly.

`// [LAW:types-are-the-program] Participation contracts express the actual obligations of each kind of participant.`

---

# 6. How CandyMotion should differ from Houdini

There are several specific areas where I would adapt the Houdini approach to our requirements.

## 6.1. Typed data instead of arbitrary attribute names

Houdini provides extraordinary flexibility through named attributes.

For CandyMotion, I would prioritize compile-time relationships among data, operations and participants.

| Requirement | Desired representation |
|---|---|
| A drag calculation samples the wind | Its input requires a velocity field. |
| A motor needs a relationship supporting actuation | Its input type identifies a compatible relationship. |
| A force needs a valid point of application | Its input includes the applicable coordinate space and target. |
| A physical exchange needs two compatible participants | Its representation requires both compatible endpoints. |
| An observation requires an installed participant | Its input identifies a live participant within the appropriate world. |
| A physical occurrence can happen several times | Its representation preserves occurrence identity and ordering. |

Some facts can only be established at runtime, especially membership, identity and conflicts between contributions from independent authors.

The world should resolve those at the edit boundary and return a representation of the accepted result.

`// [LAW:parse-dont-validate] Successful resolution produces usable typed relationships and installations.`

## 6.2. Persistent simulation instead of reconstructing the scene on every change

CandyMotion needs to survive changes to the surrounding application.

A layout refit, changing reading, replacement of a renderer or reassignment of an action cannot implicitly reconstruct physical reality.

The authoring environment should issue changes against a persistent world.

| Application change | Physical consequence |
|---|---|
| A label changes | Appearance updates. |
| The layout moves | Applicable target data changes. |
| A control is resized | Refit the layout. Only an explicit physical edit changes the body’s geometry. |
| A control is replaced | A new application binding and material relationship can be established. |
| A renderer is replaced | Presentation resources change. |
| A camera is added | Another consumer observes the same world. |
| A drawing is retired | Its ongoing physical material follows the applicable physical lifetime conditions. |

This is fundamental to making the library useful for physical UI.

## 6.3. Exact continuation

I would make the ability to continue a simulation from a saved state a first-class architectural requirement.

A complete checkpoint would capture whatever determines subsequent evolution.

| State | Provided by |
|---|---|
| Physical time and fractional time | World clock |
| Participant identities | World |
| Relationships and accepted configuration | World and relevant integrations |
| Rigid-body continuation | Rapier integration |
| Fluid continuation | Salva integration |
| Stateful computational history | Relevant computation |
| Outstanding physical work | Relevant participant |
| Scheduled future operations | Scheduler |
| Random state | Computation using randomness |
| Pending physical observations | Observation infrastructure |

A checkpoint should be sufficient to create an independent headless simulation, assuming the participating solvers support the required continuation semantics.

External application effects, DOM references and live host callbacks stay outside that physical checkpoint.

An independently authored participant that cannot provide exact continuation should expose that limitation explicitly. The world must be able to determine whether the requested operation is supported.

## 6.4. Observability belongs in the execution infrastructure

One of the most valuable things about Houdini is the ability to inspect its simulation data, relationships and results.

I want that property in CandyMotion.

We should be able to inspect a running world and answer:

- Which physical objects exist?
- Which relationships currently connect them?
- Which computations are installed?
- Which quantities are changing?
- Which computation requires another step?
- What is keeping the world awake?
- Which future operations are scheduled?
- What caused an object to be removed?
- Where did a particular transfer of material or momentum go?
- What caused a particular observation to be emitted?

The execution infrastructure should produce the information required to answer those questions as it performs its normal work.

The core inspection model can then power debugging tools, telemetry, development visualizations and automated verification.

`// [LAW:nothing-unseen] The execution boundary records what actually ran and the facts that determined its results.`

I would consider the ability to ask **why is this world still running?** a basic capability of the simulation framework.

---

# 7. The source dependency structure

This is how I would organize dependencies between these concepts.

The arrows below mean *depends on*.

```text
Application
    │
    ├── Host integrations
    │       └── Public world interfaces
    │
    ├── Presentation
    │       ├── Observation interfaces
    │       └── Geometry and artwork operations
    │
    └── Authored behaviors
            ├── Simulation descriptions
            ├── Domain operations
            └── Observation expressions


Simulation assembly
    ├── World runtime
    ├── Physical solver integrations
    ├── Domain operations
    └── Simulation descriptions


World runtime
    ├── Participation contracts
    ├── Scheduling
    ├── Time
    └── Simulation data contracts


Physical solver integrations
    ├── Participation contracts
    ├── Physical data contracts
    └── Native solver APIs


Geometry operations
    └── Typed geometry, attributes and correspondence


Physical domain operations
    ├── Geometry capabilities
    ├── Physical quantities
    ├── Mathematical models
    └── Relevant data contracts
```

There is a particularly important organizational decision here.

**The application or assembly layer selects which solvers and domain operations participate in the world.**

The generic world runtime depends on the contracts those participants satisfy.

Rapier, Salva and other physical integrations depend on the same contracts and their respective native APIs.

The runtime can therefore coordinate simulations that were independently implemented.

A new domain can participate without adding its name to the central execution loop. World-free geometry operations depend only on the contracts for the data they transform. Presentation and physical operations may both use them.

`// [LAW:one-way-deps] Runtime coordination and numerical implementations depend on shared participation contracts.`

---

# 8. What I would deliberately avoid building

Based on this investigation, I would avoid introducing the following as independent runtime systems.

| Proposed system | Recommended alternative |
|---|---|
| Grip Manager | Composition of temporary relationships, targets and interaction state. |
| Attachment Manager | Typed physical or spatial relationships. |
| Joint Manager | Solver-backed constraint integration. |
| Drive Manager | Actuation inputs and controllers. |
| Vessel Manager | Geometry, fluid boundaries and measurement composition. |
| Shatter Manager | Fracture operations and authored behavior. |
| Assembly Manager | Assignment, attraction and connection operations. |
| Debris Manager | Physical objects with applicable lifetime and boundary conditions. |
| Particle Collection Manager | Sink and material transfer operations. |
| Transition Manager inside physics | An independently usable authoring and sequencing library. |
| Global physical activity tracker updated by each feature | Activity derived from participating computations and schedules. |
| Universal mutable object containing every possible physical property | Typed, composable physical representations. |
| Universal system interface with numerous optional lifecycle methods | Separate contracts for distinct kinds of participants. |

Some of those names could still be excellent user-facing APIs.

The point is that exposing a useful concept to an author doesn't require establishing that concept as a peer of the numerical simulation frameworks.

---

# 9. How I would verify that this architecture is actually good

I would evaluate the design against concrete scenarios that exercise its architectural promises.

| Scenario | Required result |
|---|---|
| Construct a world without importing transition functionality. | Fracture, particle motion, attachment, sleep, wake and removal all work. |
| Delete every active transition while fragments are falling. | Existing physical motion continues according to the established physical state. |
| Leave a transition waiting indefinitely on an unchanged physical condition. | The world can become completely idle. |
| Give a particle population a fading glow. | Motion, lifetime, storage and wake requests in the physical world stay unchanged. |
| Use the same drag operation on two independently authored populations. | Each experiences the appropriate response from its data. |
| Use the same breakable relationship in a machine and a shatter effect. | Both use the same underlying failure calculation. |
| Replace a vessel with different geometry. | Fluid behavior follows the new physical boundaries without implementing a new vessel type. |
| Attach a second camera. | Simulation trajectories remain unchanged. |
| Run without a renderer. | Physical behavior remains available. |
| Change only playback speed. | Equivalent simulation-time inputs produce equivalent physical evolution within the numerical guarantees of the solvers. |
| Change actual crack propagation speed. | The altered physical process may produce a different physical outcome. |
| Restore halfway through a grip, fracture and fluid interaction. | Subsequent evolution agrees with uninterrupted simulation within the supported continuation guarantees. |
| Introduce a new physical interaction from an independently authored package. | Existing unrelated physical implementations require no modification. |
| Inspect a world that has been running for an hour. | The execution infrastructure can identify the specific outstanding work. |
| Partition a shaped glyph before constructing a world. | The cut retains source spans, holes and corner coordinates. The same result serves artwork and anchors. |
| Replace live text while its old fragments move. | Captured ink stays on the surviving regions. Live content can change again independently. |
| Click an earlier frame after the application changes. | Pick the displayed surface and resolve the current binding of the same admission. |
| Retarget 200 pieces to 175 destinations in flight. | Claims remain exclusive. Allocation, movement, arrival and attachment are independently observable. |
| Replace prescribed wind with an evolving velocity field. | Equivalent samples give the same drag. Only a receiver can participate in two-way exchange. |
| Withdraw a source after emission. | Members survive removal of their source. Storage reuse cannot revive a retired member. |
| Trigger a spark burst on stationary steel and on a scrape. | Both cues drive the same appearance with no thermal or mechanical prerequisite. |
| Display the same liquid with and without spray. | Secondary spray changes drawing alone. Transferring liquid changes measured inventory. |
| Lose one output and recover its graphics resources. | View and device lifetimes respect their actual users. Recovery needs only valid presentation inputs. |
| Deliver four equal occurrences between two paints. | Every subscribed reader gets four ordered records. A current reading can expose just the latest value. |
| Resume an assignment with pending work. | The same subsequent inputs preserve valid claims and delivery order across restore. |
| Inspect an intermediate result at rest. | Inspection explains the selected data and its origin without polling. |

These criteria are exercised as [paper traces](CONFORMANCE.md) before implementation. Runtime verification follows in the foundation and migration epics.

`// [LAW:behavior-not-structure] Architectural quality is demonstrated through independently usable behavior.`

---

# 10. My overall recommendation

I think the fundamental architecture of CandyMotion should be:

| Architectural element | Recommended design |
|---|---|
| **Physical world** | Persistent simulation environment |
| **Objects** | Independently identifiable compositions of typed physical data |
| **Properties** | Domain-specific values |
| **Relationships** | Explicit connections, including assignments independent of motion |
| **Geometry** | Reusable spatial data, operations and correspondence across representations |
| **Fields** | Spatially distributed quantities |
| **Operations** | Typed computations on supplied values, including geometry and explicit time samples |
| **Solvers** | Independently implemented numerical formulations |
| **Interactions** | Explicit physical relationships and exchanges |
| **Execution** | A world-level plan derived from declared computational dependencies |
| **Time** | A single physical clock with explicit numerical subdivision |
| **Activity** | Derived from actual outstanding computational work |
| **Lifetime** | Explicit physical conditions and world operations |
| **Observation** | Consistent access to accepted state and occurrences |
| **Presentation** | Independent consumers of simulation observations |
| **Authoring** | Composition of physical capabilities into useful behaviors |
| **Transitions** | Optional orchestration implemented through public capabilities |

Imagine a sheet of glowing letters fracturing in a gust. One letter strikes the exposed vane of a paddle wheel. The wheel spins, sweeps light across the gauge and throws a crest of water against the glass. The letter ricochets into a collector. The ripple continues after the last light fades.

The [combined application](CONFORMANCE.md#a-combined-application) traces which operation supplies each result, including what survives a cut, a view change and a restore.

Any genuinely missing physical phenomenon may require a new operation or solver. The particular combination of phenomena should require very little additional implementation.

**That is the architectural property I would optimize CandyMotion for.**

It is the strongest lesson I take from Houdini, and it is what I think most closely realizes the intent of `laws:code`.

The next deliverable is the specification of the fundamental simulation data representations and participation contracts. Those decisions determine whether the compositions described above will actually be as straightforward as they appear. Establish them before choosing internal module boundaries. Follow the [order of work](README.md#order-of-work) for implementation and migration.
