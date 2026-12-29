# The capability list before the wider exploration

[Application design](README.md) · [The original 35 application cases](CASES.md) · [Full capability review after discovery](discovery/README.md)

Brandon called out lighting and magnets when reviewing the menu study. This records those questions and the complete set of ideas I proposed in response, before opening the three product catalogues again. These are candidates to investigate. A term appearing here is neither a requested subsystem nor a commitment to simulate the underlying physics. The earlier cases are useful tests, but a list of passing tests cannot establish the breadth of the product.

## Light

Imagine an arc welding a letter. The arc lights adjacent lettering, a moving arm casts a shadow across it, the flash reflects in a vessel, then the source dies while its sparks fade. Each of the following choices should be considered separately.

| ID | Capability | What an author might want |
| --- | --- | --- |
| L01 | Light sources | Point, directional, area and spot lights, plus ambient illumination. |
| L02 | Emissive materials | Molten metal, glowing lettering or sparks illuminate other surfaces. |
| L03 | Shadows | Fragments cast moving shadows onto one another or a background. |
| L04 | Occlusion | Intervening geometry or partially transparent material attenuates light. |
| L05 | Surface properties | Vary roughness, metallic appearance, reflectivity, translucency and absorption. |
| L06 | Reflection | Moving lettering reflects in polished metal or liquid. |
| L07 | Refraction | A moving glass vessel or droplet distorts the bar behind it. |
| L08 | Scattering | Dust, smoke, frost and translucent materials diffuse illumination. |
| L09 | Environment lighting | Give a scene consistent surroundings for lighting and reflection. |
| L10 | Light response | Control exposure, colour response, bloom and apparent intensity. |
| L11 | Procedural lighting | Attach a light to a moving object, sample a field or respond to a measured event. |
| L12 | Approximation | Light a surface from hundreds of sparks with a bounded amount of work. |

A prescribed source might also feed the independently authored [radiation pressure operation](../../../packages/motion-v2/example/radiation.ts). The author decides whether to request that physical interaction. Rendering alone cannot apply a force.

## Magnets

Imagine swinging an electromagnet on a crane, lifting responsive letters, reversing polarity and scattering them. Separately place a magnet under a line of filings. Neither example needs a destination allocation to define the force.

| ID | Capability | What an author might want |
| --- | --- | --- |
| M01 | Polarity | Arrange opposite poles to attract and like poles to repel. |
| M02 | Magnetic fields | Influence nearby objects together without individual target assignments. |
| M03 | Orientation | Let a free magnet align itself to a field. |
| M04 | Torque | Turn a suspended object about its attachment. |
| M05 | Material response | Affect iron filings while unrelated material passes through. |
| M06 | Mutual interaction | Let two movable magnets accelerate toward or away from one another. |
| M07 | Electromagnets | Change field strength or reverse polarity through a controlled input. |
| M08 | Capture | Hold an object until a sufficient opposing force separates it. |
| M09 | Release | Switch off the magnet and preserve the released body's current momentum. |
| M10 | Multiple sources | Combine contributions to a local field. |
| M11 | Induction and damping | Explore resistance to motion through a field under a selected physical model. |
| M12 | Visualization | Reveal direction, intensity or the arrangement of responsive particles. |

Investigate field sampling, authored force and torque laws, mechanical loads and actual relationships independently. Do not assume a complete electromagnetic solver. A destination, a claim, a magnetic influence and a retained connection are distinguishable observations.

## Physical phenomena

| ID | Area | Details to retain |
| --- | --- | --- |
| P01 | Mechanical systems | Hinges, sliders, springs, dampers, motors, gears, pulleys, winches, drives, limits, compliance and mechanical advantage. |
| P02 | Flexible material | Rope, chains, cables, cloth, sheets, bending, stretching, tearing and twisting. |
| P03 | Deformable bodies | Elasticity, compression, permanent deformation, dents, buckling, soft bodies and recovery. |
| P04 | Properties of matter | Density, friction, restitution, adhesion, cohesion, brittleness, strength, fatigue and anisotropy. |
| P05 | Contact | Sliding, rolling, sticking, scraping, abrasion, erosion and material deposition. |
| P06 | Granular matter | Sand, powder, piles, compaction, clumping, settling and avalanches. |
| P07 | Liquid | Viscosity, buoyancy, surface tension, pressure, mixing, splashing, dripping, leaks and moving containers. |
| P08 | Gases and currents | Wind, turbulence, vortices, pressure, smoke, dispersion and wake formation. |
| P09 | Magnetic and electrical phenomena | Attraction, repulsion, polarity, fields, charges, arcs and responsive materials. |
| P10 | Waves | Ripples, oscillation, vibration, resonance, propagation, interference and damping. |
| P11 | Material transformation | Crushing, crumbling, splitting, joining, accumulation and representation changes. |

