# Mechanical connections

[Review](README.md) · [Three first proofs](../discovery/PRIORITIES.md#1-mechanical-connections) · [Moving support case](../CASES.md#s--support-and-failure)

**The two joints can produce the same initial velocities at both body centres.** The angles and the motion of the corner tell a fixed attachment and a hinge apart. Releasing the plate asks a third question. What momentum does it already have when the joint stops acting?

I ran a headless collision test in Blender 5.3.1. For the mechanisms I checked the manuals, Unreal Engine 5.x and Houdini 22 references, the installed Houdini hinge definition and Blender 5.0 source including its bundled Bullet solver. All three products model these joints in three dimensions. The ideal impulse calculations below use a separate planar example.

**Ideal impulse calculation for questions 1–3.** Use two uniform square bodies, each 1 m on a side and 1 kg, initially at rest. Put the carriage centre at (−0.5, −0.5) and the plate centre at (0.5, 0.5). They share the corner (0, 0). Apply one upward impulse of 2 N s at the mark (1, 0.5) on the plate. Count counterclockwise rotation as positive. Remove gravity, damping, drives, breaking and contact between the two bodies so the joint is the only way the push reaches the carriage. Keep the same mark, joint location and load when changing the joint.

**Measured in Blender 5.3.1.** I put two active 1 kg boxes of size 2 × 1 × 0.5 m at (−1, −0.5, 0) and (1, 0.5, 0). An upright Empty at the shared corner carried the joint. I turned off gravity, damping, deactivation, friction, restitution and collisions between the linked boxes. I used box shapes, 1 mm margins, 100 frames/s, four substeps per frame and 30 iterations. A kinematic 0.2 × 0.2 × 0.5 m striker at y = 0.83, z = 0 moved through x = 2.4, 2.04 and 3.2 m at frames 1, 10 and 20. The strike was identical in every run. Its impulse was uncalibrated.

| Joint | Largest gap between corners, frames 1–39 | Relative angle at 39 | Gap at 50 if held | Gap at 50 if released at 40 |
| --- | ---: | ---: | ---: | ---: |
| Fixed | 0.0964 mm | 0° | 0.0963 mm | 38.19 mm |
| Hinge | 0.2024 mm | 56° | 0.1381 mm | 58.90 mm |

I transformed the original corners with each evaluated world matrix. In the release trials I keyed Enabled on at 39 and off at 40. On the hinged plate, the position and angle differences per second over frames 39→40 gave (−5.25214, 0.55084) m/s and 2.86634 rad/s. Over 49→50 they agreed to five decimal places, while the held plate reached (−5.31679, 0.30307) m/s and 2.66950 rad/s. The released plate kept moving and spinning. These frame averages cannot resolve a small impulse within a substep.

## 1. Fixed attachment

### Blender

**Direct support for the joint. The off-centre push needs a separate setup.** Make both meshes [active rigid bodies](https://docs.blender.org/manual/en/latest/physics/rigid_body/properties/settings.html). Select both and use [Object → Rigid Body → Connect](https://docs.blender.org/manual/en/5.0/physics/rigid_body/constraints/introduction.html). Position the resulting Empty at the corner and choose [Fixed](https://docs.blender.org/manual/en/5.0/physics/rigid_body/constraints/types/fixed.html). The Empty supplies a frame at initialization. Each body keeps its own copy in local coordinates. The Empty can stay behind as they move.

[Blender's Bullet adapter](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L935-L981) multiplies the world joint frame by each inverse body transform. [Bullet](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btFixedConstraint.cpp#L21-L28) locks all three translations and rotations of those frames. [Validation](https://github.com/blender/blender/blob/v5.0.0/source/blender/blenkernel/intern/rigidbody.cc#L922-L970) removes the solver constraint if an endpoint lacks rigid body data. Even a valid fixed pair can drift. Increase iterations on this joint and compare its error at the same step size.

Blender [applies the combined force of ordinary effectors at the centre](https://github.com/blender/blender/blob/v5.0.0/source/blender/blenkernel/intern/rigidbody.cc#L1982-L2000). Moving an effector towards the mark therefore gives no direct control over the lever. An offset striker can supply contact along the desired line of action. Measure the actual impulse and contact point before comparing magnitudes with the ideal trial.

### Unreal Engine

**Direct support through a configured Physics Constraint Component.** Start from Epic's [two-mesh Blueprint](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics-constraint-component-user-guide-in-unreal-engine), enabling Simulate Physics on **both** components for a free carriage. Position the joint and bind the components. [SetConstrainedComponents](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/UPhysicsConstraintComponent) computes frames from the current placement. [FConstraintInstance](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/FConstraintInstance) holds a position and primary and secondary axes in each body's frame. Lock X, Y, Z, both swings and twist. Use [AddImpulseAtLocation](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/Components/UPrimitiveComponent?application_version=5.5) on the plate at the transformed mark.

The [Chaos joint solver](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/FPBDJointConstraints) handles the particle pair and records linear and angular impulses and remaining violations at the end of the constraint solve. Three [joint settings](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics-constraint-reference-in-unreal-engine) can obscure the result. Parent dominance suppresses recoil. Projection can reposition a child after solving, hiding error at low iteration counts. Shock propagation increases the parent's effective mass late in the solve and can add energy. Leave all three off when checking the two bodies' momentum.

### Houdini

**Composition of native hard constraints and packed body data.** Give each piece a distinct name in an [RBD Packed Object](https://www.sidefx.com/docs/houdini/nodes/dop/rbdpackedobject.html). The simulation stores each body's mass, pose and velocities on its point. Supply a separate [Constraint Network](https://www.sidefx.com/docs/houdini/nodes/dop/constraintnetwork.html) with a two-point primitive. Put both endpoints at the initial corner with matching orientations and one piece name each. Relative anchors follow the named bodies. An empty name pins to the world. A nonexistent name skips the constraint.

In [RBD Constraint Properties](https://www.sidefx.com/docs/houdini/nodes/sop/rbdconstraintproperties.html), choosing Hard controls which parameters appear. The operative values are the attributes. Match `constraint_name` to the Hard relationship's data name, set `constraint_type` to `all` and use [zero rest length](https://www.sidefx.com/docs/houdini/nodes/dop/hardconrel.html). Omitting the type defaults to position alone. Glue takes a different route by combining pieces into a compound body.

For a short push, supply the plate's centre force and the corresponding torque `(mark − centre) × force` before Bullet solves. A finite push acts over a changing arm. To isolate the joint response to the ideal initial impulse, start the carriage at rest and use [Inherit Velocity from Point Velocity](https://www.sidefx.com/docs/houdini/nodes/dop/rbdpackedobject.html) on the plate. Supply its unconstrained `v = (0, 2, 0)` m/s and `w = (0, 0, 6)` rad/s. Bullet must then redistribute the motion. The network reports force and torque **magnitudes** from the previous step. Those alone cannot reconstruct a signed reaction.

### What the test distinguishes

The pair's centre gains 1 m/s upward. The impulse adds 2 kg m²/s of angular momentum about that centre. Each square contributes 1/6 kg m² about its centre plus 1/2 kg m² from its offset. The combined inertia of 4/3 kg m² gives **1.5 rad/s for both bodies**. The corner moves at (0, 1) m/s. Over several steps, express the plate centre in carriage coordinates and compare the relative angle. Both should stay at their initial values within measured solver error. A parented drawing can hold that pose without transferring momentum.

## 2. Hinge

### Blender

**Direct support.** Keep the two active bodies and put the Empty at the same corner. Set [Hinge](https://docs.blender.org/manual/en/latest/physics/rigid_body/constraints/types/hinge.html) with the Empty's **local Z** perpendicular to the plane and the Z Angle limit off. Check that axis even if other joints in the scene use X. [Blender constructs two local frames](https://github.com/blender/blender/blob/v5.0.0/intern/rigidbody/rb_bullet_api.cpp#L983-L999) from this placement. During the swing, transform each stored corner by its own evaluated body pose to find the moving pin.

[Bullet's hinge](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btHingeConstraint.cpp#L335-L355) normally supplies five equations per solve, three keeping the positions together and two aligning the axes. A limit that engages or an enabled angular motor adds a sixth. A stop at the initial angle can therefore spoil the comparison. Track the maximum pin gap as well as the turn. Moving the Empty halfway through playback does not redefine those initial local anchors.

### Unreal Engine

**Direct support by changing one angular freedom.** Leave all translations and both swings locked. Free Twist and align the constraint frame's **local X** with the hinge axis. Epic's [property table](https://dev.epicgames.com/documentation/en-us/unreal-engine/physics-constraint-reference-in-unreal-engine) gives conflicting axis descriptions in the rows for angular limit angles. The [twist type](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/FTwistConstraint) identifies X, and the [body reference frames](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/FConstraintInstance) identify each primary axis as twist.

Bind after placing and rotating the component. For explicit local frames, [SetConstraintReferenceFrame](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/UPhysicsConstraintComponent) changes an active joint's local pose immediately or supplies it at initialization. Rebinding later can change the reference for measuring the swing. Read current twist, both swings and the two transformed corner positions after the solve. A changing twist with negligible swings and pin separation identifies the intended freedom. An angular drive would introduce its own target and torque budget.

### Houdini

**Direct support for separate RBD objects. Packed pieces use a composition.** The [RBD Hinge Constraint](https://www.sidefx.com/docs/houdini/nodes/dop/rbdhingeconstraint.html) uses two attachments along a line. Select the plate, specify the carriage as Goal Object, place the hinge at the corner and set its world direction and length. Mirror Constraint makes the bodies affect each other. A blank goal fixes the hinge in world space. The asset derives local placement from the initial world location.

**Installed definition.** In Houdini 22.0.466, SideFX’s `hotl` shows two RBD Pin Constraints and an Apply Relationship inside `OPlibDop.hda → rbdhingeconstraint`. The pins use separate attachment positions. This explains how one line can restrict motion while leaving twist about that line available. I inspected the node wiring without running the solver.

The [shelf tool excludes packed primitives](https://www.sidefx.com/docs/houdini/shelf/rbdhingeconstraint.html). For packed pieces meeting along a seam, [RBD Constraints From Rules](https://www.sidefx.com/docs/houdini/nodes/sop/rbdconstraintsfromrules.html) can generate hinge geometry at intersecting surfaces and group the result for editing. For the particular marked corner, the [network's anchor attributes](https://www.sidefx.com/docs/houdini/nodes/dop/constraintnetwork.html) suggest a more explicit route. Use one Hard position primitive with `condof = 3` and a Hard rotation primitive with `condof = 2` and `condir` along the hinge. Keep separate anchor points for those settings. This particular combination is a proposed composition of documented freedoms, unverified in a running scene.

[Bullet settings](https://www.sidefx.com/docs/houdini/nodes/dop/hardconrel.html) trade compliance against stability. Greater force mixing allows more error under load. Aggressive correction can destabilize the solve. Compare corner drift while changing just the hinge's iteration count.

### What the test distinguishes

An ideal frictionless pin transmits an impulse at the corner and allows relative rotation. Solve for equal corner velocities using equal and opposite pin impulses. The carriage receives (0.75, 0.25) N s. Its moment about the carriage centre is −0.25 N m s. The opposite reaction and the external push give the plate +0.75 N m s.

| Immediately after the same push | Fixed | Hinge |
| --- | --- | --- |
| Carriage centre velocity, m/s | (0.75, 0.25) | (0.75, 0.25) |
| Plate centre velocity, m/s | (−0.75, 1.75) | (−0.75, 1.75) |
| Carriage and plate angular velocities, rad/s | +1.5, +1.5 | −1.5, +4.5 |
| Shared corner velocity, m/s | (0, 1) | (1.5, −0.5) |

The fixed joint transmits the same corner impulse **plus a couple** contributing +0.5 N m s to the carriage and −0.5 N m s to the plate. The hinge transmits no such couple. Follow the two local corners and the relative angle. In the hinge trial the corner itself moves, both bodies react and the initial relative angular speed is 6 rad/s.

## 3. Release

### Blender

**Direct control of enforcement. Velocity continuity is a separate check.** Animate [Enabled](https://docs.blender.org/manual/en/5.0/physics/rigid_body/constraints/introduction.html) on the joint while both bodies remain dynamic. The [property setter](https://github.com/blender/blender/blob/v5.0.0/source/blender/makesrna/intern/rna_rigidbody.cc#L461-L480) forwards the flag to [Bullet](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btTypedConstraint.h#L201-L209). Its [sequential solver](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/ConstraintSolver/btSequentialImpulseConstraintSolver.cpp#L1319-L1329) gives disabled constraints zero equations. This path writes neither body's velocity. Pair collision suppression has a [separate lifetime](https://github.com/blender/blender/blob/v5.0.0/extern/bullet2/src/BulletDynamics/Dynamics/btDiscreteDynamicsWorld.cpp#L631-L649) tied to adding and removing constraint references. Check collision behavior separately after disabling.

[Blender updates the simulation before its frame's substeps](https://github.com/blender/blender/blob/v5.0.0/source/blender/blenkernel/intern/rigidbody.cc#L2207-L2285) and can return cached results without stepping. Recompute from before release. The [animation tips](https://docs.blender.org/manual/en/5.0/physics/rigid_body/tips.html) describe velocity handoff when Animated switches off on a body and warn that re-enabling a misaligned joint can inject motion. [Child Of](https://docs.blender.org/manual/en/latest/animation/constraints/relationship/child_of.html) is a useful analogy for maintaining a visual offset. Neither establishes the moving joint's release velocities.

### Unreal Engine

**Direct command. Exact timing and velocity continuity remain unverified.** Call [Break Constraint on the Physics Constraint Component](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/Physics/Components/PhysicsConstraint/BreakConstraint) for this joint. The [similarly named skeletal mesh node](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/Physics/BreakConstraint) accepts an impulse, hit location and bone. The component command has no kick parameter. Keep both components simulating. Check [IsBroken and the endpoints](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/UPhysicsConstraintComponent). A zero constraint force also occurs on an uninitialized joint.

Issue the command in [PrePhysics and read the completed solve in PostPhysics](https://dev.epicgames.com/documentation/en-us/unreal-engine/actor-ticking-in-unreal-engine). Compare centre velocity, [velocity at the mark's world position](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/Physics/GetPhysicsLinearVelocityatPoint?lang=en-US) and [angular velocity in radians per second](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/Components/UPrimitiveComponent/GetPhysicsAngula-_1?application_version=5.5) with the last completed frame. A frame can contain [multiple physics substeps](https://dev.epicgames.com/documentation/unreal-engine/physics-sub-stepping-in-unreal-engine). The frame bracket alone cannot locate the release inside that sequence. Chaos distinguishes [a transient break indication from persistent broken state](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Chaos/FPBDJointConstraints). The component documentation leaves the exact callback behavior for a deliberate break unresolved.

### Houdini

**Composition through a timed edit of live constraint geometry.** In the [Constraint Network](https://www.sidefx.com/docs/houdini/nodes/dop/constraintnetwork.html), tag the chosen joint's primitives together. Connect a [SOP Solver](https://www.sidefx.com/docs/houdini/nodes/dop/sopsolver.html) to the relationship and delete that group at the chosen simulation step. Keep both packed pieces, including their current `v` and `w` in the simulation. Remove both primitives of the composed hinge. Deleting only the rotation constraint leaves a point connection.

A relationship solver runs once on shared geometry before objects solve. Internal `ConstraintGeometry` on one packed object instead permits edits during the step. Reimporting the original network through Overwrite with SOP can restore the removed link. A deliberate deletion also removes the primitive one might inspect for a solver-generated `broken` group. Record the selected identities and time separately.

The SOP Solver can copy geometry and recook its inputs. [Global substeps](https://www.sidefx.com/docs/houdini/nodes/sop/rbdbulletsolver.html) allow custom work to run more often at a memory cost. Additional internal Bullet substeps alone do not give that custom edit more execution points. The documented deletion determines when restraint ends. The change in each piece's velocity across that boundary remains unverified.

### What the test distinguishes

Disconnect while translating and spinning. For each body compare centre velocity and angular velocity immediately across the edit. For the mark, rotate its local offset into world coordinates and compare `v_mark = v_centre + ω × offset`. Released immediately after the fixed push, the mark starts at (−0.75, 2.5) m/s. A centre-only handoff loses 0.75 m/s there. During subsequent free flight the mark keeps turning around the plate centre.

For the separate [translation check](../CASES.md#s--support-and-failure), two 1 kg bodies sharing +1 m/s receive +6 N s together through the combined centre. Both reach +4 m/s. Disconnect and apply −2 N s to the carriage alone. Expect +2 and +4 m/s. Repeat the rotating case with a neighbouring mount. Its joint survives, and a stale release must leave a replacement intact. These lifetime and no-kick checks need direct evidence beyond a disappearing joint guide.
