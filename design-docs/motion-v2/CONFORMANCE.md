# What an author should be able to predict

**Proposed cases for review.** These are paper traces through the [model](MODEL.md) and [participation contracts](PARTICIPATION.md). Each prediction is a future test. The small numerical laws below define individual fixtures. They make no claims about a particular native engine.

## The architecture checks

Each row starts with a scenario from [the approved design, section 9](CORE.DESIGN.md#9-how-i-would-verify-that-this-architecture-is-actually-good). Read across for the causal path and a change that could disprove it. For a comparison keep all other simulation inputs, initial state, step and numerical settings fixed.

| Scenario | From input to observation | Change or control |
| --- | --- | --- |
| Construct a world without importing transition functionality. | Attach a sheet, overload one bond, emit a grain from its material budget. Flight demands steps. An outlet takes the grain. The remaining sheet rests until struck. | Omit the strike. The sheet stays present with zero timed wakes. |
| Delete every active transition while fragments are falling. | Cancel pending releases and subscriptions. Accepted motion continues. | Explicitly release one surviving attachment. Only that connection disappears. |
| Leave a transition waiting indefinitely on an unchanged physical condition. | The footprint is occupied by a sleeping body. A false clearance reading registers a dependency. No timer or polls remain. | Move that body out by an edit. The new accepted reading permits one subsequent request. |
| Give a particle population a fading glow. | A presenter samples an age-based curve on the observed particles. A bright trail can keep fading after the last particle comes to rest. | Disable the effect and remove the presenter. Compare trajectories, membership, physical storage, pending work and continuation at equal ticks. |
| Use the same drag operation on two independently authored populations. | Use the impulse fixture below. Different relative velocities yield +0.4 and −0.2 N s. | Match one population to the wind. Only its impulse becomes zero. |
| Use the same breakable relationship in a machine and a shatter effect. | Give the seam of a mechanical star and a sheet bond the same rule for applied tension. A 12 N opening force above a 10 N limit breaks each once. Connectivity determines the resulting bodies. | At 9 N neither fails. An explicit disconnection emits no failure occurrence. |
| Replace a vessel with different geometry. | Replace both the collider and liquid boundary derived from one shape. Measure the same initial volume at rest in a wider straight-sided region. The fill height decreases. | A drawing-only change leaves containment and fill unchanged. A shape missing boundary sampling fails atomically. |
| Attach a second camera. | Both views read the same accepted pose. A faster view can repaint between steps. Physical readings at equal ticks agree. | Detach both views. Outstanding physical work remains identical. |
| Run without a renderer. | Drive a headless clock, measure a constrained body hitting a stop and observe its impulse and eventual rest. | Add a renderer with an irregular cadence. The same inputs yield the same impulse history. |
| Change only playback speed. | The clock fixture below reaches tick 20 after different host durations. Compare readings and ordered occurrences at that tick. | Pause with a fractional step outstanding. Resume without counting paused duration. |
| Change actual crack propagation speed. | A prescribed front travels 10 mm to a support. At 100 mm/s it opens at 100 ms, before a 150 ms arrival. At 50 mm/s it opens at 200 ms, after arrival. | Change only playback in either trial. The order within that trial stays fixed. |
| Restore halfway through a grip, fracture and fluid interaction. | Restore the branch described below. Under the requested guarantee both branches produce the same release, failure order, displacements, transfers and scheduled work. | Remove a required continuation capability. Refuse the request and identify the provider. |
| Introduce a new physical interaction from an independently authored package. | An external operation binds projected area, application point, incident intensity and a mechanical receiver. An illuminated surface receives a force without teaching mechanics about light. | Turn the surface away. Its force vanishes. Existing drag still reacts to wind. |
| Inspect a world that has been running for an hour. | At 10 ms per tick, inspect tick 360000. One driven hinge still requests intervals. A stationary fragment and a false condition demand none. | Remove the drive, let mechanics settle and inspect again. No remaining interval request or physical timer. |
| Partition a shaped glyph before constructing a world. | Cut the ring in the [lettering fixture](#lettering-and-material) and trace both fragments back to the shaped cluster. Reuse the partition on a mechanical sheet. | Reverse fragment storage. A point in the hole has no owner. A missing required anchor mapping rejects the edit. |
| Replace live text while its old fragments move. | Capture “Publish”, update the live reading to “Deploy”, then change its color. Only live ink changes. | Refit the control without a physical resize. Its target can move while the fragment keeps its shape and velocity. |
| Click an earlier frame after the application changes. | Use the [displayed frame](#displayed-input) after motion and an action edit. Dispatch once to the updated action. | Remove and reinsert the same key. The old hit invokes neither action. |
| Retarget 200 pieces to 175 destinations in flight. | Exercise the [assignment fixture](#changing-destinations). Keep 150 claims, choose 25 new ones and inspect 25 surplus pieces. | Block one approach. All 175 claims can stand with only 174 attached. Retire the blocked target without retiring the piece. |
| Replace prescribed wind with an evolving velocity field. | Supply the same two wind samples from a changing field at the accepted tick. Compare the two impulses below. | Change only the second sample, then request feedback from a read-only field. Reject the latter binding. |
| Withdraw a source after emission. | Emit A and B from a moving source. Withdraw the source, collect A, compact B, then append C from elsewhere. B keeps its flight and identity. | An input for A cannot change C. Rejection leaves membership, B’s motion and pending work intact. |
| Trigger a spark burst on stationary steel and on a scrape. | Use the [fade fixture](#quantities-and-causality). A contact and a direct cue supply the same direction and start intensity. | A geometric overlap alone supplies no solved impulse. Turning off both effects leaves physical work unchanged. |
| Display the same liquid with and without spray. | Observe [one spill](#liquid-and-appearance) from two views. Enable spray and refractive shading in one. | Transfer a measured portion into flight, then collect it. Each amount is integrated and counted once. |
| Lose one output and recover its graphics resources. | Detach a view sharing a device. The other draws. Lose the device, rebuild invalid resources and redraw the latest accepted state. | Reject input on unavailable output. A retry neither steps the world nor replays previously delivered effects. |
| Deliver four equal occurrences between two paints. | Emit four identical completion payloads. Read once after the fourth, then read again. The next batch is empty. | An independent slow reader still gets all four. A rejected emission contributes none. |
| Resume an assignment with pending work. | Save an occupied claim, a blocked approach, an unread break and a scheduled release. Restore and compare the next request and outcome. | A frame cache cannot resume the computation. Retarget one restored branch only. |
| Inspect an intermediate result at rest. | Inspect occupied regions, uncovered destinations and the input behind a waiting condition while physics sleeps. | Change paint alone. A fading view can request a frame with zero physical evaluations or timed wakes. |

## A public extension from first principles

A third-party author supplies a radiation pressure law for a completely absorbing, normally illuminated surface. A prescribed source gives incident intensity. A geometry query gives projected area and application point. Use a fixed beam direction for this fixture. For normal incidence the force magnitude is incident power divided by light speed. Declare the input instant and bind the resulting force to the existing mechanical input. An opaque screen that cuts intensity to zero removes the contribution. Doubling area at fixed normal incidence doubles it. Pressure here is a prescribed external contribution.

Use the same operation for a suspended plate and an independent population of oriented flakes. The provider can supply a bulk selection. A position-only population has no projected area. Reject the binding before advancing. If the beam comes from a simulated source that must recoil, the one-ended declaration no longer suffices. Supply the corresponding physical exchange. The world and unrelated integrations need no knowledge of illumination.

## Lettering and material

Take a host-shaped A with a combining accent. The host supplies one selectable cluster spanning both source code points, with separate accent geometry. Use a square ring for its simplified body. The outer square has side 4 and its centered hole has side 2. In local coordinates the outer corners span (0,0) to (4,4). Cut at x = 2. The body’s area is 12. Each half covers 6. Neither covers (2,2). The accent retains its association with the source cluster. The two area measurements cover the ring alone. Two corners sharing a position can still have distinct artwork coordinates.

Run the cut on values alone. Clip the captured ink to both results. Reorder them and move the right half by +10 in x. Its displayed (13.5,2) samples source (3.5,2). A newly exposed cut edge reports no source ink. Shade it with an explicit edge appearance. Changing the edge color leaves all inherited samples untouched. Reshape the live lettering without changing that sample. A face attribute offered as a corner binding without a conversion fails.

Use the same ring partition on a supported sheet, without the accent or any presentation data. An anchor at (3.5,2) follows the right half. At (2,0.5) both halves touch the anchor. Without a selection or release rule reject the proposed cut, preserve the original connection and publish no split. Supply a right-side choice and accept both the split and remapped anchor together. An anchor naming only the old body cannot infer a new endpoint.

## Displayed input

View A presents a control at x = 20. Before input arrives the control moves to x = 80 and the application updates its action. A click on the displayed coverage at 20 resolves the same admission and invokes its current action once. A click through the hole can reach a displayed control behind it. Captured ink on detached debris carries no action. Reuse the original key for a fresh admission and the old click is discarded even if it overlaps the replacement.

Refit a wrapped row during a drag in view B. Rebind a surviving material point, retain pointer capture and release with current momentum. Cancel instead and withdraw only the temporary grip. A second pointer remains independent. Remove B while A shares its device. A remains interactive. Lose the device, restore and present A. An old hit remains invalid after recovery. Only new hits are usable. A failed fit reports the error and installs no partial placements. Keyboard activation still resolves the live binding through the host.

## Changing destinations

Use 200 compatible pieces and 175 unit-capacity slots. Keep 150 valid claims. For this fixture assign the 25 remaining slots in stable slot order to the lowest available piece identities. Reverse input order and check the same pairs. A proposal giving two pieces the same slot fails without disturbing earlier claims. An atomic swap succeeds. The selection rule belongs to this example.

Move the targets in flight. Preserve motion at the edit, inspect the candidates, claims, approaches and actual coverage independently. Keep one claimed slot behind a fixed stop while the other 174 attach. Let the blocked piece settle with its drive withdrawn. A wait for clearance alone requests no step. Remove the slot and its claim together. The piece survives. Alternatively clear the stop and resume attraction. A claim alone cannot move it.

At the blocked instant save the claims, an unread failure and a scheduled release. Compare resumed and uninterrupted assignments, subsequent delivery and wake. Change only one branch’s target. A retained frame has neither pending delivery nor future work and cannot substitute for this checkpoint.

## Liquid and appearance

Give a vessel 100 mL. Derive highlights, refracted artwork and spray from accepted surface data in one view. The other view and headless run retain the same measured 100 mL, contacts and work. Compare again while a real portion is airborne. With 8 mL transferred to separate flight, 92 remain. Refuse reentry and both amounts stand. Accept 8 into a second empty vessel and the result is 92, 0 airborne and 8 received. Compare transferred momentum at each accepted change with external inputs accounted for. Leaving the airborne portion inside the primary solve must not also introduce it to another integrator.

## Quantities and causality

**Two populations.** Let wind speed be 4 m/s and particle velocities 0 and 6 m/s along one axis. Use a linear drag fixture with coefficient 1 kg/s over 0.1 s. Impulse equals coefficient × relative velocity × interval. The results are +0.4 and −0.2 N s. A receiving air model gets −0.2 N s in total. A prescribed field has no reaction state. Replace the constant field with a sampled field giving the same velocities. The two impulses agree. A spatially varying field can change one sample alone.

**Sparks from steel.** Start a burst at the point of a glancing scrape. Let the streaks follow the tangent with varied lengths and a bright core fading to orange. Replay the same effect from a cue on stationary steel with no mechanical input. Both must work. For a simple linear fade over 200 ms, the brightness multiplier at 0, 100 and 200 ms is 1, 0.5 and 0. A dropped frame skips a sample. The last fade ends repaint demand. No simulated material is spent and no energy threshold gates either burst.

**Glowing material.** In one view give a piece a slowly fading edge. In another draw it unlit. A collision can interrupt the glow. A resting piece stays present when the fade ends. Repeat with both views absent and compare the same physical trajectory, impulses, transfers and wake requests. Measure the draw cost separately from physical work at the intended particle count.

**Borrowed and retained.** Observe B’s position in a borrowed batch and capture it at x = 3. At the end of access discard the borrowed batch. Compact the population, move B to x = 5 and dispose of its world. The capture still reads 3. It cannot act on B, recover discarded history or resume the world.

**Which input matters.** Start with accepted value 2. A producer adds 1 and a downstream operation doubles its input. A current dependency yields 6. An accepted dependency yields 4. Reverse installation order in the same edit. Both predictions stand. Require the producer to consume the current doubled result and the current cycle is rejected. A declared joint numerical solution may replace that cycle. Installing another advance for any already covered state fails.

**Conflicting changes.** Install a body and spring. Replace both endpoints and the spring in one edit. One incompatible anchor rejects the entire change, including provisional provider resources. The old spring still works. Correct the anchor and publish the new bindings together. Address the replacement with the discarded reference or a reference from another world. Neither attempt changes the revision. Dispose and check that each retained resource is released once.

**Shared resources.** Two worlds request the same unloaded native library. Fail the shared attempt. Both receive a cause and neither gets a partial world. Retry successfully, release the first world and query the second. Reverse disposal order. A rigid-only setup leaves optional fluid code unloaded. Repeat with two views sharing a device. The last in-flight use determines release. A visible native panel can still request a repaint while its browser document is hidden.

**Independent delivery.** Two different connections fail during one interval before the next paint. An ordered merge delivers distinct identities even when both report the same load. A reader that samples twice sees one stable revision. A subscriber's release request can be accepted only afterwards. Rejected consequences add no occurrence. Unsubscribe one reader and the other continues to receive later failures.

## Time, work and membership

**History.** Save before adding a target. Add it, redirect an existing piece to it and apply an independent impulse. Replay without the addition in one branch. Report the redirect’s missing target, apply the impulse once and leave the original branch intact. Undo and redo the accepted boundary without repeating host effects.

**Clock.** Choose a 10 ms step. Tick 20 takes 200 ms of host time at 1× or 400 ms at 0.5×. Deliver 15 ms at 1×, then pause for one second. Tick 1 and 5 ms remain. A source due at tick 4 needs 25 ms of simulation time. Resume at 0.5×. Wake after 50 ms of host time. A premature wake after 30 ms leaves 10 ms of simulation time until dispatch. If a cancellation was queued for tick 4 it executes before the due request. A stale timer has nothing to deliver. A cancellation submitted after dispatch cannot undo an accepted emission.

**Idle time.** Let all motion settle at tick 10. Wake a body by a fresh input after one second at 1×. The clock first accounts for 100 idle ticks. No solver advances over them. The first interval with the new input is 110 to 111. Put a source at tick 60 instead. It must run at 60 and any work it creates then participates through tick 110.

**Three ends to one flight.** At tick 8 a fragment of mass 1 kg carries +2 kg m/s of linear momentum. A separate source is due at tick 40. A sequence is waiting for a change in an unrelated footprint.

| At tick 8 | Accepted physical facts | Why the world runs or sleeps |
| --- | --- | --- |
| Rest on a floor | Contact transfers momentum. The fragment retains its identity and can later be struck. | After settling, the next wake is tick 40. |
| Cross an outlet | Remove the fragment and report exported mass and momentum. | The source alone requests a timed wake. Cancel it and the world can sleep indefinitely. |
| Enter a stationary 1 kg collector | In a perfectly inelastic capture with no external impulse the 2 kg receiver moves at +1 m/s. Retire the fragment once. | The receiver now requires advancement. Cancelling the source or the sequence leaves it moving. |

In the third case, reject reception and neither participant changes. The collector cannot gain mass while the donor survives with the same material. A mere sequence cancellation cannot produce any of the three outcomes.

## Live applications

Use each study through the public package in a live consumer and a second application. Supply the same inputs headlessly where they affect simulation. Compare at equal physical instants. Vary the application meaning independently of the motion.

| Study | Composition | Distinguishing check |
| --- | --- | --- |
| Welding | Loaded connections, failure, sparks, departing ink and replacement content | A late deployment result cannot replace a newer selection or revive its action. The old fragments can keep moving. |
| Machinery | Letterpress punch, yielding bed, contact, impression and recoil | A release job completes before the punch lands. Its current URL works. A dispatch queue can cancel an acknowledgement without erasing recoil. |
| Magnetic Type | Fitted clusters, matching, claims, attraction and attachment | Correct a token count in flight. Cancelling an inventory reservation frees its claim independently of the motion. |
| Dandelion | Repeated events, moving sources, prescribed fans and drifting seeds | Four identical events produce four emissions between paints. A transfer monitor can change its backpressure reading without merging those events. |
| Liquid Glass | Reversible paddle wheel, measured fill, surface shading and optional spray | Correct a quota while the liquid sloshes. A context gauge and a cache monitor expose the current reading regardless of the visible wave. |

Share a support between Welding and Machinery. A changed load affects both through the same mechanical state. Each action keeps its own target. Add the other studies to the same environment, vary rendering and interruption independently and recheck idle demand. An independent author then builds the following sixth composition from the published package and public documentation in a clean consumer.

## A combined application

1. **Construct.** Hang a sheet from a moving support. Bind a mechanical drive, breakable relationships and a prescribed velocity field. Give its edge a glow in one view. Mount a wheel with four luminous paddles on a moving liquid gauge in the same world. The assembly selects a coupled provider for liquid and participating rigid state. Do not install a competing advance for those bodies.
2. **Evolve.** Apply the drive. Sample the upward current and feed relative velocity into drag. Change the current independently of the glow. Only the current changes physical motion.
3. **Separate.** The load passes the failure criterion. Recompute connectivity, remap material anchors and distribute momentum. Publish one broken relationship and the resulting bodies together. The piece goes on moving even if the author cancels every scheduled visual change.
4. **Interact.** The piece glances off a vane above the rim. The wheel spins and its next paddle displaces water. Observe a supported native pressure reaction on the paddle. Fade the light on immersion. Raise the axle clear and repeat the strike. The wheel still turns, but the water receives no direct push from a paddle. Vary immersion, support motion or vessel geometry independently. The application changes descriptions. The world still schedules the declared computations.
5. **Present and edit.** Two views draw the surviving regions. A layout change supplies a new destination. A controller can attract a region, contact can obstruct it and a compatible connection can join it on arrival. Retarget mid-flight without teleportation. Replace the action on the visible control. Dispatch once to its current binding. A replaced view cannot invoke an old action. Removing the target ends its influence.
6. **Finish.** A collector accepts the piece. Determine the next interval from the receiver, liquid and remaining mechanical work. Once they actually settle, a waiting milestone alone requires no timer. A subsequent external force can wake the world without a transition or view.

**Continuation control.** During the coupled motion, grip the support at an offset, leave some damage accumulated, one occurrence unread and a future release scheduled. Keep a claimed destination and save with a fractional clock remainder. Restore headlessly with compatible providers. Supply the same subsequent targets and compare assignments, grip motion, release, failure, liquid reaction, event order and next wake at equal ticks. Exercise an independent branch by changing only its target. The original branch and external actions stay untouched. Missing native solver history must yield a specific refusal. The supported integrated case remains a required demonstration.

`// [LAW:behavior-not-structure] Each control changes an input or a capability and predicts what a consumer can distinguish.`