Sparks and apparent heat can remain entirely visual under the [approved design](../CORE.DESIGN.md#heat-as-a-visual-effect). Every proposed physical quantity needs an independent reason to affect an accepted outcome.

## Geometry and procedural construction

| ID | Capability |
| --- | --- |
| G01 | Boolean operations, intersections, unions and subtraction |
| G02 | Offsetting, insetting, bevels, rounding and extrusion |
| G03 | Curves, splines, paths and motion along paths |
| G04 | Scattering, instancing, copying and pattern generation |
| G05 | Tessellation, subdivision, simplification and remeshing |
| G06 | Distance fields and spatial queries |
| G07 | Voronoi partitioning and other fracture strategies |
| G08 | Procedural deformation, displacement, noise and warping |
| G09 | Surface parameterization, texture coordinates and attribute transfer |
| G10 | Connectivity, neighbourhoods and topology analysis |
| G11 | Masks, selections, falloffs and weighted regions |
| G12 | Geometry generated from images, contours and sampled values |

A falloff could serve a magnet, light, deformation, cut, dust source, wind, colour or transition. Retain each use until we understand which inputs and guarantees they share.

## Rendering and appearance

| ID | Capability |
| --- | --- |
| V01 | Cameras, projection, perspective, parallax and depth |
| V02 | Materials, procedural textures and shaders |
| V03 | Gradients, colour ramps and colour spaces |
| V04 | Transparency, blending, masks, clipping and compositing |
| V05 | Outlines, strokes, borders and surface detail |
| V06 | Motion blur, trails, afterimages and persistence |
| V07 | Depth of field and focus |
| V08 | Distortion, displacement and heat shimmer |
| V09 | Smoke, fire, sparks, foam and volumetric appearance |
| V10 | Post-processing and image-space effects |
| V11 | Render layers, selective visibility and independent passes |
| V12 | Rendering quality, sampling, caching, batching and level of detail |

## Motion and animation authoring

| ID | Capability |
| --- | --- |
| A01 | Keyframes and interpolation |
| A02 | Curves, easing and value remapping |
| A03 | Repetition, looping, ping-pong and time offsets |
| A04 | Staggering and per-element variation |
| A05 | Blending and layering motion |
| A06 | Motion paths and trajectory following |
| A07 | Procedural noise, oscillators and spring responses |
| A08 | Constraints on authored motion |
| A09 | Sequencing, parallel composition and synchronization |
| A10 | Reversal, interruption, redirection and cancellation |
| A11 | Markers, cues and event-driven animation |
| A12 | Retiming and scrubbing |
| A13 | Switching between authored motion and physical control |
| A14 | Reusable parameterized behaviors |

A mechanical arm could follow a prescribed path, let its gripper respond to physical resistance, then enter unconstrained motion. Identify the owner of each motion and the state passed across the switch.

## Spatial fields and mathematics

| ID | Capability |
| --- | --- |
| F01 | Scalar, vector and distance fields |
| F02 | Analytic, sampled and evolving fields |
| F03 | Spatial interpolation and extrapolation |
| F04 | Field combination and masking |
| F05 | Gradients, divergence and curl |
| F06 | Advection and diffusion |
| F07 | Deposition and accumulation |
| F08 | Spatial acceleration structures |
| F09 | Boundary conditions |
| F10 | Falloff, influence and neighbourhood queries |
| F11 | Deterministic randomness and procedural distributions |

## Authoring, inspection and experimentation

| ID | Capability |
| --- | --- |
| E01 | Inspect intermediate geometry and attributes. |
| E02 | Visualize forces, constraints, velocities and fields. |
| E03 | Show collision shapes independently of rendered geometry. |
| E04 | Isolate one operation or one subject. |
| E05 | Record and replay inputs. |
| E06 | Compare two simulation branches. |
| E07 | Change parameters interactively. |
| E08 | Inspect why a particular result changed. |
| E09 | Profile operations and their dependencies. |
| E10 | Understand which data survives a transformation. |
| E11 | Build reusable compositions with exposed parameters. |
| E12 | Choose a cheaper approximation for a particular presentation environment. |

## Four corrections to the first review

1. **Drive and compliance.** Fire a punch into a letterpress bed. Vary the bed’s stiffness and compare compression and recoil. Moving a fixed support alone cannot establish the [Machinery study](../CONFORMANCE.md#live-applications).
2. **Abrasion.** Compare visual sparks with a grain physically removed from the donor. Only the latter changes inventory. Refuse and retry with one grain in flight under [transfers and topology](../MODEL.md#transfers-and-topology).
3. **Spatial boundaries.** Cross the edge of a finite fan while a second participant remains inside. Check the declared outside result, reaction and re-entry under the [field contract](../PARTICIPATION.md#5-field).
4. **Damage history.** Preserving partial damage is required by the [combined continuation study](../CONFORMANCE.md#a-combined-application). The history-dependent trial belongs in the design. Particular laws for decay or fatigue remain candidates.

## Research sequence

First, explore each product by its own catalogues, including features that do not resemble this list. For Blender include editors, Geometry Nodes, shaders, compositing, modifiers, constraints, animation, physics, lighting, cameras and procedural workflows. For Unreal include Chaos, Niagara, materials, lighting, animation, Sequencer, Control Rig, spatial queries, interactions, UMG, Slate and runtime performance. For Houdini include SOPs, DOPs, POPs, VOPs, CHOPs, volumes, Vellum, destruction, crowds, procedural modelling, attributes, materials and rendering.

Next, catalogue each useful discovery by what someone can make, a concrete use, the underlying inputs or operations, the appropriate owner, its value, and other uses. Retain small ideas even when the recommendation is to defer or omit them.

Stop for Brandon to review the full capability list. Only after that choice, investigate how all three products solve each selected problem, compare tradeoffs and use the results to design the backlog.
