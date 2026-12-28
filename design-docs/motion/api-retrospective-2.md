# If Candybar had been the first caller

**Second API retrospective · after Crosswind F07**

This is a historical proposal for a first caller. [CandyMotion v2](../motion-v2/README.md) establishes the foundation before migrating UI features.

Imagine I maintain a statusline. My context meter already renders, wraps beside a powerline separator, updates as tokens arrive and opens the right menu. I want the meter to shatter into hot fragments. The replacement should assemble while the glyphs scramble into the current reading. I still want my statusline back when the sparks go cold.

**I would start the library by giving an existing drawing physical behavior.** How much of that program do they have to surrender to us?

Crosswind made this easy to miss. We owned the station, so creating a button was cheap. We owned the characters in the label, so a string was enough. We owned the gauge, so putting it in a span was convenient. Each was a reasonable local decision. Together they mean that an application with better information has to throw it away to use our simplest path.

## Start at the most expensive mistake

The [shipped transition](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/animations.ts) toward ANSI boils down to this choice.

```ts
const letters = lettering(glyphPaints.scramble)
const scrambleIn = { ...shatter, enter: letters }
```

Replacing `enter` with `letters` drops assembly. The [renderer](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/impact.ts) can say “these are the pieces that have landed” or “these are the letters to draw.” It has no way to say both about the same patch of surface. A problem that looks like a missing preset runs all the way from the calling convention to the [painter](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/impact.ts).

That is why I’d put the entire difficult combination in the first experiment. There’s a brief, decisive moment when part of a glyph has somewhere to appear and the rest of it has nowhere to appear yet. Can the glyph change **during that moment**? If the only way to find out is to finish building the rest of the library, we’ve taken the wrong route.

## The change I’d like an author to make

Here is a **design sketch**. The names, including `three.output`, illustrate what our library could expose. It assumes an adapter for a bar that already supplies fitted drawings and announces replacements.

```ts
const stage = mount(candybar, three.output(panel))

const switchMotion = stage.onReplace(candybar.rendererSwitch, {
  depart: shatter({ origin: "center" }),
  arrive: {
    material: assemble(),
    lettering: scramble()
  }
})
```

The feature takes one installation. This sketch concentrates on the arrival. For the reverse direction the shipped Backspace effect changes the departing ink. I want to be able to remove the lettering line and get the same assembly with ordinary text. I want to remove assembly and see the same lettering on an intact destination. Changing how glyphs resolve should have no bearing on the mass, velocity, heat or lifetime of a single fragment.

The two named options illustrate an independence we can test. They aren’t a proposal for growing a giant record with a slot for every future effect. They answer two questions the renderer must answer even for a still label. *Where is the surface? What is on it?* At a particular instant the renderer can sample changing ink through the part of the surface that exists. A light can illuminate it. The host can withhold the action until the control is ready.

**The hard part belongs in the adapter and the library.** Candybar already records [which side owns a join](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/part.ts), [glyph boundaries and resolved colors](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/picture.ts) and [when the drawing will next change](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/render/strip.ts). Give the renderer those facts from the same fit. Asking each effect to measure text or rediscover the label by string comparison would make a second layout engine out of every effect.

## Walk one replacement through the design

Use a real meter that reads 75%. Make it 76% during the return. Then repeat with a change wide enough to wrap a neighbor.

| Moment | Who has information nobody else has? | What should happen |
| --- | --- | --- |
| Before the strike | The host knows the last drawing it actually showed. | Break that surface, including its joins and meter. A later measurement cannot reconstruct the old ink. |
| A rupture runs outward | The physical system knows where material remains and where it went. | Released fragments inherit motion and carry heat into shared space. The old control cannot keep dispatching from a rectangle it used to occupy. |
| The destination starts assembling | The incoming fit knows the landing sites. The simulation knows how much has landed. | Show the scrambling reading on arriving material while gaps stay open. Other sections can still be breaking. |
| 75% becomes 76% | The application knows the new reading. | Resolve toward 76%. Keep the pieces, their flight and the work already done. |
| The label changes width | The host knows the new fit. | Move affected destinations. Preserve motion. Re-evaluate which old surfaces still obstruct the new fit. |
| The reading is usable | The presenter knows what it successfully committed. | Enable the current action on the current target. Cooling can continue around a working bar. |

There’s an asymmetry worth building in early. **The source is historical. The destination is live.** The [window handoff](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/handoff.ts) already keeps the old drawing and can refit the incoming one during a switch. That says more about the API we need than a choice of easing function.

Freezing the old ink also gives us an honest answer for text on debris. A chip can retain the imprint that was there when it broke. It doesn’t own the operation or receive future token updates. Whether the tiny hot particles need legible ink at all is a question of visual scale. The returning segment must resolve to what’s true now.

## Where the Crosswind evidence changes the design

### A command can have several legitimate endings

[Cutting the tow](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-constraints.test.ts) ends its constraint. The shuttle and [water](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-liquid.test.ts) keep moving. [Removing the nozzle](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-particles.test.ts) stops future launches. Airborne grains continue. A renderer switch adds another distinction. The new reading can work while the aftermath is visible.

I’d avoid one `finished` promise for all three. A caller waiting to use the control cares about successful presentation. A recorder waiting to capture the last ember cares about rest. An application closing a panel cares about disposal. The library should let the author ask the relevant question without walking a list of particle systems.

### Some events may be missed. Others represent commitments.

Crosswind delivers a push to whoever is listening at that instant. A body added later must not inherit it. Candybar can receive a switch before the destination has usable measurements. Dropping it because there is no current listener would leave the operator on the wrong renderer. The [actual host](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/window-app/handoff.ts) has a hold and a readiness condition.

I’d keep the selected renderer and current reading in application state, including MobX when that is what the application uses. Treat the strike as an occurrence. If the panel reopens later, show the requested renderer. Don’t replay an old explosion to get there. This distinction belongs in the example before anyone builds a universal event queue.

### A control is a poor unit for allocating graphics resources

In [one measured switch](rendering-lessons.md#where-to-see-it), more than a thousand particles shared the scene while some labels were already changing and another was still intact. The author’s unit of work was one replacement. The simulation needed a population. The renderer needed to draw across the boundaries of several controls.

I’d make Three.js responsible for the first complete scene in the next study. Find out early what it costs to keep text sharp, update a few glyphs, share light, move a population and pick the correct visible target. Let those results influence the shape and lifetime of the data going into the scene. A neat public name hiding thousands of subscriptions or a texture rebuild on every update would still be a bad API.

## The experiment that would persuade me

Run the [combined study](rendering-lessons.md#why-the-combination-is-hard-to-express-today) at full density. Look at two frames taken at the same instant, with and without the glyph scramble. Can I see different ink on the same broken edge? Move the landing site while holding the reading steady. Can I still use the control where I see it?

That comparison tests the independence the sketch promises. It also leaves room for intended physical coupling. If changing the text changes geometry, mass or exposure to a light, we should be able to trace the resulting difference through that changed property.

**What I’d carry forward is the ability to change one part of a live drawing while the rest of its physical history continues.** If an author can do that in their own statusline without replacing their layout, rebuilding their controls or running a second clock, we will have learned something worth designing the library around.

[Rendering observations and the shipped reference](rendering-lessons.md) · [First retrospective](api-retrospective.md)
