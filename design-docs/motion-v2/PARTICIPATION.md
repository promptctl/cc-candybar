# CandyMotion world participation

**Draft for review · [Approved direction](README.md) · [How this specification evolves](EVOLUTION.md)**

A participant supplies the facts or computation specific to its domain. The world makes independently supplied pieces usable together. **Each participant receives only the inputs and services its role requires.** A drag calculation can run on values alone. The world can schedule that calculation without giving it a clock, a list of objects or access to a solver.

These are the thirteen roles in [the core design](CORE.DESIGN.md#5-the-participation-contracts-i-recommend). A role describes a particular exchange. A library may supply several roles. A liquid integration, for example, can supply a numerical solver and a field that exposes its velocity. Sampling the field does not advance the liquid.

## What the world guarantees

The application chooses the participants. Both the world runtime and integrations depend on the participation contracts. An integration knows its native library. A domain operation knows the values it uses. Geometry selection, transformation and measurement also work before installation. The [correspondence contract](MODEL.md#geometry-and-correspondence) applies equally inside and outside a world. The world derives execution from their declarations. Adding another interaction must leave the runtime and unrelated participants unchanged.

The [world model](MODEL.md) defines how the world resolves those declarations, orders inputs and accepts or rejects a complete result. The [conformance cases](CONFORMANCE.md) trace the resulting combinations.

## What each participant exchanges

“World provides” includes the public observation and scheduling boundaries. Presentation and host services live outside the physical runtime. Passive data receives an association through the world and has no callbacks to implement.

### 1. Simulation object

**Provides** an initial physical description. It identifies the representations being installed, their initial state, the data they share and any explicit physical lifetime conditions. One material sheet can supply connected regions, a mechanical representation and bonds.

**World provides** a live identity scoped to that world, membership, resolved associations and typed references for supported uses. It accepts changes of representation and explicit removal together with their effects on dependent bindings.

**Check.** Break one sheet into two moving bodies. Uncut regions retain their identities. A divided region has distinct children with recorded lineage. A body reference, a material reference, an application key and a view identity cannot stand in for one another. Sleep leaves membership intact.

### 2. Property data

**Provides** a typed value with its meaning, units where applicable, subject and element domain. A corner coordinate can differ across two faces sharing a point. Stiffness can belong to a spring. Friction belongs to an applicable contact model.

**World provides** association with the declared subject and selection, resolution for compatible consumers and notification of an accepted replacement to dependent work. The value needs no identity, step, wake or checkpoint callback of its own.

**Check.** Change the drag coefficient on one population. Its response changes without requiring a new integrator or a change to another population. Adding a glow in a view leaves both responses alone.

### 3. Geometry

**Provides** a shape, frame, supported element domains and queries such as containment or surface sampling. Each query declares the frame and domain of its result. An operation converting geometry supplies the correspondence it promises between source and result.

**World provides** an association with the subject, the applicable accepted pose and declared frame mappings, and resolution of affected bindings through declared correspondences on change. An unresolved required use prevents acceptance. Simulation and presentation can consume the same shape through different operations.

**Check.** Replace a vessel's outline. The fluid boundary and the projected outline must follow the accepted geometry. A visual outline lacking boundary sampling cannot serve as the collider. Cut a shape outside a world and use its source coordinates for ink and its surviving locations for a physical anchor.

### 4. Relationship

**Provides** named endpoint roles, the capabilities each endpoint must support, parameters and the meaning of connecting or disconnecting them. A joint can require two mechanical anchors. An assignment can require a compatible piece and an exclusive slot. Describe how an affected endpoint can follow a changed representation.

**World provides** live endpoint resolution, a way to address the installed connection, and coordinated installation, replacement and withdrawal through the relevant integrations. The world checks declared capacities on the whole proposal. An integration can keep the entire evolving constraint in its native solver.

**Check.** Withdrawing a grip's temporary constraint leaves both bodies alive. A claim survives a blocked approach without creating an attachment. A motor requires a relationship that supports actuation. A breakable bond in a machine and one in a sheet can use the same failure calculation.

### 5. Field

**Provides** a quantity defined over a spatial domain, the frame, the meaning of a sample at a location and time, and its behavior at the domain boundary. A field that accepts contributions also describes which quantities it accepts and how they enter its evolution.

**World provides** the resolved spatial and temporal context for sampling, connections to consumers and routing of compatible contributions to the computation evolving the field. The field can expose bulk samples without exposing its storage.

**Check.** Prescribed wind and simulated air can both supply velocity to drag. A model that returns momentum to the air additionally requires a receiving capability. Sampling alone cannot satisfy that obligation.

### 6. Source or sink

**Provides** a contribution or removal rule, the affected quantity or material, a compatible destination or subject, and what makes the rule applicable. A source specifies what enters and when. A sink specifies the condition for exit and what leaves. A transfer within the world names both endpoints.

**World provides** the applicable instant or interval, required observations or physical inputs, resolved participants and acceptance of the complete change. It records the origin or destination of the quantity and the cause of a removal.

**Check.** An outlet can remove a crossing fragment. An internal collector must receive the corresponding material and momentum in the same accepted result. A departing emitter leaves previously admitted material in flight. Drawing a spark or spray withdraws no material. Cancelling a sequence or hiding a drawing supplies neither condition.

### 7. Operation

**Provides** required input capabilities, the computation on those inputs and the resulting value, contribution or proposed physical change. Its declaration distinguishes a previous accepted value from a result required in the current interval. A time sample takes an explicit instant. A derived measurement declares the selection, required facts and result. A stateless operation has no hidden history.

**World provides** resolved inputs at the declared time, ordering relative to producers and consumers, and delivery of results to the declared destinations. The same computation can be evaluated directly outside a world.

**Check.** Apply one drag calculation to two independently authored populations in prescribed wind. Vary the relative velocity of one. Its drag changes while the other's stays fixed. Evaluate a curve at the same instant before and after a later sample. The value repeats without retained state. The operation needs no population names, registration order, disposal hook or transition.

### 8. Stateful computation

**Provides** initial state, how declared inputs evolve that state, outputs, outstanding work with its causes, and the information needed to resume. History that affects a future decision belongs here. A matching policy can read existing claims directly. Any additional history it needs must be restorable. A damage calculation can retain accumulated damage and emit a change in connectivity when the failure condition is met.

**World provides** resolved inputs and elapsed simulation interval, coordination of state acceptance with the rest of the result, wake-up on declared changes, scheduling of deadlines and coordinated checkpoint and restore.

**Check.** Stop loading an intact bond. Accumulated damage can persist while its computation sleeps. A new load wakes it. Restoring before the final load must preserve the resulting failure and its occurrence.

### 9. Solver

**Provides** the stateful obligations above for a numerical model, plus supported physical representations, admissible inputs, numerical advancement over a requested interval, observations and the guarantees of its continuation. Its integration manages native resources, substeps and any mutually coupled calculation. It declares which measurements it can supply. An overlap query alone cannot supply solved impulse.

**World provides** resolved representations, relationships and contributions, one common interval, coordination with other computations, and publication of a consistent result. It coordinates restoration and disposal while the integration controls its native state.

**Check.** Where Salva and Rapier advance a coupled liquid and body together, schedule that advance once. Count the resulting momentum exchange once. A separate rigid-body advance for that same body and interval conflicts with the coupled advance.

### 10. Observer

**Provides** a measurement or condition, the accepted facts it reads, and whether the result is a current value or an occurrence. A condition can report that a footprint is clear. A bond failure is an occurrence with a cause and an identity. A consumer specifies whether it needs a borrowed selection or a retained result.

**World provides** a consistent initial reading for a value, reevaluation when its dependencies change and ordered delivery of matching occurrences. A borrowed selection has a stated validity period. Retention preserves the selected values independently of storage reuse. Explicit unsubscription cancels pending delivery. Retirement of a subject delivers its final accepted facts before ending the subscription.

**Check.** A false condition on unchanged inputs requires no steps. Two failures between paints remain observable as two failures. Reading an impulse twice cannot reapply it.

### 11. Composition

**Provides** an arrangement of existing descriptions, inputs, relationships, computations and observation conditions. Each installation identifies which outstanding requests and bindings it can withdraw. A policy may select candidates and propose claims without directing their motion. A grip combines an anchor, a target and a temporary constraint. A transition can arrange a grip and request a later release.

**World provides** the same public edit, observation, scheduling and withdrawal capabilities available to another author. Accepted installations provide references for subsequent edits. A response to an observation enters through the next edit boundary.

**Check.** Cancel a sequence with a future action while material is falling. Withdraw its pending requests and subscriptions. Accepted physical changes stand. Removing an installed force or releasing a grip takes an explicit physical edit. The world can run with the sequencing library absent.

### 12. Presenter

**Provides** the observations it needs, the projection, appearance, output and repaint demand for one view. Interactive output supplies the displayed frame’s hit mapping to admissions and material coordinates. The view retains captured artwork as needed and manages its drawing resources through invalidation, rebuild and disposal.

**World provides** read-only access to consistent accepted observations, their simulation times and changes. The presentation runtime coordinates repaint requests with the host. A view consumes observations at its own cadence and can reconstruct its display from accepted inputs. It can turn a scrape into sparks and fade their brightness without installing any physical work.

**Check.** Add a second camera, animate lettering while physics sleeps, then detach every view. With the same simulation inputs, physical trajectories, outstanding physical work and material lifetime remain unchanged.

### 13. Host adapter

**Provides** the external inputs it supports, such as elapsed time, committed fitted revisions, readings or ordered occurrences. An interactive host interprets captured gestures, resolves displayed hits against live admissions and supplies focus, keyboard and accessible actions. A scheduling adapter implements wake and cancellation requests. An adapter performing an external effect maps an accepted output to the application.

**World provides** explicit entry points for time, values and ordered occurrences, acceptance or rejection of edits, observable results and the next physical scheduling need. The clock converts elapsed time to simulation time. Presentation can separately request a frame.

**Check.** A changed layout target can wake an idle computation. Replacing a click action affects the current application binding. Neither requires reconstructing the physical world. Reusing a retired key cannot reactivate an old hit. A headless host can supply time and inputs without a browser.

`// [LAW:decomposition] Obligations follow the exchange. A participant implements only the roles it supplies.`
