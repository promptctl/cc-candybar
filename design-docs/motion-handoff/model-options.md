# Model options — elementary physical models for small live UI elements

Stage 2 output. It proposes and compares models, and recommends one combination. It contains no API, ticket boundaries, build order or code.

## How to read this

- **B** is a model we would build, tune, ship and maintain. **C** is a cheaper stand-in for a relationship in B. Every option below is labelled. C options are described so they can be recognized and kept out.
- Every cost figure is an **estimate**. Nothing here was measured.
- "Given" means supplied from outside the simulation. "Determined" means the model must calculate it. A model that takes a determined quantity as an input has failed the standard, however good it looks.
- Sources are linked beside the decision they inform. Where a relationship is ordinary textbook physics that I did not look up in this session, it says "textbook".

---

## 1. The recommended combination in one page

One world, eight models, each owning a distinct set of physical facts.

**The world is a thin vertical cell.** Bodies move in a plane (x, y, rotation θ). The cell has a small depth along the viewing axis z. Every body is a low relief standing on a backdrop: an outline in the plane and a thickness profile toward the viewer. Mechanics is planar. Light is three-dimensional geometric optics over that relief. Two media fill the cell: air, and where present, liquid.

| # | Model | Recommended B | Owns |
|---|---|---|---|
| 1 | Time | Fixed step, input log in simulation time, checkpoints and replay | Determinism, frame-rate independence, timeline, one-shot trigger, object persistence, resizing |
| 2 | Bodies | Planar Newton–Euler rigid bodies with rotation | Net force, inertia, superposition of forces |
| 3 | Media | One drag-and-buoyancy law against a moving medium; air velocity is a sum of elementary flows | Damping, the resisting force, wind, falloff with distance, physical material, buoyancy |
| 4 | Tethers | Spring–dashpot between a body point and an anchor, rigid in the stiff limit | Attraction to a target, parenting, the pull of reassembly |
| 5 | Contact | Rigid non-penetration, Coulomb friction, Newton restitution; reports each contact's impulse and dissipated energy | Collision with an obstacle, restitution, projectile motion, friction, moved walls |
| 6 | Contact energy | The energy a contact dissipates is spent on fracture, ejected particles and heat, in that order; hot matter cools by convection and radiation and glows by its temperature | Fracture, reassembly's bonds, collision emission, cooling, the thermal half of emissive events |
| 7 | Liquid | Linear potential-flow waves on a rectangular tank, by standing modes; the mean level is algebra on a volume inventory | Conservation of volume, superposition of waves, displacement, settling at a level |
| 8 | Light | Snell, Fresnel and a microfacet surface over the relief, with shadow rays; linear sum of sources | Lighting, refraction, emissive events, shadows, superposition of light, falloff of light |

**Three shared quantities do the composing.** No pair of materials has a rule of its own.

1. **The medium at a point** — its density, viscosity, heat-transfer coefficient and velocity. Drag, wind, buoyancy, how fast a spark cools and how far it flies all read it.
2. **The energy a contact dissipates.** Rebound, fracture, sparks and their heat all draw on it, and cannot together exceed it.
3. **The relief and its optical properties.** Highlights, shadows, the refracted image and transmitted light all come from the same surface shape.

**The falsifying prediction** is in section 11. In short: raise one body's restitution and its rebound rises while its sparks, their light on nearby surfaces and its fracture all fall, by amounts tied to one number. If any of those four stays put, the combination is wrong or wrongly built.

---

## 2. The shared world

### 2.1 Dimensions and scale

- **Mechanics:** planar. Position (x, y) in metres, angle θ, velocity v, angular velocity ω.
- **The cell's faces:** solid bodies ride clear of the front and back faces and feel no friction from them. Liquid wets both faces and is dragged by them (section 6).
- **Optics:** three-dimensional. Lights sit at (x, y, z). The viewer looks straight down z, orthographically.
- **Units:** SI throughout. One given number, the **scene scale** (metres per scene width), ties the display to the world.

The scene scale is the strongest character control in the whole set. Gravity-driven times grow as the square root of size (textbook: fall time is √(2H/g), slosh period for a shallow tank is about 2W/√(gH)).

| Scene height taken as | Time to fall the full height | What it reads as |
|---|---|---|
| 2 cm | 0.06 s | A flick. Too fast to follow. |
| 20 cm | 0.20 s | Tabletop. Brisk, readable. |
| 2 m | 0.64 s | Room scale. Weighty. |

An author who wants "heavier" changes the scale, not the gravity or a speed multiplier. Everything else rescales with it consistently.

### 2.2 Given from outside

- Live readings, each a value over simulation time.
- Events, each with an identity, a simulation time, a position and a magnitude.
- The scene's bounds and any positions the outside moves directly (walls, anchors, lamps).
- Authored content: bodies, their materials, the media's properties, lights, the liquid's inlet.
- Gravity, a vector in the plane. It may be zero.

### 2.3 Determined by the models

Every position, velocity, angle and spin of a dynamic body. Every contact, its impulse and its order. Which bonds break. How many particles a contact ejects, how fast, how hot. Every temperature after heating. The liquid's surface shape and level. Every radiance value drawn.

### 2.4 Material properties

A body's material is one record. Each property is read by a shared law, never by a pairing.

| Property | Unit | Read by |
|---|---|---|
| Density | kg/m³ | Mass, inertia, buoyancy |
| Size and drag shape factor | m, – | Media |
| Restitution e | – | Contact |
| Friction μ | – | Contact |
| Fracture energy G_c | J/m² | Contact energy |
| Ejecta yield, grain size, spark temperature | –, m, K | Contact energy |
| Specific heat c, emissivity ε | J/(kg·K), – | Thermal state, light |
| Albedo, roughness, refractive index, absorption | –, –, –, 1/m | Light |

A medium's record is density, viscosity, heat-transfer coefficient and a velocity field.

---

## 3. Time

**Covers:** determinism, frame-rate independence, timeline, one-shot trigger, object persistence, resizing the scene.

These six are not effects. They are conditions every other model must meet, so the time model is chosen first and every later option is screened against it.

### Options

