# Glasswing · twelve questions for a moving sign

[Proposed third tranche](../../SIGN.md) · [Dependency order](../discovery/ORDER.md) · [Application tests](../CASES.md) · [Second tranche research](README.md)

Follow a row for primary sources, conditions and limits. This is a comparison of operations available to authors. The product names alone give no evidence of the combined result.

| Case | Blender | Unreal Engine | Houdini | Test that changes the decision |
| --- | --- | --- | --- | --- |
| [G06a · Nearest rim](BOUNDARIES.md#g06a-nearest-boundary-and-sign) | Edge proximity returns one witness | Distance to polygon with holes | Closest position on primitives | Reverse the edges at a tie. Keep both positions and the sign. |
| [G06b · First exit](BOUNDARIES.md#g06b-first-true-exit) | Ray can hit a tangent | Distinguish segment overlaps | Collect ordered hits | Pass a corner and stay inside. Ignore collision diagonals. |
| [G01 · Combine panes](BOUNDARIES.md#g01-combine-regions-and-trace-their-edges) | Solid Boolean, intersection edges | Planar polygon lists | Boolean groups and attributes | One retained rim has two original coordinates. |
| [G1 · What fits](DESTINATIONS.md#g1) | Intersect extrusions | Component overlap with filters | Solid versus surface operations | Centre clear, both ends blocked. Duplicate one obstacle. |
| [A1b · Choose slots](DESTINATIONS.md#a1b) | IDs in feedback geometry | Reserve and invalidate | Previous geometry and ID lookup | Occupancy is constant across an accepted swap. |
| [A2a · Turn in flight](DESTINATIONS.md#a2a) | Prioritized goal rules | Homing or physics ownership | Match agents to points | Move opposite goals, preserving their average. |
| [M02 · Field reading](MAGNETISM.md#m02-read-a-prescribed-field) | Subtract the source transform | Query vectors | Sample a named volume | Move one probe with the source. |
| [M05 · Material response](MAGNETISM.md#m05-reverse-the-source) | Velocity-sensitive influence | Authored module before integration | Metaball gradient | Reversal changes one response sign. Add constant bias separately. |
| [M07 · Current schedule](MAGNETISM.md#m07-drive-a-coil-from-rest) | Animated socket | Persistent command | Simulation-time parameter | Hold a measurable field with zero physical work. |
| [L05a · Surface](RECEIVED-LIGHT.md#l05a-a-coated-spot) | Coat and normal | Layered slabs | OpenPBR coat | Angle changes the projected input and reflection differently. |
| [L05b · Interior](RECEIVED-LIGHT.md#l05b-two-path-lengths) | Volume coefficients | Transmittance at a reference depth | Absorption versus tint | Two passes of one centimetre equal one of two. |
| [L10 · Eye](RECEIVED-LIGHT.md#l10-exposure-in-one-view) | Meter and gain | Adaptation with view history | Copernicus statistics | Only one eye recovers while the physical meter stays fixed. |

**Evidence.** Blender 5.3.1 measurements cover geometric queries and volumes, an authored magnetic graph and linear rendering controls. Destination examples are manual and analytical comparisons. Epic and SideFX comparisons use primary documentation. Blender blocked direct manual retrieval, so indexed manual text and observed node behavior are identified in the notes. No cross-engine performance comparison follows from these experiments.

**What carries over.** Search returns candidates. A policy picks a destination and a live edit reserves it. Geometry answers which obstructions remain. The sign author decides when to apply steering. A field supplies measurements and a material law decides a force. The numerical owner advances once. Measured light is reusable without a camera. Each view retains its own exposure history.
