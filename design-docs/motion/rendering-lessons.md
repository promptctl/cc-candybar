# Rendering lessons from Crosswind

This study explored a renderer-first approach. Use its visual comparisons for [CandyMotion v2](../motion-v2/README.md) after the headless foundation works.

**Shatter + Assemble & Scramble is the Three.js-first study.** The [first test](#the-threejs-first-study--shatter--assemble--scramble) is whether we can assemble a segment and scramble its glyphs together after a center-out rupture.

Crosswind started by solving layout, input and physical response. The first useful drawing was a browser button. By the time we wanted light, we had already chosen the shape of the data that survived layout, which surface got a transform, how we clipped ink, what “in front” meant and how to tell when a frame was ready. Those decisions are part of the renderer architecture.

Retrofitting a renderer tells us the cost of those decisions. Starting the shatter study with Three.js lets us ask which ones we would have made anyway. Keep those results distinguishable. A successful retrofit alone cannot establish the best starting design.

## What the first seven tickets taught us

Evidence below comes from the [F07 code](https://github.com/promptctl/cc-candybar/tree/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion), the [browser exercise](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/browser/crosswind.ts) and the [runtime probe](https://github.com/promptctl/cc-candybar/blob/1f48dafcfe13c8cdbc89eab1e6d717455eb42a95/docs/design/motion-runtime.md). The questions for a future renderer are design hypotheses.

### Start with one bit of text

The [RichJS adapter](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/rich.ts) gets fitted lines, owners and spans from the same draw. It keeps the final anchor lookup for hit testing. For painting, it takes text out of the body runs and gives it to styled spans. That is enough for A17. A string by itself cannot tell the next renderer which cells belong to a powerline join, which run supplied the color or which glyphs belong on a broken piece.

**Lesson.** Decide what survives text layout before deciding how to get ink onto a surface. Try a real joined segment, a wide character, a changing percentage and a two-line label on day one. Compare the visible cells, the action under the pointer and the physical surface in the gap. Picking a texture or glyph strategy first would quietly decide which of those questions the API can answer.

### One control already has several geometries

[Slot fitting](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/geometry.ts) finds an area-weighted center for a collection of spans. The support is a destination. The body can be somewhere else. Its visible spans can be separated by air. Its water chamber has a fixed physical length while the gauge stretches to fit the label. An exit closes a visual clip without shrinking the collider.

**Lesson.** A single rectangle or mesh cannot stand for all of these meanings. Identify which geometry the host measured, which the solver touched and which the viewer saw. Share their placement and transforms. Resize text during slosh. The camera, the collider and the gauge should each change only for a reason their owner understands.

### Layout, camera and device scale are three different changes

A narrow React panel can wrap a control that stays on the first line in RichJS. That moves one physical destination. The [coordinate conversion](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/coordinates.ts) undoes an enclosing positive axis-aligned scale for input and measurement. Changing pixel density changes the [plot’s backing resolution](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/air-ink.ts). Neither display operation should jolt the water.

**Lesson.** Test two layouts of the same application and two views of the same physical layout separately. Different layouts need separate physical histories. Two cameras can share one. Map one press from the display back through the camera, pose and actual fitted span. Repeat it after a resize with the pointer stationary.

### Paint order currently does three jobs

The [DOM presenter](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/dom.ts) reorders native buttons. The [gesture code](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/gestures.ts) tests the drawn controls in order. A flat layout lets drawing, focus traversal and overlapping pointer targets agree much of the time. A vane crossing a label in depth can change the visible target while the user's intended keyboard order stays the same.

**Lesson.** Make the differences observable before choosing a scene hierarchy. Occlusion asks which surface is visible. Picking asks which visible point can act. Focus asks which operation comes next. A clipped piece of retired artwork may still be seen but has no live action. A ray hitting its geometry cannot settle the input question.

### Sharing the world is different from sharing a picture

Water already reacts to Rapier. Fibers already react to the vane through moving air. Yet Crosswind draws water as a CSS polygon clipped into label spans, air and particles on a canvas, the [tow and rail](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/guides.ts) with positioned elements, and text on buttons. None of that tells the light where an occluding surface is or which way the water faces.

**Lesson.** Work from one accepted set of surfaces, transforms, materials and sources. A second hand-maintained copy of the arrangement for shadows would drift under refit or drag. The decisive observation is whether an independently added receiver gets the right shadow when the vane moves, including when the shuttle is untouched.

### Writing a value and seeing a frame are separate events

In an offscreen Chromium check I turned a pivoted tank to approximately 176°, then changed its fill from 36% to 69%. Reading the accepted frame immediately still returned 36%. The next accepted frame showed 69% against the opposite wall. This was an ad hoc observation. The [pivot test](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-liquid.test.ts) covers continued motion and the [tank tests](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/unit/motion-liquid.test.ts) cover the lower wall.

[Publishing](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/view.ts) today means the synchronous presenter returned successfully. A failed presentation keeps the last accepted reading and revokes input. It says nothing about when the GPU finished or the screen scanned out.

**Lesson.** Agree what one frame commits before introducing delayed work. Change the action and geometry while an earlier result is outstanding. Old pixels, new hit targets and a new label must never masquerade as a single accepted frame. Check recovery with the simulation at rest as well as in motion.

### A scene needs a resource owner

On one M4 Max the runtime probe found that two session panels shared a budget of 16 WebGL contexts. Creating ten contexts in each lost the oldest two in each. The probe also distinguished a successful compute readback from a successful drawing. The packaged WebKit page, headless WebKit and Chrome exercise different runtimes. The measured number is specific to that setup.

**Lesson.** Count contexts, allocation, uploads and releases across the real panels. A world, an output, a scene and a graphics device can have different lifetimes. Hide one output, resize another, wake the first and dispose both. Verify that the survivor still draws and the last owner releases the work. A per-control renderer would spend the measured budget on a single busy statusline.

### Measure where the work moved

The [F07 timing record](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/README.md#check-behavior-and-cost-offscreen) covers two views. In 0.5.0 the first transfer took 1.3 ms p95 in the measured callbacks. The [normal release](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/tracers.ts) launches 36 pairs per view. The [busy run](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/browser/crosswind.ts) launches 180 pairs per view on the return trip. Those runs took 3.1 and 5.3 ms p95 respectively. The burst sizes count launches, including grains which may have left the scene before sampling ends. The callbacks stopped at rest. These are local observations of CPU work, excluding later browser paint.

**Lesson.** Reuse the interventions. Measure what gets rebuilt when only one digit changes, what gets uploaded when only the lamp moves, and what gets presented when the water keeps moving after the shell stops. A shorter JavaScript callback can simply mean the cost moved into a texture upload or later GPU work.

## The Three.js retrofit in Crosswind

**A real light exposed a camera decision.** From directly in front, the free surface of a tank is edge-on. The F08 drawing elevates an [orthographic camera](https://threejs.org/docs/pages/OrthographicCamera.html) 60° above the front view. It moves raised controls along that sightline and scales the vertical frustum to preserve their layout coordinates. At 480 CSS pixels per metre the tank’s 4 mm breadth now shows about 3.3 pixels of top surface. A wider label stretches the gauge. The physical slope still comes from differences of depths divided by the distance between columns in metres. The gathering study will need to distinguish which coordinates describe the material and which describe where to show it.

**Light is a good witness.** In the [drawing exercise](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/browser/motion-light.ts), a vane halfway between lamp and receiver casts a shadow at twice its projected position minus the lamp position. With the source fixed, moving the vane from one receiver to another took the first red-channel sample from 172 to 235 and the second from 174 to 117. Removing the vane gave 235 and 174. A second lamp lit the shaded point. Two equal-volume profiles crossing at the same place gave different highlights in both headless Chrome and the packaged WebKit child. These numbers describe one run. The checks look for the directional changes.

**Coverage and ink can change separately.** The fitted runs cast shadows and write a stencil that constrains the wet surface. Text uses an unlit texture over the face. A raised control covers the lettering behind it and wins a press there, while the layout keeps its keyboard order. One lamp edit can change the shadows without changing the simulation or rasterizing a glyph. That separation also matters when the ink is scrambling. This station tested a few shadow-casting [spotlights](https://threejs.org/docs/pages/SpotLight.html). Giving each hot fragment its own shadow map would multiply the work by the number of emitters.

**Sharing the graphics device has a price.** One [WebGL renderer](https://threejs.org/docs/pages/WebGLRenderer.html) submits a separate scene per view, then copies that region into the view’s canvas before publishing its actions. In an offscreen probe with three controls in each layout, 14 lamp moves across 638 × 112 and 512 × 112 outputs at scale one produced 28 image copies covering 1,803,200 pixels and zero new text uploads. Changing one reading uploaded two label canvases. The 95th percentile of those 28 copy calls was about 0.2 ms on the M4 Max Metal path and 17 ms on the software SwiftShader path. These are short local samples of call duration. A synchronous return acknowledges submission and copy, with GPU completion and scanout still unmeasured. Measure the complete path on the target before choosing a shared surface for production. Compare a [single canvas with multiple viewports](https://threejs.org/manual/pages/multiple-scenes.html) where the host permits it.

**Restoration changes resource ownership.** Forcing context loss revoked both views’ input. Initially the pictures came back, then closing a view produced invalid deletes in the restored context. Releasing each scene’s resources during loss fixed this. I forced loss at rest on Chrome and WebKit, restored both outputs, closed one, changed the light on the survivor and closed the last. One context served both views and was released at the end. A screenshot of the recovered frame alone would have missed the bug.

**The physical world outlives a bad picture.** A negative lamp intensity initially destroyed both the lamp and the simulation. Handling this as a failed presentation preserved the vessel but released the operator's grip. Now a rejected light or material input leaves the last accepted property in place and reports the error. The grip, live reading and action continue. Losing the graphics context still withdraws actions because the view cannot offer a current picture. The [recovery exercise](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-light.test.ts) also hides the carrier without retiring its body. Separate the set of surviving physical objects from the ordered set of surfaces that can paint and receive input. Measure the cost of each independently. A CPU-only browser can exercise real GPU drawing commands at chosen simulation times while a second run checks every settling frame using the DOM.

## The Three.js-first study · Shatter + Assemble & Scramble

**The first experiment needs the whole interaction.** The rupture spreads from the middle outward, turning solid material into dozens or hundreds of glowing-hot fragments. On the way in, the segment assembles **and** its glyphs scramble into the live reading. Watch the *same incoming segment* for both. A scramble elsewhere in the bar, or an assembled label that starts scrambling after the landing, would miss the combination.

### Where to see it

The visual starting point is the shipped renderer switch. In the [motion playground](https://promptctl.github.io/cc-candybar/main/motion.html#event=ansi&columns=84&seed=813&at=260&speed=normal), try **Letters** and **Shatter & Assemble** in each direction. [The native window handoff](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/handoff.ts) and [the playground](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/site/ui/motion-player.ts) select the same composition and mount the same impact renderer. The [preserved Demo v6](../renderer-transitions/renderer-transitions.html) and [Juiced cast](../renderer-transitions/juiced-scramble-3381761021.cast) preserve the earlier visual study and the terminal cells respectively. In that preserved HTML, watch the Juiced cells build up and resolve under the scramble on the forward trip, then watch the pieces gather and land on the WebKit return. The new study needs the physical gathering and changing glyphs together on one arrival. The cast alone can't show the hot fragments.

I ran both shipped choices in both directions at normal speed and inspected frames in headless Chromium. These observations are for the Bar builder at 84 columns and seed 813. The live links follow main. To reproduce this version, run `pnpm site:build` in the [F07 checkout](https://github.com/promptctl/cc-candybar/tree/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/site), serve `site/dist` and use the same choices in `motion.html`. Counts cover the whole bar across overlapping sections.

| Moment | What the renderer showed |
| --- | --- |
| [260 ms toward ANSI](https://promptctl.github.io/cc-candybar/main/motion.html#event=ansi&columns=84&seed=813&at=260&speed=normal) | A hot opening cuts through both rows. Material survives on both sides. Both choices showed 549 particles at 88.6% mean heat. |
| [525 ms toward ANSI](https://promptctl.github.io/cc-candybar/main/motion.html#event=ansi&columns=84&seed=813&at=525&speed=normal) | With Letters, scrambling cells are visible under flying sparks. The last outgoing label is still solid. The count for the entire bar is 1,295. |
| 880 ms toward ANSI | Shatter & Assemble gathers cool-colored pieces into the destination while earlier sparks skid and cool below. The incoming glyphs lack the scramble. |
| [880 ms toward WebKit](https://promptctl.github.io/cc-candybar/main/motion.html#event=webkit&columns=84&seed=813&at=880&speed=normal) | Letters erases on departure and gathers on arrival. Shatter & Assemble also ruptures the departing material. |
| 2,560 ms | The destination is legible and the particle count has reached zero. |

The [scheduler](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/choreography.ts) chooses a strike from the fitted overlap and orders the wave by distance. The origin can be off the geometric midpoint. The [breakup](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/launch.ts) subdivides occupied spans into tiles up to five CSS pixels on a side. Each tile disappears when its fragment launches. Light, fast flecks and heavier chips share the scene. The [spark layer](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/sparks.ts) extends beyond the bar, so the debris can outlive the replacement. Those are useful observations about the look and workload. The exact tile size, count and timing are measurements of this implementation.

### Why the combination is hard to express today

[Letters toward ANSI](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/animations.ts) spreads the shatter composition and replaces its entrance with lettering. The [surface type](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/impact.ts) chooses between whole ink, transferred tiles and lettering. The [painter](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/impact.ts) makes the same choice. One option answers *where is there material?* Another answers *what character should appear here?* The type makes the answers mutually exclusive. It protects a real constraint. Transferring tiles must keep their release coordinates. Recoiling or changing the lettering cannot move the openings in the material. Sample the ink through that geometry.

**The first design test** is to change the lettering without changing the arriving matter. Replay one rupture with the same inputs. During assembly, change the reading. The assembled portion should be able to show a scrambling glyph, empty space should stay empty, and the incoming pieces and cooling debris should keep moving. Now vary the gathering motion with the same reading. The result should resolve to the same current text and operation. This exercises geometry, ink, heat and interaction together while the API is still cheap to replace.

I’d give the material distribution and the glyph content independent inputs to the same Three.js drawing. I’d compare approaches using the real joined text, population, light and timing above. A new combined preset by itself would leave the next combination just as hard to express.

### What changed when Three.js owned Shatter from the start

[Shatter](https://promptctl.github.io/cc-candybar/main/shatter.html) switches from WebKit to Juiced and back. After each 800 ms hold the finished bar becomes the source of the next break. **Per segment** uses [Candybar’s scheduler](../../src/render/choreography.ts) to choose a point of impact and stagger the segments in each direction. Each incoming segment can gather as soon as its turn arrives and its footprint clears. Other segments can still be breaking.

**Tune the spacing.** **Shatter stagger** and **Assemble stagger** independently scale the time between scheduled starts. At 1× the spacing follows Candybar. At 2× the gaps double. At 0× the segments share a scheduled start, but each incoming segment still needs clear space. **Shatter speed** controls the press and fracture, and **Assemble speed** controls how quickly the pieces gather.

Each incoming label scrambles at full speed until its last piece lands. **Speed ease-out** controls how quickly the glyph changes slow down. **Letter ease-out** controls how quickly letters settle over the same **Resolve time**. **Playback speed** changes how fast you see the whole run. The readings belong to this demo and run independently of a Claude session.

**Keep a tuning preset.** Use **Save preset** to name the current settings and **Saved presets** to load them. The browser stores presets for this site, including its port. For another preview address or a later session, use **Export JSON** and **Import JSON**. Type a whole number from 0 to 4,294,967,295 in **Seed** and press Enter or leave the field. **Shuffle** picks another seed. The seed controls the strike, segment grouping, cut pattern, fragment motion and scrambling letters. A preset stores that seed, the handoff, the scramble switch and all slider values, including both staggers and disabled scramble controls. Older presets load with both stagger controls at 1×. The playhead and pause state belong to the viewer.

**Give presence to the caller.** The first version assigned each chip a return address on a second face. That baked a round trip and equal footprints into the geometry. It also made an exit require a destination. Now an item owns its fitted material, an occurrence owns its impression and attachments, and the world keeps the released matter. The [demo player](../../site/ui/shatter/playback.ts) translates the fitted timing into delays for the [study API](../../site/ui/shatter/sequence.ts). The same API works with a plain item and no bar layout.

```ts
const scene = stage(current)
scene.play(shatter(), waitForLastBreak(), assemble(next, { ink: scramble() }))
```

The example uses **At last break**. Omit `waitForLastBreak()` to let each newly available footprint accept material while neighboring sections break. For **After last ember**, use `scene.play(shatter(), waitForEffects(), assemble(next))`. Use `shatter({ speed: 0.6, energy: 1.2 })` to change the sweep and burst independently, or `assemble(next, { speed: 1.2, ink: scramble(0.8) })` to control gathering speed and the time letters take to resolve after landing. A later `play` replaces pending commands. An immediate exit releases the incoming chips with their current velocities and cancels those still waiting for supply. For changing data the host can supply a snapshot function as the third argument to `stage`. Capture the impression when the item retires. In a sequence such as `scene.play(assemble(badge), shatter())`, the label can change many times between the request and the actual exit. The [badge example in the tests](../../test/unit/shatter.test.ts) uses a longer sequence without RichJS. The host advances simulation seconds from `scene.time` while awake. The demo player seeks within the current direction at fixed steps with the current settings.

**A join has two neighbors and one area.** A uniform cut through a painted strip erased the identity of its parts. The RichJS fit gives both adjacent bodies a claim on the separator cell. Splitting the measured Powerline silhouette into a tip and its complement gives each [support](../../site/ui/shatter/matter.ts) its own mass, inertia and clearance. For a plain item without scheduled strikes, each row starts on the left and the fracture front trips the next press. With the fitted bar, each press starts on its own schedule. The support compresses before it fractures from the middle. The unloaded carrier here weighs a quarter of the complete panel. A chip contributes mass and rotational inertia while attached. Striking a half-assembled section draws work from just the attached material. The press supplies work and the incoming pickup supplies material. Gravity, dissipative impacts, cooling and local momentum transfer continue in one world. Clearance tests use fitted footprints. Flying chips can cross those footprints.

**Keep the inscription on the material.** On a wide screen [pause during assembly](https://promptctl.github.io/cc-candybar/main/shatter.html?at=0.89), move **Tokens** and toggle **Scramble**. Some digits are seated, some are missing, and each flying chip carries its own texture coordinates. The two layouts have independent paper, ink, cut patterns and actions. A live reading only changes its inscription. The meter accepts clicks when all its pieces have landed and its letters have resolved. The controls tune the whole loop. Rewinding preserves the current settings. The code panel shows the current animation. The pin action lives on the fitted body, excluding the joins. It withdraws immediately on removal or loss of the graphics context, and returns on a fully attached and legible meter. The compact layout is chosen at startup.

**Let resources die independently.** All chips contribute to one incident-light target. A second pass lights the fitted material and the floor. The first chain shared the quad’s index and position attributes across drawings. Disposing the old geometry deleted the buffers still used by the new one. The simulation correctly reported a seated label while the screen went blank. Owning those buffers per drawing fixed it. The [headless browser check](../../test/browser/shatter.ts) reads the submitted pixels through the last ember, rewind and context restoration.

**Measure each clock.** One 1× Chain run with seed 813 and device scale 1 on this Mac gave the following measurements. They cover JS including submission. GPU completion and display latency are separate.

| Headless host | Callback median / p95 | Frame interval median / p95 | Instanced draws | Texture uploads |
| --- | --- | --- | ---: | ---: |
| Chrome 1280 × 900 | 1 / 2.4 ms | 16.7 / 16.7 ms | 668 | 101 |
| WebKit 390 × 844 | 2 / 3 ms | 17 / 18 ms | 522 | 73 |

Count WebGL2 `drawElementsInstanced` and `texSubImage2D` from navigation through autoplay. Time callbacks that issue draws with `performance.now()`. Subtract successive distinct frame timestamps for scheduling and leave pixel readback out of the sample. Both hosts issued zero further draws or uploads over the following 200 ms. Motion streams transforms every frame. The [atlas](../../site/ui/shatter/art.ts) rerasterizes changed sections only, but each change still uploads the entire ink sheet.