**T1 (B) — fixed step, input log, checkpoints and replay.**
The state advances by a pure function: next state = step(state, inputs falling in this step). The step length is constant. Every reading and event enters a log stamped in simulation time, and is applied in the step that contains its stamp. A view at any time draws the state at that time. Pausing takes no steps. Scrubbing to time t restores the nearest checkpoint at or before t and replays the log forward.
Sources: [Fiedler, "Fix Your Timestep"](https://gafferongames.com/post/fix_your_timestep/) for the fixed step and accumulator; [Catto, "Determinism"](https://box2d.org/posts/2024/08/determinism/) for what bit-identical results across machines actually require.

**T2 (B) — event-driven exact motion.**
Solve each body's flight in closed form up to its next collision, jump to that instant, apply the collision, repeat. The state at t is exact and no step exists. It breaks down on resting and sliding contact, where collisions accumulate without bound in finite time, and on any force without a closed-form trajectory (quadratic drag, a tether to a moving anchor, a rocking float).

**Rejected — step by the frame interval.** The result then depends on the frame rate. Not a model choice, a defect.

**Rejected — scrub backward by integrating in reverse.** Dissipation maps many pasts onto one present. A body at rest has no unique history. Backward motion can only come from stored state.

### Comparison

| | T1 fixed step and replay | T2 event-driven |
|---|---|---|
| Explains | Any force law; resting contact | Flight and isolated impacts, exactly |
| Idealizes | Inputs land on step boundaries; error shrinks with step length | Nothing in flight |
| Breaks down | Step too long for the stiffest thing in the scene | Rest, stacks, continuous forces |
| Composes | Every model is "advance one step" | Every model must supply a closed form |
| Cost at UI scale | Steps per second × work per step; backward scrub costs up to one checkpoint interval of replay | Number of collisions; unbounded at rest |

**Recommendation: T1.** T2 cannot hold a resting body, and most of this list rests at some point.

### What T1 demands of every other model

- **One-shot triggers.** An event is applied because of its place in the log, never because something read it. Reading it twice changes nothing.
- **Persistence.** Objects have stable identities and are processed in identity order. An object leaves only by a rule that is a function of state.
- **Randomness.** Every random draw is a function of (seed, event identity, index). No running generator whose position depends on what else happened.
- **No hidden state.** Whatever a solver carries between steps is state and is checkpointed. A replay that starts from a checkpoint missing the solver's carried impulses drifts from the original run.
- **No platform-varying arithmetic in the step.** Library sine, cosine and arctangent differ across platforms, and fused multiply-add changes rounding; Catto's post lists both and how they were removed.
- **Resizing.** Bounds are walls whose positions are given. A resize relocates a wall; it has no velocity of its own. Bodies the new wall overlaps are pushed clear by the contact model at a capped speed. *Mismatch with the list: an overlapped body must move, and a liquid's level changes with its tank's width because its volume does not.*

### Step length

Estimate: 240 steps per second, set by the stiffest tether and the fastest small particle. A scene at rest takes steps that change nothing, so its drawn frame need not be redrawn.

### Recognizing a failed implementation

- The same log played at 30 and 144 frames per second gives different collision order.
- Scrubbing back and forward again lands on a different state.
- A resting stack creeps.
- An event delivered twice fires twice.

---

## 4. Bodies and the forces on them

### 4.1 Rigid bodies

**Covers:** net force, inertia, superposition of forces.

There is one defensible model: planar Newton–Euler. Mass is density × outline area × thickness. Moment of inertia follows from the outline. Acceleration is the sum of forces divided by mass; angular acceleration is the sum of torques divided by inertia. Rotation is not optional: fracture, friction and off-centre impacts all need it.

Forces come from gravity, the medium, tethers and contacts. They add. Velocity changes continuously under any finite force. *Mismatch: a collision or an impulse event changes velocity in one step. That is the rigid-body idealization of a very short contact.*

Small particles (sparks, debris) are the same model with rotation and mutual collisions dropped, because they are smaller than a display sample and dilute. They receive forces and collide with bodies, walls and the liquid surface. Their push back on a large body is neglected.

### 4.2 The medium

**Covers:** damping to rest, the resisting force in "net force", wind field, falloff with distance, physical material, and buoyancy.

The list names damping, wind, resistance and material response as four things. Physically they are one: the force a fluid exerts on a body moving relative to it.

**The drag law (B).** For relative velocity w = (body velocity − medium velocity at the body):

> drag force = −(β·D + γ·D²·|w|)·w

D is the body's size across the flow. β and γ belong to the medium: β = 3π × viscosity, and γ ≈ ⅛π × density × drag shape factor. For a sphere in air these come to β ≈ 1.6×10⁻⁴ N·s/m² and γ ≈ 0.25 N·s²/m⁴ ([Taylor, *Classical Mechanics* ch. 2, as summarized in course notes](https://people.goshen.edu/~paulmr/physix/302/gco/2.1.php)). The linear term rules small slow things such as sparks. The quadratic term rules large fast things. A matching pair of terms resists spin.

**Buoyancy (B).** Upward force = medium density × g × displaced volume, applied at the centre of the displaced region (Archimedes, textbook). In air it is negligible. In liquid it floats, rights and rocks a body.

A body partly in liquid takes each medium's force in proportion to the part immersed.

**What this explains without further rules**

- Same wind, different materials: acceleration is force over mass, so a dense body barely stirs and a light one flies. Change one body's density and only that body changes.
- A spark and a block in the same gust: the spark's response time grows as D², so it follows the air almost at once while the block lags.
- Still air damps. Moving air pushes. There is no separate damping coefficient to disagree with the wind.

**A fact that will surprise authors.** Real air barely slows a dense body. A 5 cm block at 1 m/s decelerates at roughly 0.03 m/s² (estimate from the constants above). Rest comes mainly from contact and from tethers. An author who wants a thicker feel raises the medium's density and viscosity, which is honest physics for a different fluid. *Mismatch: fluid drag approaches rest and never reaches it. Exact rest in finite time comes from friction at a contact.*

#### Where the air's velocity comes from

**W1 (B) — a sum of elementary flows.**
Air velocity at a point = a uniform stream + the sum over sources. A source at position p with strength Q (m² of air per second, in the thin cell) blows radially outward at speed Q/(2π·r) at distance r, held constant inside a small nozzle radius. It is on for its duration. This is two-dimensional incompressible potential flow (textbook). Velocities add exactly because the flow equation is linear.
- Given: each source's position, strength and duration. Determined: the force on each body.
- Idealized: bodies do not disturb the air, and the air responds everywhere at once.
- Falloff: 1/r. Two particles at different places never feel the same velocity.

**W2 (B) — computed air on a grid.**
Solve incompressible flow over a grid with sources as inflow and bodies as boundaries ([Stam, "Stable Fluids"](https://history.siggraph.org/?p=116411)). It adds shelter behind obstacles, wakes and a finite spin-up. It also adds a full second state the size of the scene, and its usual advection scheme damps the flow numerically, which is itself an approximation to manage.

**W3 (C) — a force with a distance curve.** A vector applied straight to bodies, scaled by some function of distance. It supplies the result. It cannot say why materials respond differently without a multiplier per body.

| | W1 elementary flows | W2 grid air |
|---|---|---|
| Explains | Position, strength, duration, falloff, per-material response | The same, plus shelter and wakes |
| Idealizes | No shelter, instant response | Grid resolution, numerical damping |
| One intervention | Move the source: every body's force changes direction and size | The same, after a spin-up |
| Stays fixed | A body's velocity when the source is far off | — |
| Breaks down | A large body visibly failing to shelter a small one | Coarse grids smear a narrow gust |
| Cost | Bodies × sources per step | Grid cells × pressure iterations per step |
| Author control | Position, strength, duration, nozzle size | The same |

**Recommendation: W1.** Nothing on the list needs shelter, and W2's cost and second state buy only that. A directional wind is a source placed outside the scene. A jet with its own direction is the natural next elementary flow if authors ask for it.

*Mismatch: air velocities add, forces do not quite. Under quadratic drag, the force from two sources together is not the sum of each alone. Removing a source removes exactly its velocity.*

### 4.3 Tethers

**Covers:** attraction to a target, parenting, the return of fragments, and the continuity the list calls inertia.

**A1 (B) — spring and dashpot.**
Force on the body's attachment point = −k × (offset from anchor) − c × (velocity relative to anchor). A matching torsional pair holds orientation where wanted. The anchor is either a point given from outside, such as a live reading mapped to a position, or a material point of another body. If that body is dynamic it feels the equal and opposite force. Remove the anchor and the tether is gone: no force, and the body keeps its velocity.
- The body's own mass sets the response: natural frequency √(k/m), damping ratio c/(2√(k·m)). A heavier body on the same tether is slower and wobblier. That is the material dependence, with nothing added.
- Stiff tethers are integrated implicitly so they stay stable at a fixed step ([Catto, "Soft Constraints"](https://box2d.org/files/ErinCatto_SoftConstraints_GDC2011.pdf)). The infinitely stiff limit is a rigid joint.
- **Parenting is this model** with the anchor on the parent. The child lags, catches up and still leans in the wind by itself.

**A2 (B) — inverse-square attraction.**
Force toward the target falling as 1/r², softened near zero. For a gravity-like law, acceleration is independent of mass, so every material responds alike. It conserves energy, so a body orbits or overshoots forever unless something else dissipates. The pull is weakest when the body is farthest away, which is when a UI most needs it to move.

**A3 (C) — an easing curve toward the target.** It supplies the trajectory. A new target mid-flight needs special handling to keep velocity continuous, and no other force can act on the body meanwhile.

| | A1 spring–dashpot | A2 inverse-square |
|---|---|---|
| Explains | Arrival, overshoot, settling, lag behind a moving anchor | Orbits, slingshots |
| Needs | k (N/m), c (N·s/m), body mass | Source strength, softening length, some other dissipation |
| One intervention | Retarget mid-flight: velocity is continuous, path bends | The same |
| Stays fixed | Other bodies | Other bodies |
| Breaks down | Very long excursions, where a real spring would not stay linear | Arrival and rest |
| Author control | Frequency and damping ratio | Strength |

**Recommendation: A1**, for attraction, parenting and reassembly alike. One mechanism, three entries.

### 4.4 Contact

**Covers:** collision with an obstacle, restitution, projectile motion, friction, moved walls.

Two things need separating here: the **physical model** of contact, and the **method** that solves it.

**K1 (B) — rigid contact with restitution and friction.**
- Bodies do not interpenetrate. A contact pushes and never pulls.
- At impact, the separating speed along the normal = e × the approach speed (Newton's restitution, textbook).
- The tangential force is at most μ × the normal force (Coulomb, textbook). This produces sliding, rolling, spin from a glancing hit, and true rest.
- Formulated per step as impulses subject to those conditions ([Stewart and Trinkle 1996](https://iro.uiowa.edu/esploro/outputs/journalArticle/AN-IMPLICIT-TIME-STEPPING-SCHEME-FOR-RIGID/9984240862302771)).

**K2 (B) — compliant contact.**
Bodies overlap slightly and a spring-and-damper force pushes them apart: force = k·δ^1.5 + λ·δ^1.5·(rate of δ), δ being the overlap ([Hunt and Crossley 1975](https://www.citedrive.com/en/discovery/coefficient-of-restitution-interpreted-as-damping-in-vibroimpact)). Restitution is no longer a constant. It emerges from the damping and falls as impact speed rises, as in real materials. Contact is then one more force that adds to the rest, with no solver.

**K3 (C) — reflect the velocity at a boundary.** Flip the normal component and scale it. No friction, no rotation, no resting, no moving walls.

| | K1 rigid | K2 compliant |
|---|---|---|
| Explains | Bounce, friction, spin, stacking, rest | The same, plus speed-dependent bounce and finite contact time |
| Idealizes | Contact is instantaneous; e is a constant of the material | Materials much softer than real, or the step must be tiny |
| Needs | e, μ per material | Stiffness, damping, μ per material |
| Contributes to the world | Per contact: point, time, impulse, dissipated energy | The same, integrated over the contact |
| One intervention | Raise e: every rebound rises in the same ratio | Raise damping: rebounds fall, most at high speed |
| Stays fixed | Flight between contacts; bodies that never touch | The same |
| Breaks down | Many simultaneous impacts, where the order of resolution shows | Hard materials: contact lasts far less than a step |
| Cost at UI scale | Contacts × solver passes per step | Steps per second, driven up by stiffness |
| Author control | Bounciness, grip | Bounciness indirectly, squish |

**Recommendation: K1.** K2 with believable hardness needs steps of microseconds (estimate), and softening it until the step is affordable makes every body visibly spongy.

**Is a restitution coefficient a result supplied as input?** No. Rebound *speed* is determined: it is e times an approach speed the dynamics produced, and rebound direction and spin come from friction and geometry. The coefficient is the one number left of the compliant model when contact time goes to zero. *Mismatch: sliding friction and drag also slow a driven body, not only obstacles.*

**Combining two materials.** Friction = √(μ₁·μ₂). Restitution = e₁·e₂, so the lossier material governs and a superball does not bounce off clay. These are conventions computed from each material's own property. There is no table of pairs.

**Rest.** Below a small approach speed, restitution is taken as zero. Without that, a bouncing body makes infinitely many bounces in finite time. The threshold is a regularization. It is a fixed speed of the world, chosen small against the speeds in the scene, and never read from a view.

**Moved surfaces.** A surface the outside moves continuously is a kinematic body: its velocity enters the contact, so a rising floor launches what it carries. Each step tests against where surfaces are now. Fast small bodies are swept along their path so they cannot skip through a thin wall between steps.

#### Solving K1

- **Sequential impulses with substeps and soft contact (recommended method).** Impulses are the unknowns, so each contact's impulse and energy loss come out directly. Sources: [Catto 2006](https://box2d.org/files/ErinCatto_SequentialImpulses_GDC2006.pdf); the solver comparison in [Catto, "Solver2D"](https://box2d.org/posts/2024/02/solver2d/); many small steps beating many iterations, [Macklin et al. 2019](https://diglib.eg.org/handle/10.1145/3309486-3340247).
- **Position-based with compliance.** Same physical model, positions solved first and velocities derived ([Müller et al. 2020](https://matthias-research.github.io/pages/publications/PBDBodies.pdf)). Equally valid. Impulses must be recovered afterwards.

#### Existing engines

Open 2D rigid-body engines implement K1, joints and swept collision. [Box2D v3](https://box2d.org/posts/2024/08/determinism/) documents cross-platform determinism. [Rapier](https://rapier.rs/docs/user_guides/javascript/determinism) offers it in specific builds, and its guide and its JavaScript README disagree on which, so that needs checking before relying on it.

Where an engine fits: bodies, contact, friction, restitution, joints. Where it stops: it has no medium, liquid, thermal state or light. To serve this combination an engine must allow a custom force every substep, expose each contact's impulse and pre-contact velocity, and snapshot its whole state including what its solver carries between steps. Its built-in velocity damping and its sleeping must be off, since the first replaces the medium with a C and the second changes results.

### Recognizing a failed implementation of section 4

- Two bodies of different density move identically in a gust.
- Removing a target stops the body.
- Retargeting mid-flight makes a visible kink in speed.
- A ball rolls without spinning, or slides forever on a rough floor.
- Removing an obstacle changes the motion of a body that never touched it.

---

## 5. What a contact's energy becomes

**Covers:** fracture, reassembly, collision emission, cooling, and the thermal half of emissive events.

The list presents these as separate effects. They share one cause. A contact with restitution below one, or with friction, removes kinetic energy from the pair. That energy goes somewhere. Deciding where is the model.

**The dissipated energy of a contact** is computed from quantities the contact model already has: the impulse, and the relative velocity at the contact point before and after. It is exact for the step. It is zero for a perfectly elastic, frictionless contact.

*Mismatch with the list: emission depends on the impulse together with the approach velocity and the two materials, not on the impulse alone.*

The energy is spent in a fixed order:

1. **Fracture**, if the struck material can break and the energy suffices.
2. **Ejecta**: a material fraction of what remains leaves as hot particles.
3. **Heat** in the two bodies: the rest. In a body of ordinary size this raises temperature too little to see, which is correct.

### 5.1 Fracture

**F1 (B) — bonded fragments with a fracture energy.**
A breakable body is a set of cells that tile its outline, joined along their shared edges. While intact it is one rigid body. Creating new surface costs energy: G_c × crack length × thickness (the Griffith criterion, textbook). At a contact, bonds break nearest the contact point first, until the dissipated energy can pay for no more. A tap breaks nothing. A hard hit breaks many.
- Each released fragment starts with the velocity of the point of the parent it occupied: parent velocity + parent spin × offset, and the parent's spin. Momentum and angular momentum of the whole are unchanged by the split.
- **Which resolution sets what.** The contact is first resolved against the intact body. The energy that resolution would dissipate decides how many bonds break. If any break, that resolution is discarded: the fragments are released with the parent's velocity field from before the contact, and the contact is resolved again against them. The struck fragment takes the blow and passes it on through its neighbours. Scatter comes from the collision. No outward kick is added.
- **How fracture is paid for.** The fracture energy is a debt on the fragments. Their contacts yield no ejecta and no heat until the energy those contacts dissipate has covered it. Kinetic energy lost at contacts therefore always equals fracture energy + ejecta energy + heat, and a body that breaks throws fewer sparks than one that does not, by its fracture energy.
- An outside "shatter" event is an impulse event at a point with an energy. It goes down the same path.
- Given: the cell pattern, G_c. Determined: which bonds break, every fragment's motion.
- The pattern can be authored or generated from a seed. A pattern centred on the impact point, as in [Müller, Chentanez and Kim 2013](https://history.siggraph.org/?p=108389), looks better because cracks radiate from the blow.

**F2 (B) — cracks from computed stress.**
Treat the body as elastic, compute its stress field and open cracks where stress exceeds strength ([O'Brien and Hodgins 1999](https://history.siggraph.org/?p=116390)). Crack paths are determined, not authored. It needs a deformable-solid solver and a mesh that changes as cracks grow.

**F3 (C) — scripted burst.** Replace the body with pieces flying outward from a centre. It supplies the velocities. The pieces do not carry the parent's motion and a gentle tap shatters as readily as a hard hit.

| | F1 bonded fragments | F2 stress cracks |
|---|---|---|
| Explains | Whether it breaks, how much, where first, fragment motion | The same, plus crack paths |
| Idealizes | Crack paths are the cell edges | Material is uniform and elastic |
| One intervention | Hit harder: more bonds break | The same, with different paths |
| Stays fixed | Total momentum before and after | The same |
| Breaks down | Cells large enough to read as tiles | Small bodies, where the mesh dominates cost |
| Cost | Bonds near the contact, then ordinary bodies | A deformable solve every step |
| Author control | Toughness, cell size | Strength, stiffness |

**Recommendation: F1.** At the size of a small UI element the eye reads how many pieces, how fast and which way. It does not read the exact crack path (my judgment, not measured).

### 5.2 Reassembly

**R1 (B) — tethers home, then the bond re-forms.**
Each fragment's slot stays fixed in the parent's frame. The parent persists as that frame, held wherever the parent was held. Reassembly attaches a tether (section 4.3, with its torsional part) from each fragment to its slot. Every other force keeps acting, so fragments arc home through wind and gravity on continuous paths. When a fragment is within a short capture distance of its slot and nearly still relative to it, the bond re-forms and the pieces merge, conserving momentum.
- Determined: the paths and the arrival. The slot is where the tether's force vanishes, so "at rest in the original position" is the equilibrium of the dynamics, not a supplied end state.
- A hidden dependency to respect: under gravity a spring sags by weight/k. The capture distance must exceed that sag and stay below one display sample, or the last hop is visible.

**R2 (C) — play the fracture backward.** It supplies the trajectories. Anything that changed since the break, such as wind or a moved parent, makes it wrong.

Only R1 is defensible as B.

*A decision, flagged: fragments tethered to the same parent frame do not collide with each other, exactly as the cells of an intact body do not. Tightly fitting rigid pieces cannot all slide home through one another, and would jam. They still collide with everything else. This rule is keyed to being joined to one frame, not to any pair of materials.*

### 5.3 Ejecta

**E1 (B) — particles paid for from the energy budget.**
Of the energy left after fracture, a material fraction (the ejecta yield) leaves as particles. Each particle is a grain of the material at its spark temperature, which is physically near its melting point. Each needs heat (mass × specific heat × temperature rise) and kinetic energy. So:

> ejected mass = yield × remaining energy ÷ (heat per kg + kinetic energy per kg)

The count is ejected mass over grain mass. Particles start at the contact point. Their velocities are the contact point's velocity plus a share of the relative velocity, thrown into the half-space off the surface and biased along the direction of slip, as grinding sparks are. Spread in size and direction comes from draws keyed to the contact and the particle's index.
- Given: yield, grain size, spark temperature. Determined: how many, how fast, which way, how hot.
- A harder or more glancing hit makes more sparks and faster ones. An elastic hit makes none.
- Idealized: ejected mass and momentum are negligible against the body and are not deducted from it. Only the energy is.

**E2 (B) — reactive sparks.** Real metal sparks keep burning in air and can brighten and fork after leaving. Modelling that needs oxidation chemistry. It would mostly change the last part of a spark's life.

**E3 (C) — a fixed burst per collision.** A set number of particles with a preset speed and lifetime, perhaps scaled by impulse. It supplies the output.

**Recommendation: E1.** E2's extra is small at this size (my judgment) and costs a chemistry model.

### 5.4 Temperature and glow

Every body and particle has a temperature. Heating adds energy: a share of contact energy, or an outside heating event of a given size. Heating twice adds twice; it does not restart a clock.

**H1 (B) — convective cooling only.**
Rate of heat loss = h × surface area × (temperature − ambient). Temperature decays exponentially with time constant density × specific heat × volume ÷ (h × area), valid while the body is small enough to be at one temperature ([lumped capacitance, Biot number below about 0.1](https://web.me.iastate.edu/tsippel/htlab/l3-transient-conduction.html)). The time constant grows with size, so large embers outlast small sparks. h belongs to the medium.

**H2 (B) — convection plus radiation.**
Add the Stefan–Boltzmann loss: ε × σ × area × (T⁴ − ambient⁴) (textbook). The same emissivity ε then sets both how brightly the body glows and how fast glowing cools it. For a millimetre spark near 1500 K the two losses are of similar size (estimate), so radiation is not a refinement there.

**H3 (C) — brightness as a function of age.** A fade curve or a colour ramp over a lifetime. It supplies the decay. Reheating has to be faked by resetting the age.

**Light from temperature (both B options).** Emitted colour and intensity follow the black-body spectrum at the body's temperature, scaled by ε (Planck, textbook). Visible glow begins near 800 K. Brightness climbs much faster than temperature, so a cooling spark goes white, yellow, orange, dull red and dark, and it dims faster than it cools.

| | H1 convection | H2 convection + radiation |
|---|---|---|
| Explains | Decay, size dependence, medium dependence, reheating | The same, plus the fast early dimming of very hot matter |
| Idealizes | Glow costs the body no energy | Uniform temperature within the body |
| One intervention | Double the grain size: twice the glow time | The same; raise ε: brighter and shorter-lived |
| Stays fixed | Motion. Forces do not change the rate. | The same |
| Breaks down | Very hot small particles | Large bodies heated at one spot |
| Cost | One closed-form update per hot object per step | One small nonlinear update per hot object per step |

**Recommendation: H2.** H1 lets a body emit light without paying for it, so the light model and the thermal model would each own a piece of one fact.

*Mismatch: the state is temperature, not time since heating. The cooling rate does not depend on forces, but it does depend on the medium: a spark that enters liquid goes dark almost at once.*

**When a particle leaves.** It is removed when it has cooled below the temperature at which matter glows visibly, a fixed constant of the world, and has come to rest or left the bounds. The rule reads world state only. It must not read exposure or anything else belonging to a view, or two views of one simulation would disagree. A cold grain smaller than a display sample reflects too little to be seen.

### Recognizing a failed implementation of section 5

- Sparks at a perfectly elastic contact.
- The same spark count from a tap and a slam.
- Fragments that start from rest, or from the parent's centre.
- A second hit on a glowing body that restarts its fade instead of brightening it.
- A visible snap as the last fragment arrives.

---

## 6. Liquid

**Covers:** conservation of volume, superposition of waves, displacement and buoyancy, settling at a level.

**What is given and what is determined.** The reading gives the liquid's **inventory**: how much liquid exists. The level is determined. Handing the model a target level, or a rest height for the surface to spring toward, supplies the result.

### Options

**Q1 (B) — linear potential-flow waves by standing modes.**
For a rectangular tank of width W:
- **Mean depth is algebra.** H = (liquid inventory + volume of everything submerged) ÷ tank floor area. No dynamics touch it.
- **The surface** is H plus a sum of standing waves, cos(n·π·x/W) for n = 1, 2, 3… Each integrates to zero across the tank. Waves therefore cannot change the volume, to rounding.
- **Each mode is a damped oscillator.** Its frequency obeys ω² = (g·k + σ·k³/ρ)·tanh(k·H) with k = n·π/W, the dispersion relation of gravity–capillary waves in finite depth (textbook; the modal treatment of tanks is standard in the sloshing literature, e.g. Faltinsen and Timokha, *Sloshing*, and Ibrahim, *Liquid Sloshing Dynamics*, neither opened this session). Its amplitude decays at 2·ν·k² in the bulk ([Lamb's result](https://arxiv.org/pdf/0704.3352)), plus the drag of the cell's two wetted faces, of order √(ν·ω/2) ÷ cell depth (the oscillating boundary layer, textbook; the factor of order one is an estimate).
- **A disturbance** is a pressure or a volume source at the surface. It is projected onto the modes and added. A second disturbance adds to whatever is there. Superposition is exact because the equations are linear.
- **Each mode advances in closed form** over a step, so the liquid is exactly frame-rate independent and stable at any step.
- **Changing the reading.** New liquid enters at the inlet as a local mound of exactly the added volume, while H rises by that volume over the floor area. The mound collapses into waves and the surface settles at the new H. The inventory equals the reading at every instant, and the level gets there by dynamics.
- **A moved wall** squeezes or stretches the liquid uniformly, which is how an incompressible fluid answers a slow piston. Amplitudes scale to keep the volume.
- **An accelerated or tilted tank** forces the modes directly, so a tank tethered to a moving parent sloshes.

**Q2 (B) — shallow-water equations on a row of columns.**
Depth h and flow h·u per column, in conservation form: the change of h is the difference of flows in and out, and the change of h·u includes the pressure term ½·g·h². A conservative scheme keeps volume to rounding. It handles sloped beds, dry patches, a moving wall as a true piston and large sloshes that steepen into bores. Its defining assumption is that every wave is long compared with the depth, so every wave travels at √(g·h). There is no dispersion.

**Q3 (B) — the full fluid, by particles or a grid.**
Solve incompressible flow in the plane, for instance with [position-based fluids](https://history.siggraph.org/?p=108378). Any container, pouring, splashing and droplets come out. Displacement and buoyancy emerge without being modelled. Volume is held only to the solver's tolerance, and a resting pool of particles never quite stops moving (estimate).

**Q4 (C) — a row of springs.** Each column is sprung to a rest height and coupled to its neighbours. The rest height is the level, supplied. All waves travel at one speed. Volume holds only by accident.

**A method note.** Real-space dispersion kernels ([Tessendorf's iWave](https://jtessen.people.clemson.edu/reports/papers_files/Interactive_Water_Surfaces.pdf); [Canabal et al. 2016](https://graphics.pixar.com/library/DispersionKernels)) solve Q1's physics on a grid and cope with obstacles and odd container shapes. They are the route to take if Q1's rectangle proves too narrow. Canabal et al. report that the original iWave kernel underestimates wave speed.

### Comparison

| | Q1 standing modes | Q2 shallow water | Q3 full fluid |
|---|---|---|---|
| Explains | Volume, level, waves, dispersion, exact superposition, slosh | Volume, level, long waves, bores, dry beds, sloped beds | Everything, including spray |
| Idealizes | Small waves, rectangular tank, no spray | All waves long, no dispersion, no spray | Numerical compressibility |
| Volume | Exact by construction | Exact by scheme | To tolerance |
| One intervention | Drop a body in: level rises by its submerged volume over the floor area | The same | The same, emergent |
| Stays fixed | Inventory, whatever the waves or the light do | The same | Approximately |
| Breaks down | Wave height near the depth; a nearly empty tank; a non-rectangular tank | Deep tanks, short ripples | Rest; small display sizes |
| Cost at UI scale | Modes × surface samples per frame | Columns per step, with a step limit | Particles × neighbours × iterations |
| Author control | Viscosity, cell depth, surface tension, inlet | Viscosity, bed shape | Viscosity, particle size |

### Recommendation: Q1

The deciding difference is one a viewer sees at normal speed. With dispersion, a splash spreads into a train of ripples that sort themselves by wavelength. Without it (Q2), a splash becomes two fixed-shape humps that travel to the walls and back unchanged. The first reads as water. Q1 also makes the list's two liquid entries exact instead of approximate: volume cannot drift, and waves add linearly.

Q2 is the better model for a nearly empty or sloped container and for violent sloshing. Q3 is the only one with spray. If either is needed later, it replaces Q1 whole; the two should not run side by side.

**What sets the settling time.** Bulk viscosity alone is almost nothing. The slowest mode of water in a 10 cm tank would take about eight minutes to fall to a third (2·ν·k² ≈ 0.002 per second, from the formula above). The cell's faces do the real damping. For the same tank in a cell 5 mm deep, face drag gives roughly 0.6 per second, so a slosh dies in a few seconds (estimate). Two controls follow: cell depth and viscosity. A shallower cell or a thicker liquid settles sooner. Short ripples always die before long sloshes.

Q1 has no spray. If spray is wanted, the known extension keeps a height field and adds particles that trade volume with it ([Chentanez and Müller 2010](https://matthias-research.github.io/pages/publications/hfFluid.pdf)); the inventory must then count airborne liquid.

### How the liquid joins the world

- **It is a medium.** A body in it takes buoyancy and drag from section 4.2 with the liquid's density and viscosity, against the liquid's own velocity under the waves. A float bobs and drifts. A sinker slows sharply at entry.
- **Bodies displace it.** The submerged volume enters the mean depth by algebra. Its rate of change is a local source, so entry throws a wave.
- **Particles** crossing the surface change medium: drag jumps, cooling jumps, and their momentum makes a small disturbance.
- **Air** presses on the surface as it does on bodies, so a strong gust ruffles it. Under realistic air this is faint (estimate).
- **Light** reads the surface shape and nothing else. Lighting cannot alter the volume because no path leads from light to inventory.

*An idealization to watch: the liquid pushes bodies through buoyancy and drag, and bodies push the liquid through displacement. The two are not derived from one pressure field, so energy in a bobbing float is not exactly conserved. The sign of failure is a float whose bobbing grows.*

### Recognizing a failed implementation

- The mean level moves while waves pass.
- A sunk body leaves the level unchanged.
- A second splash replaces the first instead of adding to it.
- A change in the reading moves the whole surface up as a flat line.
- All ripples travel at one speed.

---

## 7. Light

**Covers:** lighting, refraction, emissive event, shadows, superposition of light, the falloff of light with distance.

### Options

**L1 (B) — geometric optics over the relief.**
Each body has a thickness profile, hence a surface normal at every point. Each has optical properties (section 2.4). For each display sample the radiance toward the viewer is the sum of:

- **Its own glow**, from temperature (section 5.4).
- **Direct light from each source:** source intensity ÷ distance², × the cosine of incidence, × the surface's reflectance, × visibility. Reflectance is a diffuse term plus a microfacet specular term with Fresnel reflection ([Walter et al. 2007](https://www.cs.cornell.edu/~srm/publications/EGSR07-btdf.html)). The specular term is the highlight.
- **Visibility** is a ray from the sample toward the source, tested against the relief. Opaque relief blocks it. That is the shadow, and its direction and length follow the lamp's position and height.
- **Mirror reflection** of the surroundings, weighted by Fresnel. The surroundings are given.
- **For a transparent body, what lies behind it.** The viewing ray bends at the surface by Snell's law, crosses the thickness and lands on the backdrop displaced by thickness × the tangent of the refracted angle. Colour is attenuated by exp(−absorption × path) (Beer–Lambert, textbook).
- **Light transmitted to the backdrop.** A source's rays bend through the same surface by the same law. Where they converge the backdrop brightens and where they spread it dims, in proportion to how the surface maps area. That is the caustic, and the tinted patch beneath coloured glass. An image-space way to compute it exists ([Shah, Konttinen and Pattanaik 2007](https://stars.library.ucf.edu/facultybib2000/7635)).

Sources are lamps (given position and intensity), emissive events (given position, power and duration) and hot matter (determined). Contributions add in linear radiance. One display transform, exposure and tone, comes last.

Light exerts no force. Radiation pressure is real and many orders of magnitude too small to matter here (textbook).

**L2 (B) — light transport within the plane.**
Treat light as rays confined to the plane, with bodies as in-plane obstacles and lenses ([Jarosz et al. 2012](https://cs.dartmouth.edu/~wjarosz/publications/jarosz12theory.html)). It gives soft in-plane shadows, shafts of light and in-plane caustics. It has no viewer-facing surface, so it has no highlights, no reflections and no refracted image.

**L3 (B) — full path tracing of the relief.** L1 plus light bouncing between surfaces. It adds colour bleeding and multiple-bounce caustics at many times the cost, with noise to manage.

**C options to recognize:** a blurred offset copy as a shadow (ignores lamp height and relief); a highlight painted on the sprite (does not move with the lamp); a background offset proportional to the normal with no thickness or refractive index; a blur as glow, which lights nothing nearby; [Schlick's formula](https://diglib.eg.org/handle/10.2312/6905) in place of the Fresnel equations. The last is very close visually, and the exact form costs little at this sample count (estimate).

### Comparison

| | L1 relief optics | L2 in-plane transport | L3 path tracing |
|---|---|---|---|
| Explains | Highlights, reflections, shadows, refracted image, transmitted light, lit surroundings of an event | In-plane shadows, shafts, in-plane caustics | L1 plus interreflection |
| Idealizes | One bounce; no light between bodies | The viewer | Nothing visible |
| Move the lamp | Highlights, shadows and caustics move; the refracted image does not | Shadows and shafts move | As L1 |
| Move the glass | The refracted image and the caustic both move | Caustic moves | As L1 |
| Breaks down | Deep relief, where interreflection would show | Any glossy or transparent face seen from the front | Interactive budgets |
| Cost at UI scale | Samples × nearby sources × shadow-ray length | Samples × directions | L1 × hundreds |
| Author control | Lamp position, height, colour; roughness; index; tint; exposure | Lamp position, colour | As L1 |

**Recommendation: L1.** It is the only option that produces every optical entry on the list, and the split the list asks for falls out of it unprompted: the refracted image depends on the surface and the viewer, the transmitted light on the surface and the lamp. Both are Snell's law, applied to two different rays.

### Points of composition

- **The liquid's relief.** The liquid sheet has the cell's thickness in its bulk and rounds off at the free surface over about one capillary length (√(σ/(ρ·g)), near 3 mm for water, textbook). As waves move the surface, that rounded lip carries a highlight and a band of refraction along with it. A body seen through liquid is tinted by the liquid in front of it.
- **Emissive events and sparks** are sources close to the surfaces. Distance-squared falloff confines their light to their neighbourhood. A source's contribution is dropped where it falls below one display step, which changes no drawn value.
- **Superposition** holds in linear radiance. *Mismatch: after the display transform, removing one source does not subtract a fixed amount from a pixel.*
- **Cost follows motion.** Nothing in the drawn frame changes while the world is at rest and lamps are still.

### Recognizing a failed implementation

- Moving a lamp shifts the image seen through glass.
- Moving the glass leaves its patch of transmitted light behind.
- A shadow that keeps its length as the lamp rises.
- A spark that glows but leaves the surface beside it dark.
- Any body whose motion changes when a lamp moves.

---

## 8. Conflicts resolved

**Double ownership.** Each of these was one physical fact named more than once.

| Fact | Named in the list as | Single owner |
|---|---|---|
| Force from a fluid on a body | Damping, resisting force, wind, falloff, physical material | The medium (4.2) |
| A pull toward a point | Attraction, parenting, reassembly | The tether (4.3) |
| Energy lost at a contact | Restitution, fracture, collision emission, heating | The contact's dissipated energy (4.4, 5) |
| How bright hot matter is | Cooling, emissive event, collision light | Temperature (5.4) |
| How much liquid there is | Conservation of volume, the level | The inventory (6) |
| How a surface bends light | Refraction, transmitted light, highlights | The relief and Snell's law (7) |
| What happened at a given time | Determinism, frame-rate independence, timeline, one-shot | The input log (3) |

**Incompatible assumptions, and the ruling.**

- *Planar mechanics against three-dimensional light.* Resolved by the thin cell: motion is confined to the plane, relief gives light its third dimension.
- *Rigid bodies against fracture.* A breakable body is rigid until a contact pays for a crack. Its elasticity is not modelled.
- *"Rest" against viscous damping.* Fluids only approach rest. Contact friction and a restitution cut-off give true rest.
- *"Volume set only by the reading" against displacement.* The inventory follows the reading. The level also carries submerged bodies.
- *"Same cooling rate whatever the forces" against media.* Forces do not enter. The medium does.

**Hidden dependencies a builder must respect.**

- Checkpoints must include what the contact solver carries between steps.
- Tether stiffness, fragment weight and capture distance are linked (5.2).
- The restitution cut-off sets how a bouncing body comes to rest; set too high, bodies stick.
- Ejecta draws are keyed to contact identity, which therefore must be stable across replay.
- Particle removal must depend on world state alone, never on exposure or any other view setting (5.4).

**Was any result supplied as an input?**

| Result | Calculated from |
|---|---|
| Rebound speed and direction | Approach velocity, e, friction, geometry |
| A body reaching rest | Friction, restitution cut-off, drag |
| Arrival at a target | Tether force, mass, every other force acting |
| Fragments home and still | Tether equilibrium, then a short-range bond |
| Which bonds break | Contact energy against fracture energy |
| Spark count, speed, heat | Contact energy, yield, grain, spark temperature |
| How a glow fades | Temperature under convective and radiative loss |
| The liquid's level | Inventory, submerged volume, tank floor |
| Where a highlight or shadow falls | Lamp position, relief, viewer |

---

## 9. What a viewer perceives, and what an author tunes

**Readable at normal speed in a small element**

- How many times a body bounces and how fast the bounces shrink.
- Spin picked up from a glancing hit.
- Which things a gust carries and which it leaves.
- Overshoot and wobble on arrival at a target.
- The arc of sparks and their run from white through orange to dark.
- A level that swells from the inlet, overshoots and settles.
- A highlight sliding as a lamp moves; a shadow swinging and lengthening.

**Not readable, so not worth extra precision**

- Exact crack paths.
- The exact shape of the drag law between its two regimes.
- Fresnel to the last percent.
- Second-bounce light.

**On a very coarse sample grid** shape detail drops out first: highlights, refraction offsets and crack patterns fall below a sample. What remains is colour and brightness over time, and position. The models do not change. Light gets cheaper, since its cost is per sample, and the mechanical models' share of the character rises.

**Where the combination gets its character**

| Control | Effect across systems |
|---|---|
| Scene scale | Every gravity-driven time at once: fall, bounce rhythm, slosh period |
| Medium density and viscosity | How hard wind pushes, how soon things drift to rest, how far sparks fly |
| Material density | Weight in wind, wobble on a tether, floating or sinking |
| Restitution, friction | Bounce and grip, and through them how much is left for sparks |
| Fracture energy | Fragile or tough |
| Yield, grain size, spark temperature | How many sparks, how long they last, how white they start |
| Tether frequency and damping | Snappy, springy or lazy arrival |
| Liquid viscosity, cell depth, surface tension | Ringing water or settling syrup; how fine the ripples |
| Lamp height, roughness, exposure | Long or short shadows, tight or broad highlights, how much glow registers |

**Changing a live reading mid-motion** is safe everywhere, for one reason. A reading only ever sets a given: an anchor's position, a source's strength, an inventory. The state it acts on is untouched, so motion continues from where it was.

---

## 10. Cost at UI scale

All estimates. Assumed scene: tens of bodies, a few hundred particles at peak, one tank, a handful of lamps.

| Model | What dominates |
|---|---|
| Time | Steps per second; replay length on a backward scrub |
| Bodies, media, tethers | Linear in bodies; negligible |
| Contact | Number of simultaneous contacts × solver passes; a pile of fresh fragments is the peak |
| Contact energy | Particle count at the moment after a hard hit |
| Liquid | Modes × surface samples; small |
| Light | Display samples × sources in range × shadow-ray length. The largest term by far, and the only one tied to display size |

Three properties keep this in hand without leaving B. Light sources are dropped beyond the range where they change a drawn value. Particles leave when cold and still. A world at rest redraws nothing.

---

## 11. Predictions that could falsify the combination

### The main one: one number moves four systems

Drop a spark-yielding body from height h₀ onto a fixed floor, with no spin and no friction. Then raise its restitution and repeat. Neglect air drag.

**Case 1: the body does not break** (unbreakable, or the hit is below its fracture threshold).

- Rebound height is exactly e² × h₀.
- The first impact dissipates exactly (1 − e²) × m × g × h₀.
- Kinetic energy of ejecta + heat in ejecta + heat in the bodies equals that figure.

**Case 2: the body breaks.** The rebound formula no longer applies, because the contact is resolved against fragments (5.1). What holds instead:

- At every instant, mechanical energy of the fragments + fracture surface energy + energy given to ejecta + heat in the bodies = m × g × h₀.
- Fracture surface energy never exceeds what the intact body's contact would have dissipated, (1 − e²) × m × g × h₀.
- Followed to rest, the broken body yields less ejecta energy and heat than the same body made unbreakable, by exactly its fracture energy.

So as e rises: an unbroken body bounces higher, fewer bonds break, fewer and slower sparks leave, and nearby surfaces are lit less. At e = 1 there are no sparks, no heat and no fracture at all.

**It is falsified if** sparks or their light stay the same when restitution changes, if the energies on the left ever sum to more than m × g × h₀, or if a body that spent the budget on fracture still throws the full shower of sparks.

### Secondary predictions

- **One medium, three effects.** Move the same collision under the liquid surface. Its sparks stop within a few grain widths, go dark far sooner, and their light on the backdrop takes the liquid's tint. All three follow from the medium's density, heat-transfer coefficient and absorption. If only one changes, the medium is not shared.
- **Displacement without volume change.** Lower a body into the tank. The settled level rises by submerged volume ÷ floor area; the inventory is unchanged; raising the body restores the level exactly.
- **Two rays, one surface.** As a wave passes, the refraction band at the liquid's lip moves. Swing the lamp and that band stays while its highlight and the shadow below move.
- **Wind sorts by size.** In one gust, particles reach the air's speed almost at once and large bodies barely start. The response time grows as size squared. Small sparks therefore both travel farther on the wind and die sooner.
- **Fracture in flight.** A spinning body broken mid-air: its fragments' centre of mass continues on the parent's parabola, and their total angular momentum equals the parent's.

---

## 12. Coverage: every entry on the list

| Entry | Model | Where the wording and the physics differ |
|---|---|---|
| Attraction to a target | Tether (4.3) | — |
| Collision emission | Contact energy (5.3) | Depends on approach velocity and materials too, not impulse alone |
| Collision with an obstacle | Contact (4.4) | Friction and drag also decelerate a driven body |
| Conservation of volume | Liquid (6) | The level also carries submerged bodies |
| Cooling | Temperature (5.4) | State is temperature, not elapsed time; the medium changes the rate |
| Damping to rest | Medium (4.2), contact (4.4) | Fluid drag only approaches rest; friction reaches it |
| Determinism | Time (3) | — |
| Emissive event | Light (7), temperature (5.4) | A given lamp has a given duration; hot matter's duration is determined |
| Falloff with distance | Medium (4.2), light (7) | — |
| Fracture | Contact energy (5.1) | Fragments also inherit the parent's spin |
| Frame-rate independence | Time (3) | Inputs land on step boundaries |
| Inertia | Bodies (4.1) | Collisions and impulse events change velocity in one step |
| Lighting | Light (7) | — |
| Net force | Bodies (4.1), medium (4.2) | — |
| Object persistence | Time (3) | Cold, resting particles are removed by a rule on world state |
| One-shot trigger | Time (3) | — |
| Parenting | Tether (4.3) | A child lags its parent; rigid following is the stiff limit |
| Physical material | Medium (4.2) | — |
| Projectile motion | Bodies (4.1), contact (4.4) | — |
| Reassembly | Tether (4.3), bonds (5.2) | The last sub-sample distance is closed by the bond |
| Refraction | Light (7) | — |
| Resizing the scene | Time (3), contact (4.4) | Overlapped bodies move; liquid level changes with width |
| Restitution | Contact (4.4) | Zero below a small approach speed |
| Superposition of forces and light | Bodies (4.1), light (7) | Wind adds in velocity, not force; light adds before the display transform |
| Superposition of waves | Liquid (6) | Exact while waves are small against the depth |
| Timeline | Time (3) | Backward motion comes from stored state |
| Wind field | Medium (4.2) | — |

**Required but unnamed in the list, and where they live:** rotation (4.1), friction (4.4), displacement and buoyancy (4.2, 6), shadows (7), gravity (2.2), ambient temperature (5.4), the surroundings a glossy surface reflects (7).

---

## 13. Sources

Found by search during this session. Each address came from a search result that matched the work described. I did not open the pages or read the full texts, so the claims attributed to them rest on search summaries and on prior knowledge:

- Fiedler, "Fix Your Timestep!" — https://gafferongames.com/post/fix_your_timestep/
- Catto, "Determinism" — https://box2d.org/posts/2024/08/determinism/
- Catto, "Solver2D" — https://box2d.org/posts/2024/02/solver2d/
- Catto, "Soft Constraints", GDC 2011 — https://box2d.org/files/ErinCatto_SoftConstraints_GDC2011.pdf
- Catto, "Fast and Simple Physics using Sequential Impulses", GDC 2006 — https://box2d.org/files/ErinCatto_SequentialImpulses_GDC2006.pdf
- Stewart and Trinkle, "An implicit time-stepping scheme for rigid body dynamics with inelastic collisions and Coulomb friction", 1996 — https://iro.uiowa.edu/esploro/outputs/journalArticle/AN-IMPLICIT-TIME-STEPPING-SCHEME-FOR-RIGID/9984240862302771
- Macklin et al., "Small Steps in Physics Simulation", 2019 — https://diglib.eg.org/handle/10.1145/3309486-3340247
- Müller et al., "Detailed Rigid Body Simulation with Extended Position Based Dynamics", 2020 — https://matthias-research.github.io/pages/publications/PBDBodies.pdf
- Hunt and Crossley, "Coefficient of Restitution Interpreted as Damping in Vibroimpact", 1975 — https://www.citedrive.com/en/discovery/coefficient-of-restitution-interpreted-as-damping-in-vibroimpact
- Rapier determinism guide — https://rapier.rs/docs/user_guides/javascript/determinism
- Taylor's drag constants, as summarized in course notes — https://people.goshen.edu/~paulmr/physix/302/gco/2.1.php
- Stam, "Stable Fluids", 1999 — https://history.siggraph.org/?p=116411
- Müller, Chentanez and Kim, "Real Time Dynamic Fracture with Volumetric Approximate Convex Decompositions", 2013 — https://history.siggraph.org/?p=108389
- O'Brien and Hodgins, "Graphical Modeling and Animation of Brittle Fracture", 1999 — https://history.siggraph.org/?p=116390
- Lumped-capacitance cooling and the Biot criterion — https://web.me.iastate.edu/tsippel/htlab/l3-transient-conduction.html
- Viscous decay of surface waves, Lamb's 2νk² — https://arxiv.org/pdf/0704.3352
- Tessendorf, "Interactive Water Surfaces", 2004 — https://jtessen.people.clemson.edu/reports/papers_files/Interactive_Water_Surfaces.pdf
- Canabal et al., "Dispersion Kernels for Water Wave Simulation", 2016 — https://graphics.pixar.com/library/DispersionKernels
- Chentanez and Müller, "Real-time Simulation of Large Bodies of Water with Small Scale Details", 2010 — https://matthias-research.github.io/pages/publications/hfFluid.pdf
- Macklin and Müller, "Position Based Fluids", 2013 — https://history.siggraph.org/?p=108378
- Walter et al., "Microfacet Models for Refraction through Rough Surfaces", 2007 — https://www.cs.cornell.edu/~srm/publications/EGSR07-btdf.html
- Jarosz et al., "Theory, Analysis and Applications of 2D Global Illumination", 2012 — https://cs.dartmouth.edu/~wjarosz/publications/jarosz12theory.html
- Schlick, "An Inexpensive BRDF Model for Physically-based Rendering", 1994 — https://diglib.eg.org/handle/10.2312/6905
- Shah, Konttinen and Pattanaik, "Caustics Mapping", 2007 (an image-space route to transmitted light) — https://stars.library.ucf.edu/facultybib2000/7635

Textbook relationships used without a lookup this session: Newton's restitution, Coulomb friction, Archimedes' principle, two-dimensional potential-flow sources, the Griffith fracture criterion, Stefan–Boltzmann and Planck radiation, the gravity–capillary dispersion relation and its use for tank modes, the oscillating boundary layer, capillary length, Snell's law, the Fresnel equations and Beer–Lambert absorption. The specific numbers attached to them above are estimates.
