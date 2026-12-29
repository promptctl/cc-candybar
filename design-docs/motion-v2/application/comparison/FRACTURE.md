# Material bonds and fracture

[Review](README.md) · [The three proofs](../discovery/PRIORITIES.md#2-material-bonds-and-fracture) · [Split star and spinning plate, S2–S3](../CASES.md#s--support-and-failure)

**A bond can fail while the plate stays whole.** The first failure needs a record even if nothing moves. The last failure also changes which bodies the solver advances. A film of the pieces falling apart tells us little about the first transition.

I ran the three **Measured** checks headlessly with Blender’s `bpy` 5.3.1. I also checked the 5.3 English manual sources and the 5.0.0 integration and bundled Bullet code. The Unreal Engine 5.x and Houdini 22 findings come from Epic’s and SideFX’s guides and API references. Compositions describe how an author could combine documented operations. The final plate calculation is a prediction.

## 4. Bond connectivity

### Blender

**Native parallel joints, composed connectivity.** Make the left and right regions active rigid bodies. Use Object → Rigid Body → Connect, then give a second Empty its own Fixed rigid body constraint on the same two objects. Put one Empty on each surviving stretch of the seam. Each supplies its own initial frame. Blender computes anchors relative to the two bodies, so the authored Empty can stay behind when the bodies move. The two Enabled settings select the two relationships independently. [Rigid body constraints](https://projects.blender.org/blender/blender-manual/src/commit/3481be3f6163a7c34e317b685f09fe67ca1057f0/manual/physics/rigid_body/constraints/introduction.rst)

There is evidence for multiplicity below the UI. Blender [builds a constraint per object](https://github.com/blender/blender/blob/v5.0.0/source/blender/blenkernel/intern/rigidbody.cc#L913-L1102) and [creates a Bullet fixed joint](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L966-L981). Bullet [appends each joint](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/Dynamics/btDiscreteDynamicsWorld.cpp#L631-L649) without collapsing equal endpoint pairs. One remaining fixed joint still restrains all relative motion. Each active joint costs solver work and the pair need not share load equally.

**Measured.** To isolate the joints I used two 1 m cubes centred 2 m apart along X, one passive and one active at 1 kg, gravity −10 m/s² along Z, zero damping, 100 frames/s, one substep and 40 iterations. Put the two Fixed constraints halfway between centres at heights ±0.25 m. Keyframe one off at frame 11 and the survivor off at 21. In both orders the active centre had dropped less than 0.01 mm by frame 20 and about 55 mm by frame 30. The two restraints worked independently despite identical endpoints.

An author can count connected components over the surviving relationships. Blender’s [Mesh Island](https://docs.blender.org/manual/en/dev/modeling/geometry_nodes/mesh/read/mesh_island.html) is an analogy. It follows mesh edges. Two separate pieces can remain two mesh islands throughout this experiment.

### Unreal Engine

**Native cluster connectivity, independent parallel bonds unverified.** In Fracture Mode make the two pieces children of one Geometry Collection cluster. The [hierarchy](https://dev.epicgames.com/documentation/unreal-engine/cluster-geometry-collections-user-guide-in-unreal-engine?lang=en-US) groups bones for simulation. Auto Cluster can require connected selections. The separate [connection graph](https://dev.epicgames.com/documentation/unreal-engine/destruction-overview) describes neighbouring pieces within a cluster. An author can precompute that graph with Proximity’s Use as Connection Graph option to [save construction work at runtime](https://dev.epicgames.com/community/learning/tutorials/KWeX/unreal-engine-a-tech-artist-s-playbook-for-chaos-performance).

The [collection graph API](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/FCollectionConnectionGraphFacade) exposes sibling sets, indexed pairs of transform indices and optional contact areas. [Chaos rigid clustering](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/FRigidClustering) tracks active parents, children and sibling strain and handles connectivity during release. A neighbour set by itself loses multiplicity. The indexed representation warrants a separate check. I found no promise that two entries with identical endpoints survive conversion as separately addressable, breakable connections. One larger contact area could change the strength while losing the identity of the upper attachment.

For two independent fasteners, two [Physics Constraint components](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/PhysicsEngine/UPhysicsConstraintComponent?application_version=5.5) with locked motion give an author separate break controls and status to inspect. This composition leaves the two bodies active as individual participants. It would still take an independent connectivity calculation to identify a material piece.

### Houdini

**Native bond records and glue, composed connectivity check.** Give each packed piece a unique `name`. Feed geometry, constraint geometry and optional collision proxies into [RBD Bullet Solver](https://www.sidefx.com/docs/houdini/nodes/sop/rbdbulletsolver.html). Draw the two attachments using [RBD Constraints From Lines](https://www.sidefx.com/docs/houdini/destruction/constraints.html), or build the two polylines directly. Each primitive has two points naming its endpoints. Give each primitive its own identifier. Use RBD Constraint Properties to assign glue. The [Constraint Network](https://www.sidefx.com/docs/houdini/nodes/dop/constraintnetwork.html) resolves `constraint_name` to relationship data. An invalid or missing value leaves the primitive without a live constraint. A line on screen alone proves little.

To inspect connectivity independently, build a copy with one point per piece, including isolated pieces, and one line per surviving bond referencing those points by piece name. Run [Connectivity](https://www.sidefx.com/docs/houdini/nodes/sop/connectivity.html) in point mode. The two seam anchors can be metres apart on the same piece. Following their raw point numbers would miss that shared endpoint. Explicit lines also avoid [proximity sampling limits](https://www.sidefx.com/docs/houdini/nodes/sop/rbdconstraintsfromrules.html) that can miss a neighbour. The primitive representation supports the two records. Independent handling of parallel glue bonds inside Bullet still needs verification.

### What the test distinguishes

Name the bonds upper and lower. Remove upper first, repeat from the original state with lower first, then remove the survivor. In both orders the **live bond counts are 2 → 1 → 0** and the **component counts are 1 → 1 → 2**. Inspect the survivor’s identity and test that a pull still transmits through it. Keep the geometry unchanged. Identical motion without a pull could hide a complete disconnection.

## 5. Failure under load

### Blender

**Native breaking impulse, authored tensile rule required.** Turn on Breakable on the relevant Fixed constraint. Blender [passes the threshold through](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L1258-L1263) to the [sequential impulse solver it creates](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L135-L145). Bullet [bounds each solver row](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btSequentialImpulseConstraintSolver.cpp#L1233-L1241) and [disables the joint during writeback](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btSequentialImpulseConstraintSolver.cpp#L1781-L1806) when the absolute applied row impulse reaches or exceeds the threshold. Equality counts. The sign is gone.

**Measured.** With the same cubes I used one Fixed constraint at the active centre and set its breaking threshold to 0.075. Gravity supplied 10 N throughout. At one substep per 10 ms frame the centre fell 47.5 mm by frame 11. At two substeps it stayed put, as it also did with one substep and a 0.105 threshold. The external impulse went from 0.1 to 0.05 N·s per substep when I doubled the substeps. Even during the fall the evaluated [Enabled property](https://github.com/blender/blender/blob/v5.0.0/source/blender/makesrna/intern/rna_rigidbody.cc#L1241-L1245) stayed true. It reads an authored flag.

With other constraints present the impulse needed to enforce one equation also depends on their reactions. For a prescribed pull the author could drive Enabled from the signed load and retain the first crossing separately.

### Unreal Engine

**Native damage models and joint limits, composed applied-load decision.** Chaos [sets internal strain](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/Chaos__EDamageEvaluationModel?application_version=5.8) from authored thresholds or material strength and connection area. [Tensile strength](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/PhysicsCore/FPhysicalMaterialStrength?application_version=5.8) is specified in MPa. A nominal 1 MPa over 10 mm² corresponds to 10 N of capacity. That calculation alone says nothing about the signed load actually applied to one fastener.

The [Geometry Collection component](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/GeometryCollectionComponent) can apply external strain to a hit item, with a radius tested against piece centres, propagation depth and attenuation. A larger radius or more propagation can affect neighbours. Enable Notify Breaks and subscribe to On Chaos Break Event. The [event](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/ChaosBreakEvent) identifies a breaking particle and its motion and mass. A failure of one redundant fastener may release no particle at all.

For the star’s seam, [Linear Breakable](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/Physics/Components/PhysicsConstraint/SetLinearBreakable) offers a force threshold. [Get Constraint Force](https://dev.epicgames.com/documentation/en-us/unreal-engine/BlueprintAPI/Physics/Components/PhysicsConstraint/GetConstraintForce) reports the most recent maintaining reaction and returns zero for a broken or uninitialized joint. A listener querying it after break could report zero for the decisive pull. The application would need to retain the applied tension at its source and evaluate the strict rule there.

### Houdini

**Native impact history and threshold operations, composed tensile rule.** [Glue](https://www.sidefx.com/docs/houdini/nodes/dop/glueconrel.html) holds pieces together as one object. Its implicit breaking mechanism accumulates collision impulses. Propagation distributes them through neighbours before accumulating the bond’s `impact`. The iteration count bounds how many links an impact can traverse per solve step. Half-life controls decay. With this mechanism, a sustained pull without collisions can miss the trigger entirely.

There is also a [solver-level Force Threshold](https://www.sidefx.com/docs/houdini/nodes/sop/rbdbulletsolver.html). For glue, SideFX describes the force attribute as the magnitude of the difference between the pieces’ forces multiplied by their average mass. For ordinary linear constraints the [network’s force attribute](https://www.sidefx.com/docs/houdini/nodes/dop/constraintnetwork.html) records the previous step’s reaction magnitude. Neither reading distinguishes authored tension from compression of equal magnitude.

An author could carry applied tension on the selected primitive and use a SOP Solver to remove the bond when that value exceeds 10 N. Placement matters. A pre-solve deletion frees the pieces for the current solve. A decision based on the completed solve can affect the next one. For native breaks, Export Broken Constraints preserves a `broken` group that would otherwise be deleted from the SOP output. Count entries into that group once. A custom deletion needs its own evidence before the primitive disappears.

### What the test distinguishes

Start intact for each trial. Apply **9, 10 and 12 N** to the star’s right actuator and separately to the sheet. Only 12 N breaks the selected bond. An equal compression challenges a magnitude-only rule. Withhold acceptance after the proposed break. Check the original bond and history, no published failure, then one failure identifying the bond and the applied 12 N on retry. The reviewed passages describe solver state, groups and notifications. None establishes coordinated refusal and retry across an independent recipient and the solver.

## 6. Physical separation

### Blender

**Native release of existing bodies, analogy for splitting one carrier.** With two constrained bodies, each already has velocities. With keyframed pieces, [switching off Animated](https://docs.blender.org/manual/en/5.0/physics/rigid_body/tips.html) hands their last motion to physics. Driving both centres along their respective arcs can reproduce a spinning release. Bullet’s [point velocity calculation](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/Dynamics/btRigidBody.h#L460-L466) includes angular velocity crossed with the offset. Neither workflow demonstrates automatic creation of two bodies from one live compound.

**Measured.** To isolate Blender’s animation handoff I drove two separate 6 kg unit cubes along the paths of the future centres in [S3](../CASES.md#s--support-and-failure). I used zero gravity and damping, deactivation off, one substep and a key every frame. At time `t` seconds relative to frame 10 the centres were `(2t, 0) + R(6t/7) (±7/6, 0)`, with the same rotation on each cube. Animated was on at frame 10 and off at 11. I differenced the evaluated poses across 10→11. These cubes test motion inheritance alone. The actual ring’s mass distribution is a separate test.

| Frames/s | Left centre velocity, m/s | Right centre velocity, m/s | Both spins, rad/s |
| --- | --- | --- | --- |
| 50 | (1.99143, −0.99995) | (2.00857, 0.99995) | 0.85714 |
| 100 | (1.99572, −0.99999) | (2.00428, 0.99999) | 0.85714 |

The small X offsets match the previous frame’s **chord** through the curved path. They persisted through frames 19→20. Four substeps at 100 frames/s still gave about ±0.00429 m/s error in X. At 100 frames/s the mark 1/3 m right of the right centre moved at 1.28570 m/s in Y. Giving both cubes only the carrier’s translation while keeping the rotation keys left both centres with zero Y speed and the mark with only 0.28571 m/s in Y. The animation path encodes the missing metre per second.

The [Compound Parent shape](https://projects.blender.org/blender/blender-manual/src/commit/3481be3f6163a7c34e317b685f09fe67ca1057f0/manual/physics/rigid_body/properties/collisions.rst) can model the hole with inexpensive child shapes. Blender [asks the shape for inertia](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L389-L407). Bullet’s [compound calculation](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletCollision/CollisionShapes/btCompoundShape.cpp#L183-L200) approximates it with the local bounding box. For exact 4 × 4 m bounds and 12 kg, that gives 32 kg·m² about the plate normal. The actual ring has 40. The hole can be open to collisions while the rotational dynamics are wrong for this test.

### Unreal Engine

**Native release of clustered children, exact inheritance unverified.** Prefracture the plate into the two desired bones, cluster them and keep the mark on its surviving bone. [Chaos](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/FRigidClustering) stores child-to-parent transforms and can release children and form clusters from remaining children. Inspect the [asset’s density, mass and minimum mass clamp](https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/GeometryCollection). A volumetric asset needs thickness and density consistent with the sheet’s mass per area.

For a free split isolate strain. The default [Master Field](https://dev.epicgames.com/documentation/en-us/unreal-engine/chaos-fields-user-guide-in-unreal-engine) also adds radial and angular motion and noise. Those additions would obscure inheritance. Chaos’s documented momentum restoration concerns the body that collided with a breaking cluster. The release API does not specify each child’s initial point velocity. For an independent single-body control, [Get Physics Linear Velocity at Point](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/Physics/GetPhysicsLinearVelocityatPoint?lang=en-US) samples world positions. Compare the upcoming centres against the released particles in the same units and frame.

### Houdini

**Native compound glue and packed motion, explicit handoff by composition.** [Glued chunks](https://www.sidefx.com/docs/houdini/nodes/sop/rbdmaterialfracture.html) simulate as one compound. On separation inspect each [packed object](https://www.sidefx.com/docs/houdini/nodes/dop/rbdpackedobject.html) by name. Its point carries centre `P`, orientation, velocity `v` and spin `w`. Automatic centre and mass depend on the collision shape. A proxy bridging the hole changes those inputs. Keep the mark on detailed geometry driven by the corresponding piece transform.

[DOP Import](https://www.sidefx.com/docs/houdini/nodes/sop/dopimport.html) offers a useful independent check for a carrier with Position data. Request instantaneous point velocities on transformed geometry at the two centres and the mark. Integrated velocities average motion over time. Importing one point per object gives the overall velocity. For newly created packed bodies, Inherit Velocity from Point Velocity can seed `v` and `w`. The attribute `w` uses radians per second while the Angular Velocity parameter takes degrees per second. This documents an explicit handoff. The precise velocity calculation at native glue separation remains unverified.

### What the test distinguishes

At the last break, with no kick, each centre inherits **v + ω × r**, where r runs from the old centre to that child’s centre in world axes. In [S3](../CASES.md#s--support-and-failure), offsets of ±7/6 m and spin 6/7 rad/s give two 6 kg halves moving at (2, −1) and (2, 1) m/s. Each keeps the spin. The mark at (3.5, 2) keeps (2, 9/7) m/s.

Copying (2, 0) to both halves would still pass the total linear momentum check of (24, 0) kg·m/s. It loses **14 kg·m²/s** of angular momentum from motion of the centres. Add that to the halves’ own spin, 2 × (71/6) × (6/7), to recover 240/7 kg·m²/s about the old centre. Inspect the split before another interval advances. A late refusal must leave one moving carrier and the original mark. A successful retry must leave two independently moving bodies with the same future as uninterrupted separation.
