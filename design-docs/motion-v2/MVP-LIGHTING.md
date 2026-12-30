# Lighting moving print

**Tranche 6 proposal for review** · [MVP](MVP.md) · [Three-product comparison and measurements](application/comparison/MVP-LIGHTING.md) · [Capability order](application/discovery/ORDER.md)

In **Night Shift**, a hot piece of type swings past a dark departures board. The tip lights the next train number through the cutouts of a turning brass shutter. Its equally bright twin passes without lighting anything. Slide smoked glass across the gap. The red ink holds its colour while the pale lettering turns amber. Close both views, strike the type and reopen one. The event log retains the hit and the meter explains the current shadow.

The aim is reusable direct lighting for the entire Candybar and its moving fragments. A print author supplies ink, a source author supplies incident light and a view author chooses how to spend drawing time. A meter can use the same geometry and illumination with no drawing. The scene works in the established planar frames. Depth for drawing comes from the projection. Each optical path has a declared plane and a real distance in metres.

## Starting point

- [Delivered public operations](../../packages/motion-v2/README.md#sample-a-source-on-a-moving-support) already place a moving source, test its cone, sample a scalar distance law at a tick and keep contributions attributable. [The installed study](../../packages/motion-v2/README.md#run-the-installed-interaction-study) already keeps accepted timing, refusal and retry independent of a removable view. Keep these proofs. The existing sum of world vectors cannot replace separate incident directions at a coated mark.
- [Glasswing](SIGN.md) is pending. Its G06b (.nug) provides the first exit from **inside** material. L05a (.4q2), L05b (.fi1) and L10 (.m7v) provide coated reflection, supplied path absorption and a view's exposure history. [Lantern Relay](LANTERN-RELAY.md) is pending. Use its G03a and rail frame for the moving inspection lamp in the installed application. The single-source operations also take a directly supplied pose.
- Tranche 5, [Signal Foundry](MVP-SURFACES.md), is pending. Use its V01/V02 projections and material coordinates, V03/V04 colour and clipping, fitted ink and displayed actions, V12 measurements and V3 output recovery. Verify each dependency against delivered exports before its consumer starts. The package boundary in the [approved direction](README.md#two-independent-codebases-in-this-repository) applies to the studies and probes too.
- The [register](application/discovery/REGISTER.md#a-light-in-the-room) supplies L01b, L11, L02, L03, L04 and L12. In the [ordered list](application/discovery/ORDER.md) L03a and L03b separate path geometry from partial coverage. L13 and L14 distinguish the linear response across multiple sources from mapping it to displays. A straight light path to printed material supplies the MVP case. The exploratory reflected scene, refraction, scattering and environment rows L06–L09 ask for different transport. V10 leaves placement of screen bloom to the host. The study switches that pass for comparison. A new thermal process or renderer-specific world rule would supply no missing observation.

## Delivery order

Each row proposes one reviewable ticket with one observable behavior. Numbers identify proposals here. Dependencies refer to earlier rows or the named prerequisites above. The last column gives a second use, an unchanged control and a link suffix for its public evidence in the [catalogue](https://promptctl.github.io/cc-candybar/main/studies.html), relative to the proposed `studies/night-shift/` route.

| Order | Capability and author | Needs | Changed input and predicted result | Second use, control and public route |
| --- | --- | --- | --- | --- |
| 1 | L01b · lamp designer | Delivered L01a, F10a | Move the meter from 1 to 2 m. Point, finite strip and parallel beam give three different pairs of readings below. | A distant reference beam needs only direction and normal irradiance. Translating both ends together preserves every reading. `?sources` |
| 2 | L11 · instrument maker | 1, accepted contacts | One accepted hit starts one measured pulse on a moving mount. A refused hit starts none. | A moving inspection lamp varies with a stationary field without an impact. Both work without a camera. `?pulse` |
| 3 | L02 · type designer | 1, L05a, V03 | Give two hot tips equal visible emission. Enable a lamp on one. Only its neighbour reflects light. | Extinguish the moving lamp on a strike while a stationary display still glows. Screen bloom cannot restore the reading. `?tips` |
| 4 | L03a · stencil maker | 1, G06b | Translate a punched shutter across a finite light path. Clear, block and clear one letter while its neighbour stays lit. | A beam sensor uses the same path without ink. Grazing the rim or moving behind the receiver leaves it open. `?shutter` |
| 5 | L03b · stage operator | 1, 4 | Mask one end of the finite lamp. At 1 m the lit value halves. Widening an already inclusive cone leaves it halved. | A two-aperture alignment gauge resolves each end. A point source at the midpoint passes through unmasked. `?apertures` |
| 6 | L04 · glass artist | 4, L05b, V01 | Hide an opaque caster from the eye alone. Replace it with a filter, double its interior path and observe per-band transmission. | A side-lit gauge uses two disjoint intervals in one pane. Equal total lengths agree across different visible masks. `?glass` |
| 7 | L13 · printmaker | 3, 5, 6, L05a | Add a second beam at a different angle. Keep both directional responses through the linear sum, including on a newly exposed piece. | An independent black coupon needs just the normal and coating. Reordering the lights preserves the sum and both causes. `?ink` |
| 8 | L14 · display author | 7, L10, V01–V04, T1/T2 | Project the same lit print twice. Lower only A by a stop and observe its tone curve before encoding. | A material proof sheet holds its old ink through a live refit. B and the headless meter stay fixed. `?proof` |
| 9 | L12 · renderer author | 5, 8, V12, V3 | Raise the spark count tenfold at fixed shadow budget. Preserve a nominated moving shadow and all requested meter samples. | A second view can choose exhaustive shading. Closing either view frees its own work. `?budget` |
| 10 | Installed **Night Shift** · independent author | 1–9, rail placements, displayed actions | Change the moving lamp, shutter, filter and press timing in a live public application. Trace the altered print and shadow to the accepted inputs. | A different board and source provider run the same application. The same inputs give the same meter and motion with all views closed. `?live` |

## Light sources

**1. Keep the paths.** Work first in one band. A point sits at (0,0) and emits 8 W/sr. A finite strip has two equal apertures at (0,±.75) m of 4 W/sr each. The reference beam delivers 8 W/m² along +x. The meter sits at (d,0) m facing −x. For each aperture, distance r gives normal irradiance 4/r², then the meter projects by d/r once. This is a discrete finite source with exactly two paths. The sample count belongs to this fixture. Every path of one strip names the same source and its own aperture.

| d in metres | Point | Strip before projection | Strip on meter | Parallel |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 8 | 5.12 | 4.096 | 8 |
| 2 | 2 | 1.75342466 | 1.64178267 | 8 |

All readings are W/m². I checked the point and strip numbers with the built public `radialField`, `inverseSquare` and `sampleField`, composing the projection in the probe. Reject a singular point reading at its own origin. A finite source can still give two regular paths at its midpoint. A supplied parallel beam can omit a position. Trace upstream through the bounded optical scene for that direction. A world-free author needs no solver, view or installation.

**2. Time the source.** The mechanical owner proposes a solved contact measurement. A current input to the pulse calculation selects that result and tests the author's contact and impulse conditions. It stages onset at interval end K. The solve, pulse and meter publish together only on acceptance. Observers read the committed result afterward. A persistent contact does not start a fresh pulse on every tick. The scene uses 10 ms ticks. At K, K+10 and K+20 the authored intensity is 8, 4 and 0 W/sr. Reading at the same instant repeats the value. A stationary probe 1 m from the moving tip at K and 2 m at K+10 reads 8 then 1 W/m² on a normal face. Reusing the impact position predicts 4. Rotate a second mount across a fixed field with no impact. Vary its power independently of cone membership. Keep two equal accepted hits before a paint distinct to two readers. A measured pulse uses simulation time, with work requested only for actual samples, changes or deadlines. A purely decorative fade belongs to its presenter and can finish over a sleeping plate.

**3. Separate glow from illumination.** Give each visible tip the same scene-linear patch and hold the camera fixed. Place the active source 1 m from an otherwise dark coated spot at normal incidence. At 8 W/sr the Glasswing black coupon reflects .32 W/m². Switch the source off and keep the patch bright. Expect zero reflected light. Repeat with the emitter outside the crop and its light still on. The card stays lit. Moving the image-space glow alone changes no optical path. Appearance edits add zero force, heat, particle storage or physical wakes.

## Visibility

**4. Trace the open segment.** Resolve true material spans from source to meter in each caster’s own coordinates, then convert lengths to metres. A source can start in free space, inside a pane or in its hole. G06b supplies the first interior exit. This ticket also establishes entry and reentry across the bounded path. Test a square [0,4]² with hole [1,3]². From (−1,2) to (5,2) the x spans are [0,1] and [3,4]. At y = .5 the length is 4. Starting inside the hole at x = 2 leaves one span. A ray along the outside rim, a point touch or a face exactly at the receiving endpoint contributes no positive interior length. Compare reversed traversal, changed triangulation and rigidly transformed geometry. Preserve the actual rim and caster identities. A translated thin blade can intercept just one of two parallel paths. Hiding it from one eye or swapping the order of equal-depth drawing does not move either path.

**5. Resolve partial coverage.** In the strip trial at d = 1, rays cross x = .5 at y = ±.375. Put an opaque shutter over x in [.49,.51] and y in [.25,.5]. The top ray alone is blocked and the meter reads 2.048 W/m². Shift the shutter below the centre line to the reflected interval. The same total now comes from the other aperture. Cover both and it reads zero. An angular mask admits or excludes rays independently of this test. Vary source extent while holding total intensity and the mask fixed. Counting lit pixels or testing only the centre cannot identify which end was lost.

**6. Measure transmission.** For a path of 8 W/m² in each test band, use the proposed Glasswing coefficients (0, a, 2a), a = ln(2)/.01 m⁻¹. The meter after 1 cm reads (8,4,2), after 2 cm (8,2,.5). Convert the two strips of the square above at .01 m per unit. Skipping the second span falsely returns (8,4,2). Two distinct filters each 1 cm thick agree with the two spans. Keep interface losses zero in this fixture. Order an opaque blade before or after them. The downstream result remains zero. Make a camera-invisible blade cease casting separately and check the numerical meter. Visibility to a camera, casting on a path, and a receiver’s chosen sources are independent declarations.

## Light on a surface and on screen

**7. Respond before adding.** For each selected band and direction attenuate the beam, project once onto the material normal and apply the receiver’s declared response. Glasswing's index-1.5 coating over black reflects .32 W/m² at 0° and about .356747 at 60° under separate 8 W/m² beams. Together expect .676747, with both contributions inspectable. A single normal beam of 16 gives .64. Two distinct equal normal sources give .64 with two identities. Distinguish a present dark reading from absence of any selected source. Turn one beam behind the face. Verify the surviving response, including after remapping the ink to a separated piece. Retiring a light invalidates its live address even when a replacement uses the same label.

**8. Draw the lit ink.** The fixture maps reflected exitance of 1 W/m² in a band to 1 scene-linear unit in the matching channel. The fixture’s linear reflectance factors (.5,.25,1) under incident (4,4,0) give (2,1,0). A applies −1 stop, B zero. Map each positive component x through x/(1+x), then use the chosen output encoding. Expect (.5,⅓,0) and (⅔,.5,0) **before encoding**. Two unit contributions mapped separately would clip to 1. Record linear input, gain, transformed sample and actual encoded output at a covered interior pixel. Check linear premultiplied coverage at an edge and an open counter revealing the background. Under a uniform beam translate the material, pan one camera, change backing scale and sample the corresponding mark again. The material’s normals and old captured ink travel with the piece. Changing the crop can affect that view’s exposure. The world-space readings remain the same.

**9. Spend the view's budget.** Compare an exhaustive reference with an authored fast view using 100 then 1,000 equal point sparks. At the selected swatch all have equal unblocked contributions, each 1/N W/m². A shield blocks just the nominated spark. The meter and the reference give 1−1/N. For this view reserve that source and choose seven others by stable author order. Test at most eight exact spark shadow paths per shaded sample. Keep the residual as unshadowed fill in this particular comparison. Block all except the nominated spark. The exact value becomes 1/N. This approximation gives 1−7/N. Show that error and the worst pixel. This deliberately adverse view must disclose the approximation. It cannot substitute for a meter. Inspect the nominated shadow alone over two positions to detect dropping it. Charge selection and residual work separately, including any linear scan. The cap bounds shadow tests alone. Use the application's real quality setting for the performance run.

## Authoring checks

The first three functions and imported types are public today. The two `declare` signatures are proposals showing the smallest permissions used by this probe. A caller can supply the incident field directly. Live source identity, reach, valid directions and matching accepted stamps are resolved when binding the selected data.

```ts
import {
  inverseSquare, radialField, sampleField, type Bearing,
  type Field, type Point, type Quantity, type Tick
} from "@promptctl/candymotion"

type WorldPoint = Point<"world">
type Intensity = Quantity<"W/sr">
type Irradiance = Quantity<"W/m²">
type Lamp =
  | { kind: "point", at: WorldPoint, intensity: Intensity }
  | { kind: "parallel", direction: Bearing, normal: Irradiance }
  | { kind: "strip", ends: readonly [WorldPoint, WorldPoint], total: Intensity }
type Ray = Readonly<{
  path: { kind: "finite", from: WorldPoint, aperture: number }
      | { kind: "parallel", direction: Bearing }
  normal: Irradiance
}>
declare function incident(lamp: Lamp): Field<readonly Ray[]>
declare function tone(linear: Quantity<"scene linear">, stops: number): number

const a: WorldPoint = { frame: "world", x: 0, y: 0 }
const b = { ...a, x: 1 }
const watts: Intensity = { unit: "W/sr", value: 8 }
const now: Tick = { unit: "simulation tick", value: 5 }
const normal = sampleField(radialField(a, inverseSquare(watts)), b, now)
const beam = incident({ kind: "parallel", direction: [1, 0], normal })
sampleField(beam, b, now)
incident({ kind: "strip", ends: [{ ...a, y: -.75 }, { ...a, y: .75 }], total: watts })
tone({ unit: "scene linear", value: 2 }, -1)
// @ts-expect-error A parallel beam needs normal irradiance
incident({ kind: "parallel", direction: [1, 0], normal: watts })
// @ts-expect-error A strip needs both aperture locations
incident({ kind: "strip", ends: [a], total: watts })
// @ts-expect-error Project screen coordinates first
sampleField(beam, { frame: "pixel", x: 5, y: 8 }, now)
// @ts-expect-error The source uses simulation time
sampleField(beam, b, { unit: "host ms", value: 7 })
// @ts-expect-error Convert a material response into scene colour first
tone(normal, 0)
```

TypeScript 5.9.3 with strict NodeNext and `noUncheckedIndexedAccess` accepted the example against the built declarations. Removing the five negative directives produced four TS2322 errors and one TS2345 at the intended calls. At implementation, repeat against installed exports with a second author using a packed provider. Select only the declared inputs. Use a throwing unused getter and change the provider’s private storage. Copy an equal reading or reorder rows. Check unchanged membership, motion, exposure and wake requests.

## Night Shift

An independent author installs the packed public package and the pinned JavaScript Rapier fork. Use a clapper with a mounted tip and a live hinged shutter. An inspection lamp travels along Lantern Relay’s rail. Fitted old type separates through the delivered plate operation. A mark on one real moving piece carries the accepted light, and a second bright piece carries only paint. The author supplies composition, fixture choices and controls. CandyMotion supplies the geometry, motion, light evaluation, drawing and observation. Repeat with a curved rail, an offset aperture and a packed source provider. Record each board’s own predicted headless trace first.

1. **Strike and refuse.** Set up a contact due in interval two. Supply 25 ms for 10 ms steps at 1×. A required endpoint vetoes the second interval after the real solve, proposed pulse and resulting meter reading. Keep the first accepted pose and meter, zero new hits or pulses from the veto, one owed step and 5 ms remainder. No view sees the proposal. Move the shutter into the upper path in an accepted edit, remove the veto and pay the owed interval with zero added time. One committed hit starts one pulse with the new shadow. Compare with an uninterrupted run given the same intervening edit. Refuse an invalid pane edit separately before any optical work.
2. **Follow the type.** Turn and split the type, change the live timetable and follow the surviving illuminated ink. The original mark keeps its captured material coordinates. Its stale carrier accepts no fresh command. Close every view during a strike and open two after the light has moved. Reattach at the current accepted stamp. Keep a retained reading through provider compaction and disposal. Pause, resume and switch playback in a partial interval. Restore a checkpoint with an active pulse and a future deadline using a participant declaring exact continuation. For a solver lacking exact continuation, verify its explicit refusal and compare a fresh replay from the same inputs.
3. **Let it go dark.** Cross headless, one, two and irregular views with 1×, .045× and a mid-flight change. Compare per-lifetime poses, contact and pulse occurrences, calibrated samples, accepted revisions, pending work, native steps and subsequent sleep at equal simulation instants. Track draw stamps separately. At .045× a 10 ms step takes about 222 ms of host time. Project poses and their attached lights at the same presentation instant between accepted samples. Show actual intermediate motion. Keep topology changes and pulse onset at accepted boundaries and meter readings at their declared simulation instants. With all bodies asleep, request a decorative fade in A, lose its surface, recover it and change B’s exposure. After the fade and exposure recovery, require zero presentation requests. With no measured change due, require no physical wake, timed evaluation or solver step across 360,000 quiet ticks. A new physical strike on the same body advances the first affected interval.
4. **Measure what a viewer gets.** Apply [the shared visible performance gate](MVP.md#visible-performance) with lights enabled, including at least 60 fresh presentations/s during active motion, jitter and both input latency measurements. For matched runs at [108 and 216 fitted fragments](application/EVIDENCE.md#what-shatter-changes), vary spark count independently of fragment count. Hold affected work fixed while adding 0, 32 and 64 unrelated sleeping subjects. Separately move a caster, lamp and camera. Report actual ray and rim visits, rejected candidates, copied bytes, allocations, rebuilt shadow regions, draw submission, transfer, presented frame gaps, faults and release after last use. Compare with an exhaustive deliberate scan and a deliberately repeated frame. A camera-only change incurs zero new simulation work. This measures the lighting workload. Tranche 8 still has to pass on the full packaged application.

The [world model](MODEL.md#observation-and-effects), [field and operation roles](PARTICIPATION.md#5-field), [observer and presenter roles](PARTICIPATION.md#10-observer), [glowing material and timing controls](CONFORMANCE.md#quantities-and-causality) and [foundation checks](FOUNDATION-REVIEW.md) already predict the decision boundaries here. Use them unchanged. The proposed numerical fixtures, style choices and shadow allocation belong to their authors.

## Public delivery

Apply [public delivery](EVOLUTION.md#public-delivery) on each ticket. Publish every study, comparison and demo as it lands, with separate catalogue links for the routes above and any additional experiences. Headless trials expose their inputs and reproducible measurements. The live board exposes strike, retry, shutter, lamp, glass, exposure, budget, rate and view controls. Exercise each real link and its assets on desktop and phone in the preview and production guides. After merge use `scripts/check-motion-pages.mjs` with the merge SHA and every affected path, verify the served revision, and record the stable public URLs and observed results. The tranche closes only after the full set works together on public GitHub Pages.
