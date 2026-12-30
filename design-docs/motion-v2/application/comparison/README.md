# How Blender, Unreal Engine and Houdini solve twelve problems

The [MVP](../../MVP.md) adds comparisons for [surfaces and input](MVP-SURFACES.md), [lighting](MVP-LIGHTING.md), [fracture and reassembly](MVP-FRACTURE.md) and [operating Candybar](MVP-CANDYBAR.md). The [Lantern Relay controls](LANTERN-RELAY.md) and [Glasswing measurements](SIGN.md) cover the preceding two tranches.

**Research for review** · [The twelve choices](../discovery/PRIORITIES.md) · [Application study](../README.md) · [First-pass catalogue](../discovery/README.md)

The strongest lesson from this pass is that **several very different mechanisms pass the same easy test**. Fixed and hinged plates can start with identical centre velocities. A failed fastener can leave a whole plate hanging. A nearest-neighbour force can look plausible while omitting a partner. Opposing winds can give a zero target velocity while they still exert drag.

Each row links to a comparison of the three authoring paths, their evidence and a test that tells the mechanisms apart. I would start with [failure under load](FRACTURE.md#5-failure-under-load), [local pair interaction](PARTICLES.md#9-local-pair-interaction) and [combining sources](FIELDS.md#12-combine-compatible-sources). They expose the largest differences in what an author can actually rely on.

## Mechanical connections

| Problem | Blender | Unreal Engine | Houdini | Decisive observation |
| --- | --- | --- | --- | --- |
| [1. Fixed attachment](CONNECTIONS.md#1-fixed-attachment) | Fixed joint on an Empty | Physics Constraint with all motion locked | Hard relationship with position and rotation constrained | The freely moving carriage responds and the relative pose holds. |
| [2. Hinge](CONNECTIONS.md#2-hinge) | Hinge about local Z | Free Twist about local X | Two pins for separate objects. Packed hinge needs its own setup | Corners stay together and angles diverge under the same strike. |
| [3. Release](CONNECTIONS.md#3-release) | Disable the joint | Break the selected constraint | Remove the relationship at a chosen solver boundary | Both bodies keep centre velocity and spin. The mark continues from its own point velocity. |

## Material bonds and fracture

| Problem | Blender | Unreal Engine | Houdini | Decisive observation |
| --- | --- | --- | --- | --- |
| [4. Bond connectivity](FRACTURE.md#4-bond-connectivity) | Two independently enabled joints | Cluster graph or separate joint components | Named pieces and constraint primitives | Two bonds become one, then none. Only the last loss separates the regions. |
| [5. Failure under load](FRACTURE.md#5-failure-under-load) | Bullet limits a solver impulse | Joint force threshold, strain or material strength | Impact history, force thresholds or an authored primitive rule | Break once above 10 N of applied tension. Try 9, 10, 12 N and equal compression. |
| [6. Physical separation](FRACTURE.md#6-physical-separation) | Release pre-existing parts or author the handoff | Activate children of a cluster | Split glued pieces and inspect packed motion | Preserve orbital and spin angular momentum as well as total linear momentum and the mark. |

## Particle populations

| Problem | Blender | Unreal Engine | Houdini | Decisive observation |
| --- | --- | --- | --- | --- |
| [7. Individual membership](PARTICLES.md#7-individual-membership) | Store IDs from a continuing birth count | Persistent Niagara ID with index and acquisition tag | Persistent particle ID, death flag and reaping | Reuse a row. The survivor keeps its identity and the retired identity reaches nobody. |
| [8. Independent flight](PARTICLES.md#8-independent-flight) | Simulation Zone with explicit integration | Spawn, then ordered force and velocity modules | POP force and position stages with substeps | Verify both absolute trajectories, then remove one grain and check the other. |
| [9. Local pair interaction](PARTICLES.md#9-local-pair-interaction) | Proximity query plus authored pair selection | Bounded Neighbor Grid3D plus staged reads | POP Interact or an explicit neighbour search with paired writes | One equal and opposite exchange per eligible pair, even under ties and storage reversal. |

## Spatial field sources

| Problem | Blender | Unreal Engine | Houdini | Decisive observation |
| --- | --- | --- | --- | --- |
| [10. Position and aim](FIELDS.md#10-position-and-aim) | Object Info and a rotated local axis | Component or socket plus a cone test | Transformed points, Spotlight or Fan Force | An offset arm tip moves and turns. Two fixed bearings exchange illumination. |
| [11. Spatial falloff and extent](FIELDS.md#11-spatial-falloff-and-extent) | Light attenuation and effector power use different laws | Inverse square, attenuation radius and field culling | Karma light attenuation and a finite fan | Doubling distance quarters ideal irradiance. A separate probe exits and re-enters the fan. |
| [12. Combine compatible sources](FIELDS.md#12-combine-compatible-sources) | Vector Add with removable inputs | Operator Field with Add | VDB addition or resistance-weighted POP wind | Remove either source, then align both. Addition and averaging disagree when aligned. |

## Reading the evidence

- **Blender.** I ran headless checks with `bpy` 5.3.1 using evaluated rigid bodies and Geometry Nodes. Each measured passage names the settings and observations. Blender 5.0 integration and bundled Bullet source explain specific mechanisms. The source and measured binary have different versions.
- **Unreal Engine.** The findings use Epic’s guides and API references, supplemented by a labelled walkthrough for the Niagara grid. I did not run an Unreal scene. A documented command or callback does not establish the instant a live game can observe its result.
- **Houdini.** I used SideFX’s documentation and inspected shipped node definitions with `hotl` on `inferno.local`, Houdini 22.0.466. These include the hinge, POP Solver 2.0, POP Interact, POP Wind and Add Wind Force. Headless Houdini reported no available licence. I could check the connections and arithmetic, but could not measure a running Houdini simulation.
- **Predictions and proposed tests.** Each final test gives a way to disprove a tempting interpretation. The ideal planar calculations, refusal and retry cases, and suggested author compositions are distinct from measured product results. I did not verify a cross-solver rollback guarantee in any of the three products.

## One scene, four independent checks

Follow the [suspended plate](../discovery/PRIORITIES.md#one-scene-that-connects-the-choices). An off-centre strike reveals whether the arm can turn. One bond fails and leaves the plate hanging. The second lets a marked piece go. Grains released from that piece fly through a finite gust. The probes still work while the view is hidden.

I would review that scene by asking **what evidence survives if the picture looks exactly the same?** A moving corner, a surviving bond, a retired grain’s identity and a source removed from a cancelling pair each answer a different part. The [original twelve choices](../discovery/PRIORITIES.md) remain the scope of this comparison. The [second tranche proposal](../../INTERACTIONS.md) turns those findings into independent checks.
