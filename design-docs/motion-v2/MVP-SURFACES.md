# Signal Foundry

[The MVP](MVP.md) · [Primary-source comparisons and measured baseline](application/comparison/MVP-SURFACES.md) · [Ordered capabilities](application/discovery/ORDER.md) · [Consumer cases](application/CASES.md)

Run a dispatch board while the printed labels swing past you. Spot the route under a moving stripe, hold its corner and change the destination. Narrow the window, switch to a different typeface and send the parcel by keyboard with every picture detached. On return the label should be on the right carrier, with the latest ink and one dispatch in the ledger. The close view can show a different face from the wide view.

## What to approve

**Tranche 5 proposes 13 outcomes and one independent installed study.** The headings below divide the work into four topics. Numbers give ticket order. Each capability's changed input, positive result and failure control are predictions for installed verification and review.

The [installed Interaction study](../../packages/motion-v2/README.md#run-the-installed-interaction-study) through [#1389](https://github.com/promptctl/cc-candybar/pull/1389) supplies live rigid links, fixed-step time, accepted observations, transactional edits, moving material correspondence and independent views. Its own author draws the demonstration. A general author still needs public fitting, drawing, command and display operations. Start after the earlier tranches in the [delivery order](MVP.md#delivery-order). Recheck that installed baseline before coding. No trial depends on an unverified lighting, crossing or choreography operation. The rigid controls can use our pinned Rapier JavaScript package. Text, projection and keyboard dispatch each work without loading it.

**Who owns the result.** The application supplies content, unanimated constraints, stable source choices, style and actions. The platform supplies font measurement and raster services, input including OS focus and capture changes, accessibility integration, preferences, screen opportunities, device completion and external effects. Public engine participants fit the content, retain its ink, paint every visible part of the experience and handle input. This includes menus, disabled feedback, selection and focus indications. The engine's [host adapter](PARTICIPATION.md#13-host-adapter) resolves the live command, including keyboard and accessible activation with no view. The OS decides whether an external operation succeeds. A host needs neither a second rendered control tree nor a duplicate command lookup.

Keep [layout and displayed input](MODEL.md#layout-and-displayed-input), [views and resources](MODEL.md#views-and-resources) and the [presenter](PARTICIPATION.md#12-presenter) rules. The missing deliverables are public ways to author those roles. A retained ink sample outlives a font or row. A displayed hit belongs to a completed output. A command belongs to a live admission. None of these lifetimes implies another.

## Drawing

1. **V01 · Project a turned card in two views.** A camera author supplies a projection, viewport and posed faces. With parallel cameras at x=0 and 1 m, focal length 100 px and positive depth, a mark at (2,0,4) m projects 50 and 25 px right of centre. At depth 8 m the disparity halves. Recover the same local point on the visible plane from each view. Turn a card about its centre across a second one, swapping the front face at a test pixel. Reverse submission order and keep both results. Clip a point behind the eye. An inspection ruler uses the ray and a declared plane without ink, controls or a world. An unresolved depth supplies no unique material point.

2. **V03 · Map measured colour without changing data.** A gauge maps the measurement 25 over [0,100] to linear grey .25. Narrow the ramp to [0,50] and expect .5. Encoding those samples for standard sRGB yields about .537 and .735 respectively. The numerical reading remains 25. A printer uses the same ramp on fractional progress without an instrument or geometry. Change only the view transform in one window. The other legend, the provider's evaluation count and physical work stay unchanged. Compare midtones as well as endpoints. Report an unavailable requested conversion.

3. **V04 · Composite clipped ink over two grounds.** A print author provides foreground coverage, clip, layer order and declared alpha convention. In linear light place half-opaque red over half-opaque blue. Expect RGB (.5,0,.25) over black and (.75,.25,.5) over white. Swap order and exchange red and blue contributions. A clipped-out origin shows the ground while the sloping stroke remains. Check half coverage of a half-opaque red edge over black gives .25 red, including at fractional scale. A transparent meter cover uses the same operation over a changing gauge, absent any text. Compare equivalent straight and premultiplied inputs. A draw cannot silently choose which areas respond to input.

4. **V02 · Anchor patterns in material, world and screen space.** Use V01 and a repeating stripe with period 1 m in material or world space and 8 px in screen space. At 8 px/m move the letter +.25 m. At the same ink point expect phase changes 0, +.25 and +.25 cycles. Pan the camera right .25 m. Only the screen version changes again, by −.25. Recenter a cut half while retaining the original mark. Its local coordinates can change while its material phase holds. A survey grid crosses two unrelated tiles with continuous world phase, without UVs or a text fit. Changing a stripe requests repaint alone.

## Content and commands

5. **T1 · Fit clusters and blanks to real terminal cells.** An engine layout author consumes semantic spans, cell constraints and a font service. Fit `" e\u0301AA界"` in six 8×16 px cells. The space occupies column 0 with no ink. The accented cluster spans UTF-16 offsets [1,3) at column 1. The As at columns 2 and 3 have distinct actions. The wide token occupies columns 4–5. Use a real font with a recorded fallback and a deterministic second provider whose accent and base have separate patches. Check advance, baseline, actual bounds and source lookup after reordering patches. Include an empty first raster row, a sloping clipped edge and coincident corners with different artwork values. A direct vector seal with no string supplies the [square ring](CONFORMANCE.md#lettering-and-material). Clip its ink to the two area-6 halves. Moving the right one +10 sends (13.5,2) back to (3.5,2), leaves the hole clear and exposes a wall with no inherited ink. Retire the producing font or artwork provider and repeat the retained reads.

6. **I3 · Operate one live action without a picture.** A queue author supplies a logical control, name, availability and an effect. Give the same control a moving picture, 100 separate patches, then no picture. Tab to it and activate with a key outside the drawing surface. Invoke it separately through the accessibility adapter. Each intentional activation reaches the current action once. Inspect one name, focus and completion status throughout. Disabled controls refuse while visually hidden but available commands still work. Retire the admission and reuse its key. A queued old activation refuses. A headless author dispatches a different permitted operation with no display, fitted geometry or pointer. Changing the motion preference preserves clear status and command availability. Report an OS refusal once without rolling back an accepted physical edit or replaying the effect.

7. **T2 · Refit surviving ink and retire lost placements.** Reduce T1 to five columns and allow a line break before the indivisible wide token. Its leading corner moves from (32,0) to (0,16) px. Retain the survivor's identity, move its destination and keep its old ink readable while it departs. Change fallback, text direction, size and wrapping separately. Check source spans after visual reorder. During a drag the engine fits against unchanged host constraints. A second author reorders a sheet of icons using direct artwork. Replace just a URL through I3, then change only colour. Neither operation requests a fit or a physical step. A destination edit can wake its actual dependent. Reshaping physical material needs an explicit edit. Fail a fit after the first row and deliver an older result last. Keep the whole previous valid fit, honor any immediate retirement and accept the repaired revision as one publication.

## Pointer input

8. **I1 · Resolve the displayed hit to its live admission.** The V01 view presents a control at local x=20 px with a desktop window origin of 100 logical px and backing scale 2. A desktop press at 120 refers to backing x=40. Hold delivery, move the control to 80, change scale and window position, and replace its action. Use the completed frame's mapping and the survivor's current eligibility to fire the new action once. Preserve any authored argument from the displayed frame separately from the current handler. A handler that is incompatible with the old argument ends the admission. A submitted but unseen frame cannot substitute. Reuse the key for a different admission or disable the original and refuse the old hit without redirection. A machine diagram behind a perforated mask exposes the lower control through the hole and a pass-through highlight. An explicit blocker prevents it. Captured departing ink carries no command. Check rotated depth order and clipping independently of colour.

9. **I2 · Hold two moving material points independently.** From I1 hits give two pointers their own material anchors in separate views. Turn one card through 90° while refitting a line in the other. Rebind only through a declared surviving correspondence. A cut through (2,.5) in the T1 ring needs a named side or an explicit cancellation. Losing OS capture without an up event or removing a view ends only its gesture. Withdraw its temporary grip by an explicit accepted disconnection. Veto that edit once. Keep the accepted grip until repair, with capture already over and no accidental click. For the other release, a body moving at (3,0) m/s and spinning at +2 rad/s gives the point currently .5 m above its centre velocity (2,0) m/s. Check the same velocity at release. An annotation editor drags two handles with no mechanical grip and cancels only one.

10. **X29 · Recycle rows without retargeting a held press.** A dispatch queue scrolls 200 entries through five visible rows. Hold the second inline action, recycle that displayed row, then remove the original and install the same key, wording and bounds with a different command. Release cannot reach either command. A new press reaches the new one. Scrolling back to a surviving item retains its own keyboard binding. A palette reorders swatches during a press without scrolling or text. Preserve a surviving target under its declared press policy and cancel one lost to replacement. Distinguish a live admission from a recycled display slot. Compare retained ink and input registrations through final disposal.

## Presentation

11. **V12 · Repaint only the changed ink at scale.** Draw the [large fitted workload](application/comparison/MVP-SURFACES.md#measured-consumer-evidence) through T1–T2 with 130 columns, 14 visible rows over 27 content rows, 112 placements, 473 styled runs and 562 controls. Inspect counts and bounds through the last scrolled action. Double the offscreen rows with the same viewport. Change a single visible tint, one wrapping token and all visible rows separately. Count real measurements, shaped runs, rebuilt or reused patches, sampled pixels, uploaded bytes, batches, submissions and releases. Tint alone performs zero refits. An unrelated offscreen extension cannot force every glyph to be remeasured for that tint. Measure initial full fitting separately. A second author draws 24 printed 90×30 px plates in six columns and varies 108, 216 and 2,704 independently placed patches, then overlaps two such sets. These are drawing loads with supplied geometry. Vary visible density separately from total size.

    Compare one and four coverage samples per pixel and cold versus retained layers against an uncached reference. Preserve a one-pixel separator, fractional edge and hit target. Give another camera a slow cadence. Coalesce its requests and keep the fast one independent. For a declared linear translation from 0 to 20 mm over two accepted poses 20 ms apart, draw at ages 5 and 15 ms. Expect 5 and 15 mm. At .045× a 1/60 s host gap advances this sampling by .75 mm, or 1.5 px at 2,000 px/m. Record the actual sampled instant and account for any buffering in X35. Pick the displayed location. Never interpolate across a retired admission into a reused row.

    A 200 ms presentation fade at rest gives intensities 1, .5, 0 at ages 0, 100, 200 ms. Skip the midpoint and reattach after expiry. No flash, recurring draw or physical step remains. A deliberate full refit must show up in the counters.

12. **X35 · Measure first usable input through last release.** Open V12's menu during a burst and issue a cold key, pointer and wheel input. Separately create a second readout on an active device and remove it during submission. Trace monotonic times for open, first usable input, engine acceptance, layout, preparation, submission, first displayed consequence, final presentation and resource release. Separate acknowledgement from external completion. Use the [MVP reference machine, workload timing and limits](MVP.md#visible-performance) for the board. Include a 60 Hz display run, 120 Hz opportunities, attached .045× playback and a rate switch. Require 60 fresh meaningful presentations/s during active motion and test the stated pacing and latency limits. Publish raw observations, tail gaps, missing and repeated presentations and whole-family memory. Insert one 50 ms stall, duplicate alternate frames and delay input alone as distinct failing controls. A browser without a calibrated presentation signal can report measured stages and flag the missing evidence. The native and standalone measurements still have to establish visible performance. The later full applications require their own runs.

13. **V3 · Recover an interrupted shared display.** Two views request one device concurrently. Fail acquisition, release partial resources and let both observe the cause. Retry, submit work and lose only the first surface. The other keeps drawing and handling input. Lose the device with work still in flight. Stop delivery from invalid output, keep resources through last use, then rebuild from the latest accepted result. A pre-loss hit stays invalid. A new one works. Repeat with another world sharing the device and reverse disposal order. A retired observer or a throwing draw cannot stop its peer, cancel physical time or replay an action.

    In a second host keep a native panel visible with its document hidden. Supply a real native display opportunity and verify a changing accepted mark and keyboard response. At host time 3000 ms a transition is already 25 ms old. Delay refusal of the preferred output by 500 ms. The fallback at 3517 ms reads age 542 ms. Restarting at refusal gives 42 ms. Cancel a second handoff before its callback and see no old output or timer. Use [the recorded timing counterexample](application/EVIDENCE.md#what-shatter-changes) to distinguish elapsed time from callback arrival.

V01 precedes V02 and I1, T1 precedes T2, and I1 precedes I2 and X29. The other independently usable operations get their larger combined trials after those basics. V06 trails and V09 foam require different history or surface data. X32's wider substitution remains separate from I3's keyboard and reduced-motion control. X27 and X28 add focus arbitration and timed gestures beyond independent holds. X30 also needs reserved-area geometry. These would not establish the first usable displayed frame or its continued command authority. Lighting and fracture remain separate studies.

## Proposed author checks

Only `Point` and `Quantity` here come from the [public package](../../packages/motion-v2/README.md). The declarations illustrate required distinctions. They propose no runtime implementation. A producer can fit a single span or provide artwork directly. A key user needs only an admitted command. A pointer user needs a completed view. Runtime checks still distinguish replacement and loss within the same typed scope.

```ts
import type { Point, Quantity } from "@promptctl/candymotion"

declare const issued: unique symbol
type Live = symbol & { readonly [issued]: "command" }
type Output<V> = { readonly [issued]: { readonly view: V } }
type Pixel<V> = Point<{ readonly view: V }>
type Source =
  | { kind: "text", text: string, cells: Quantity<"cells"> }
  | { kind: "art", outline: readonly Point<"material">[] }
declare function fit(input: Source, action?: Live): void
declare function activate(action: Live): void
declare function press<V>(seen: Output<V>, at: Pixel<NoInfer<V>>): void

declare const send: Live, pane: Output<"pane">, point: Pixel<"pane">
declare const closeUp: Pixel<"detail">, outline: readonly Point<"material">[]
fit({ kind: "text", text: "界", cells: { unit: "cells", value: 2 } }, send)
fit({ kind: "art", outline })
activate(send)
press(pane, point)
// @ts-expect-error a reused description has no live authority
activate(Symbol("send"))
// @ts-expect-error the close view has a different pixel frame
press(pane, closeUp)
// @ts-expect-error artwork alone cannot establish a completed output
press(outline, point)
// @ts-expect-error terminal advance and ink width use different units
fit({ kind: "text", text: "界", cells: { unit: "px", value: 16 } })
```

Check the installed entry under strict TypeScript with unchecked indexed access enabled. Require exactly these failures when the negative directives are removed. Try wider structural records and a second installed author. An incidental property on a glyph cannot select a command. Invalid raw inputs must fail before the action fires.

## 14 · Run Signal Foundry

An independent author installs only the packed public exports and pinned fork in a clean consumer. No private imports, previous motion package, host-painted substitutes or app-local hit lookup. Print route labels on pendulums, show the departure queue and let a dispatch release the selected carrier into a receiving tray. Put two identical As side by side on different dispatches. Include a separate accented token and a perforated backing. Show the picked mark, current action and resulting departure in both a close camera and the overview. Replace the font service and make a second version sorting vector emblems with different window constraints and an alternate command provider. Both authors use the same public operations.

1. Focus one label and hold a corner with a pointer. Narrow the window while it swings, vary the material stripe and change the command. Refit another row during the hold. Complete the displayed press on a surviving action. Repeat after recycling its original admission and verify no dispatch. Detach both pictures and issue a separate keyboard dispatch. Change availability and refuse the disabled command. Check the ledger after returning with decorative motion disabled.
2. Force a late refusal after a real proposed mechanical step. With 10 ms steps and 25 ms elapsed, accept the first interval, refuse the second and retain one owed tick plus 5 ms. Show the accepted prefix with no speculative release or duplicate host action. Change an admitted physical input before zero-time retry. Compare against an uninterrupted run with that input at the same boundary. Separately interrupt a fit and a device handoff. Recover the latest complete drawing without replaying effects. Preserve a retained print through disposal. Exercise supported continuation with fresh bindings and report the responsible participant for unsupported native history.
3. Script the same accepted inputs at 1×, .045× and a mid-flight change. At each rate use zero, one, two and irregular views. Detach through refusal and retry. Compare lifetimes, ink correspondence, dispatches, physical positions, velocities, receipts, debt and wakes at equal simulation ticks within each variant. Record presentation instants separately. Verify the first reattached image against current accepted state. Let the last highlight finish over sleeping carriers. Skip 360,000 quiet ticks with no recurring work, then strike the same surviving carrier and see its first affected interval. Reverse disposal order and check final release. Compare actual visible evidence and cost with X35.

## Public delivery and review

Publish the installed **Signal Foundry** as the tranche's one catalogue entry at `studies/surfaces/`. Operate the live board, keyboard commands, cameras and retries there. Include the headless inputs, compared histories and measured timing and native evidence with build and device details in the study. A recording can document a native observation. Use the changed input, second author and unchanged control above for each component's installed checks.

Follow [Public delivery](EVOLUTION.md#public-delivery) for the integrated study. Exercise the board and evidence from the preview and production guides at desktop and phone widths. Record the stable entry, deployed revision and observed results on the owning ticket and the epic.

The indexed candidate needs Brandon's explicit decision before implementation. Apply [the independent gates](EVOLUTION.md#lit-evidence) per ticket. Require the current-plan verdict, a working revision and two fresh whole-application consistency passes per behavior, independent candidate review of both comparisons, CI, exact reviewed merge and delivered-package verification.
