# CandyMotion capability review

**First pass complete · [Second-pass findings for review](../comparison/README.md)**

Choose future work from the [capabilities in prerequisite order](ORDER.md). The first priority decision selected [four systems and twelve missing fundamentals](PRIORITIES.md) for the second pass. The full catalogue remains available below.

Start with [the 140 review choices](REGISTER.md). The first 96 correspond to the [questions recorded before the wider search](../STARTING-LIST.md). The remaining 44 are my additions and refinements. Read the [35 worked cases](../CASES.md) alongside them when a decision affects the live application. The six product notebooks below keep every detailed finding available for selection, including the ones I would set aside.

The useful question for this review is **what should an author be able to make happen, and what evidence would show it really happened?** For instance, a glowing letter, a letter that lights its neighbour, and a lamp whose output opens a gate are three different promises. A crane can pull a plate, turn it, latch it, carry it and let go. Each change has a different witness.

My recommendation is to carry those distinctions into the design. I would put **a lighting study and a magnetic pickup study** alongside the existing moving-assembly study. The first one tests what changes when a viewer, a surface or a sensor moves. The second tests field response, rotational mechanics and ownership of a load. Neither commits us to a renderer, an electromagnetic solver or a tranche order.

## Broad list

| Author's question | Choices | Decisive example |
| --- | --- | --- |
| What emits, blocks, reflects or measures light? | [L01–12](REGISTER.md#a-light-in-the-room) | Hide a weld, watch the card it lights and check an independent meter. |
| Can I influence, orient and then carry a free object? | [M01–12](REGISTER.md#a-magnet-on-a-moving-crane) | A needle turns with zero net pull. A washer stays attached only under the chosen holding rule. |
| What deforms, breaks, flows or transmits a load? | [P01–11](REGISTER.md#what-matter-does) | Change the winch ratio, buckle a strip and send a fragment spinning into an exposed paddle. |
| What survives making and remaking the shape? | [G01–12](REGISTER.md#shape-marks-and-construction) | An engraved hole, a painted seam and a small separate dot survive different operations. |
| Which details are visible or actionable in this view? | [V01–12](REGISTER.md#seeing-and-composing-a-picture) | Follow a distorted, clipped button across two differently lit views. |
| How do I author, interrupt and hand over movement? | [A01–14](REGISTER.md#authoring-movement-and-time) | Switch a moving arm from a keyed path to free motion with its point velocity intact. |
| Which quantity exists where, at what time and within what boundary? | [F01–11](REGISTER.md#sampling-space-and-fields) | Cross the finite fan, obscure its flow and compare a passive streamer with a reacting medium. |
| How can I see and change the cause of a result? | [E01–12](REGISTER.md#understanding-and-revising-the-work) | Select an unexpectedly blocked piece, explain the obstruction and change one input in a reproducible trial. |
| What travels over the material or stays with it? | [X01–09](REGISTER.md#changes-over-space-and-time) | A release travels around a U. A wet mark splits and continues evolving on two pieces. |
| When should a participant remember, anticipate or change goals? | [X10–17](REGISTER.md#movement-with-goals-and-memory) | Two assigned parts negotiate one narrow passage while a third arrives. |
| What can different people see, hear and feel from one event? | [X18–26](REGISTER.md#seeing-hearing-and-feeling-the-same-event) | One impact reaches two listeners at different times and outlives a retired object. |
| Can a person still use the changing application? | [X27–35](REGISTER.md#an-application-people-can-operate) | A keyboard hold, two pointers, a recycled row, new text and an announcement overlap. |
| What can another author share, revise and diagnose? | [X36–44](REGISTER.md#sharing-changing-and-explaining-authored-work) | Change a shared grip while preserving an override. Identify the first outcome that differs. |

## How I would judge the choices

**Keep the existing proofs.** The [live application study](../LIVE-WORLD.md) connects the earlier cases. The [evidence record](../EVIDENCE.md) separates what the foundation, first tranche and Shatter actually demonstrated. A successful application-authored effect is evidence that an author needs a result. Some results are already possible.

**Keep the scale of the promise explicit.** Take X01. In the [combined study](../../CONFORMANCE.md#a-combined-application), prior damage matters. A prescribed travel time through material can direct a reveal or a release. It does not establish that a load broke a connection. Three outcomes can reuse a surface description while requiring three different kinds of evidence. The [four earlier corrections](../STARTING-LIST.md#four-corrections-to-the-first-review) still apply.

**Let the consumer set policy.** An author might want a bright glint, a warm colour based on a reading, or a transport law that moves heat. Keep the approved [visual heat case](../../CORE.DESIGN.md#heat-as-a-visual-effect) inexpensive. Likewise Magnetic Type's [changing destinations](../../CONFORMANCE.md#changing-destinations) must remain testable by actual assignment, arrival and attachment. The name of the effect does not require magnetic forces. Neither a pole nor a field reserves a slot.

**Challenge each proposed shared capability with a second use.** A moving light and a spray nozzle both require a positioned source. A lamp's shadow, a sheltered fan and a blocked route each need a different question answered about intervening material. Verify which information a consumer needs before combining operations. Use the [approved participation contracts](../../PARTICIPATION.md) as the baseline.

**Make omission an observable choice.** I would favour a real trial when removing something changes an outcome an author can detect. I would let the host own cameras, speech, device cues, asset packaging and visual budgets where existing readings suffice. I would wait on networked editing, a dedicated exchange format and conductive braking until there is a use whose answer depends on them. These are recommendations for review.

## The product notebooks

Each row contains a primary source, a documented detail, a proposed experiment and a judgment. Follow any row independently of its summary in the review choices. A small detail that deserves promotion can be named by its own ID.

| Product and scope | Detailed findings | Companion findings |
| --- | --- | --- |
| Blender | [BL001–208](BLENDER.md) · editing, geometry, dynamics, paint, animation, optics and compositing | [BE001–032](EDITING.md) · kinds of influence, tracking, editorial timing, audio, identity and interchange |
| Unreal Engine | [UE001–162](UNREAL.md) · world authoring, Chaos, Niagara, materials, illumination, input, behaviour, UI and diagnostics | [UC001–033](BROADCAST.md) · live graphics, equipment, clocks, production, accessibility and mechanical controls |
| Houdini | [HO001–258](HOUDINI.md) · geometry, attributes, dynamics, populations, signals, fields, rigs, materials and rendering | [HC001–044](IMAGE-FIELDS.md) · image fields, influence, rigging, physical distinctions, lighting and trials |

The notebooks contain **737 observations** in 80 sections, with 659 distinct linked source addresses in the rows. Several products and several techniques can illuminate one question. The counts describe the evidence. Several findings may inform a single author choice. The [search record](COVERAGE.md) identifies the catalogues covered and the limits of the evidence.

## Selecting the next research questions

Use the [ordered list](ORDER.md) to select the first missing operations within a topic. Use the register to understand the broader author request and the notebooks to investigate particular techniques. For example, a light source can be positioned and sampled before a shadow can be tested. Selecting that source leaves the shadow and the renderer as separate decisions.

The [second pass](../comparison/README.md) compares the twelve selected outcomes. The [planning sequence](../README.md#the-second-pass-starts-from-our-choices) explains how the reviewed findings will inform a backlog. The tranche plan still comes back for review before implementation.
