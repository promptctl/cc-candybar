# Spatial field sources

[Review](README.md) · [Three first proofs](../discovery/PRIORITIES.md#4-spatial-field-sources) · [Lighting](../discovery/REGISTER.md#a-light-in-the-room) · [Magnets](../discovery/REGISTER.md#a-magnet-on-a-moving-crane)

**A probe can read zero in a busy scene.** It can sit outside the beam, lie between two opposing sources or have no valid input. Removing one source helps tell those cases apart. A moving receiver presents another possibility. Two winds can have a combined target speed of zero and still slow a particle down.

I built a Geometry Nodes experiment in Blender 5.3.1 and read evaluated point attributes without a camera. I checked Epic’s Unreal Engine 5.x field, lighting and component references, SideFX’s Houdini 22 documentation and two installed Houdini 22.0.466 wind nodes. The latter were a static inspection. The measured numbers come from the Blender graph. They test an authored sampling law independently of rendering and physics integration.

## 10. Position and aim

### Blender

**Native transforms, composed probe.** A [spot light](https://docs.blender.org/manual/en/5.3/render/lights/light_object.html) defines a cone and edge blend. A [Wind force field](https://docs.blender.org/manual/en/5.3/physics/forces/force_fields/types/wind.html) pushes along local Z. An author who mounts both on one arm has to align the relevant axes. For the probe I chose local +X as the emitter’s forward direction and parented a source Empty to the arm with an offset. I used [Object Info in Relative space](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/input/scene/object_info.html) to express its location and rotation in the probe object’s coordinates. The probe mesh had an identity transform. All mounting transforms were rigid.

Subtract the source location from the [point position](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/geometry/read/position.html). Use [Rotate Vector](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/utilities/rotation/rotate_vector.html) on the forward axis and [Vector Math](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/utilities/vector/vector_math.html) to dot it with the normalized displacement. A dot product above 0.9 admits the point. I saved the mask and readings with [Store Named Attribute](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/attribute/store_named_attribute.html) on the point domain. A direction needs rotation alone. Applying the parent’s translation to it would change the aim just by carrying the arm across the room.

**Measured.** The arm pivot was (2, 1) m, the tip 1 m along its local X. The stationary probes, in order, were (4, 1), (5, 1), (2, 3) and (2, 4) m. I read evaluated geometry after each parent rotation.

| Arm angle | Source position | Forward | In beam | Normal irradiance, W/m², for 1 W/sr |
| --- | --- | --- | --- | --- |
| 0° | (3, 1) | +X | 1, 1, 0, 0 | 1, 0.25, 0, 0 |
| 90° | (2, 2) | +Y | 0, 0, 1, 1 | 0, 0, 1, 0.25 |
| 0° again | (3, 1) | +X | 1, 1, 0, 0 | 1, 0.25, 0, 0 |

### Unreal Engine

**Native mount and visual cone, separate field evaluation.** Attach a movable [Spot Light](https://dev.epicgames.com/documentation/unreal-engine/spot-lights-in-unreal-engine?lang=en-US) to the arm’s [Scene Component](https://dev.epicgames.com/documentation/unreal-engine/components-in-unreal-engine?lang=en-US) with a relative transform. On an articulated mesh a [socket](https://dev.epicgames.com/documentation/unreal-engine/skeletal-mesh-sockets-in-unreal-engine) supplies a bone-relative offset. Inside the inner cone the angular factor is full. The light fades toward the outer cone. A sample between the cones therefore needs a specified angular profile to match another implementation.

For a headless measurement I would read the mounted world position and forward vector after the arm update and evaluate the same geometric test at the two bearings. Epic also provides [Physics Fields](https://dev.epicgames.com/documentation/unreal-engine/overview-of-physics-fields-in-unreal-engine). World Fields can be queried by Niagara and materials. Chaos Fields can act on simulated bodies. [EvalPhysicsVectorField](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/UPhysicsFieldStatics) takes a world position and a vector field type. I found no evidence that attaching a light makes its illumination available through that call. For a moving field check when the new transform reaches physics, especially if a persistent command already exists.

### Houdini

**Two native uses of orientation.** A Solaris [Light LOP](https://www.sidefx.com/docs/houdini/nodes/lop/light.html) creates or edits a USD light. Its spotlight shaping gives the beam an angle and softness. In dynamics, [Fan Force](https://www.sidefx.com/docs/houdini/nodes/dop/fan.html) uses a position and a direction to orient a cone. Inside it the force radiates from the apex. An off-axis sample can therefore be inside the cone and still point away from the centreline. The fan also accounts for receiving area.

For a pure probe, bring the mount origin and a point one local unit forward into the probe geometry with [Object Merge, Into This Object](https://www.sidefx.com/docs/houdini/nodes/sop/object_merge.html). Subtract and normalize to recover the axis. A point [Attribute Wrangle](https://www.sidefx.com/docs/houdini/nodes/sop/attribwrangle.html) can evaluate the cone independently for each probe. In dynamics, a moving mount needs its parameter operation set to refresh the position and direction, such as Set Always. Set Initial can leave a stale physical input even while the source geometry moves.

### What the test distinguishes

Use the quarter turn above. If only the direction changes, the off-centre tip stays at (3, 1) and the new near probe is too far away. If only the tip moves, both new probes miss. Check position, bearing and value at the same instant. Translate the whole experiment together and repeat. Finally sample just off the axis. A parallel wind and a radial fan agree on the centreline and differ there.

## 11. Spatial falloff and extent

### Blender

**Two distinct native distance laws.** In Cycles the [Light Falloff node](https://docs.blender.org/manual/en/5.3/render/shader_nodes/color/light_falloff.html) offers Quadratic, Linear and Constant outputs. Quadratic with Smooth zero leaves physical attenuation unchanged. Smoothing limits near-source intensity. The [force field settings](https://docs.blender.org/manual/en/5.3/physics/forces/force_fields/introduction.html) describe full strength through a minimum distance, then `1 / (r − min + 1)^power`, with a separate maximum distance. With minimum zero and power two, the values at distances 1 and 2 are 1/4 and 1/9. The second is **4/9 of the first**. Selecting power two here would fail the lamp check.

**Measured.** I used the squared length of the displacement in the Geometry Nodes graph. The ideal lamp law was `mask × 1 / r²` in metres, away from the source. For the finite fan I used the same bearing test and a strict `r² < 2.25` cutoff. One axial probe stayed at 1 m with fan reading 1. Moving the other through 1.25, 1.50, 1.75 and 1.25 m gave fan readings **1, 0, 0, 1** and lamp readings **0.64, 0.444444, 0.326531, 0.64**. The exact boundary convention was authored for the experiment.

### Unreal Engine

**Native light attenuation, composed finite influence.** [Point Light](https://dev.epicgames.com/documentation/en-us/unreal-engine/point-lights-in-unreal-engine) and Spot Light expose Use Inverse Squared Falloff. Attenuation Radius limits the contribution. Disabling the physical option allows a different falloff exponent. Use distances well inside the radius for the ratio test. [Epic’s physical lighting units](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-physical-lighting-units-in-unreal-engine) give the photometric example of 1000 cd producing 1000 lx at 1 m. The corresponding ideal 2 m reading is 250 lx. Converting that reading to radiant power would require additional spectral information.

For wind, the [field reference](https://dev.epicgames.com/documentation/unreal-engine/reference-guide-for-physics-field-in-unreal-engine) exposes Radial Falloff, Plane Falloff, Uniform Vector and Culling Field. An author can gate a directed vector by a spatial test, or attenuate its magnitude continuously. A sphere alone would also affect a probe behind the fan. I would check that point explicitly and supply the angular gate separately. Epic’s [field visualizer](https://dev.epicgames.com/documentation/unreal-engine/overview-of-physics-fields-in-unreal-engine) can switch between analytical evaluation and a faster approximate clipmap. A displayed fuzzy edge is weak evidence for a precise crossing. The documentation does not establish that every sampling path uses the visualizer’s setting.

### Houdini

**Native attenuation and finite fan.** The Karma [Attenuation filter](https://www.sidefx.com/docs/houdini/nodes/vop/kma_lfilter_attenuation.html) offers inverse-square behaviour and an alternative Half Distance law `H / (H + D)`. At D = H and 2H the latter gives 1/2 and 1/3, with a nonzero tail at every finite distance. A source getting very weak and a probe leaving its support are different events.

[Fan Force](https://www.sidefx.com/docs/houdini/nodes/dop/fan.html) exposes Distance Falloff and Max Distance separately. Falloff Angle **extends beyond** the nominal cone. Sampling at a point, circle or sphere trades cost for spatial coverage. A broad receiver can straddle a boundary while its centre lies outside. Compare the point case first, then enlarge only the receiver. Check how much extra influence comes from the sampled extent before blaming the distance law.

### What the test distinguishes

For the lamp, use an unobstructed normal receiver and fixed radiant intensity. Check the units and the 4:1 ratio independently. For the fan, hold a second probe inside while the first crosses the boundary twice. Move the source past fixed probes too. Log the reading on the last inside step and the first outside step, including any previously applied force that persists. Count source evaluations separately from affected receivers. A weak tail cannot justify dropping a source merely because the view has become dark.

## 12. Combine compatible sources

### Blender

**Direct arithmetic, authored meaning.** Feed two vector outputs into [Vector Math, Add](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/utilities/vector/vector_math.html) and store the result on the probe points. Keep each input in the same frame, quantity and units. Using Normalize after the sum would erase the difference between a small residual and a strong field. With a collection of sources, [Attribute Statistic](https://docs.blender.org/manual/en/5.3/modeling/geometry_nodes/attribute/attribute_statistic.html) can sum selected vector attributes on a geometry. Evaluating every source for every probe would cost one interaction per source and probe. The two-input graph proves no spatial acceleration.

**Measured.** I connected two independently removable outputs (+2, 0, 0) and (−2, 0, 0) to an Add node with zero defaults. The X reading was 0 with both connected, −2 with only the second connected, +2 with only the first, and 0 with both disconnected. Reconnecting both restored 0. These were literal link changes in the evaluated graph. They establish the reduction. They do not establish how Blender’s physics solvers mix overlapping effectors.

### Unreal Engine

**Native field arithmetic and typed consumers.** Choose two [Uniform Vector](https://dev.epicgames.com/documentation/unreal-engine/reference-guide-for-physics-field-in-unreal-engine) nodes with unit directions and equal magnitudes. Compose them with an [Operator Field](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/FieldSystemEngine/UOperatorField?lang=en-US), left and right inputs, multiplier one and [FIELD_ADD](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/FieldOperationType?application_version=5.5). Evaluate the combined field for one declared vector type at a known world position. Test each branch alone before inspecting the sum. A linear force, a velocity and a torque can all inhabit vector sockets. Chaos applies their results differently.

For the removal check I would replace the combined command with the survivor’s field. [Persistent commands](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/FieldSystemEngine/UFieldSystemComponent/AddPersistentField?application_version=5.8) are dispatched to the physics thread and remain until explicitly removed or the component goes away. [Epic documents](https://dev.epicgames.com/documentation/unreal-engine/overview-of-physics-fields-in-unreal-engine) evaluation every physics tick. Accidentally retaining the old graph while adding its replacement could leave duplicate work **even if the old graph reads zero**. I found documentation for addition within a graph. I did not verify an atomic replacement instant or a stable summation order across independently dispatched commands.

### Houdini

**Two different native combinations.** For sampled vectors, [VDB Combine](https://www.sidefx.com/docs/houdini/nodes/sop/vdbcombine.html) can add two grids. Express the vector components in one basis and reconcile grid transforms and voxel sizes. Hold the sample point fixed. [volumesamplev](https://www.sidefx.com/docs/houdini/vex/functions/volumesamplev.html) interpolates between voxels and can return zero for invalid geometry or an out-of-range primitive. Verify the inputs separately and use a known nonzero sample. Changing alignment or resolution can perturb a cancellation. A direct evaluation of both analytic sources at the point provides a useful control.

**Installed definition.** [POP Wind](https://www.sidefx.com/docs/houdini/nodes/dop/popwind.html) updates target velocity and air resistance. Its [Add Wind Force](https://www.sidefx.com/docs/houdini/nodes/vop/addwindforce.html) node layers them. In the installed `OPlibPopDop.hda`, the POP Wind network connects wind speed and resistance to `addwindforce`. The latter multiplies each velocity by its resistance, adds those products and divides by total resistance. It also exports the **sum of resistances**. For positive resistances the graph implies

`v_target = (r₁ v₁ + r₂ v₂) / (r₁ + r₂)`

Two opposing winds of equal resistance leave zero target speed and twice the resistance. A particle already in motion can still feel drag. Two co-directed 2 m/s winds at equal resistance give a 2 m/s target, while adding two prescribed +2 vectors gives +4. That second experiment distinguishes the laws even when both pass cancellation. I inspected the wiring and did not measure the drag integrator or the zero-denominator case.

### What the test distinguishes

Record both contributions, their units and the combined value at the same point and instant. Remove A, restore A, remove B and then remove both. Repeat with two co-directed inputs and then a small residual. Count how often a receiver applies the result. Refuse one source change and check that neither a mixed reading nor a second application escapes. Live recovery across these products remains unverified.

For magnetic pickup the same probe can ask about a prescribed vector at a point. A field value alone does not specify torque, attraction of a particular material or a retained grip. For example, SideFX’s [Magnet Force](https://www.sidefx.com/docs/houdini/nodes/dop/magnetforce.html) uses metaballs to exert a force and explicitly applies no torque. Seeing a piece accelerate toward a pole would leave all three questions about orientation, material and attachment unanswered.
