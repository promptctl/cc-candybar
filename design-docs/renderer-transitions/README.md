# What does a Candybar switch prove?

Use **Demo v6** to judge timing and weight, the **cast** to inspect the Juiced cells, and the **Motion playground** to revisit a fitted drawing. To find out what a click actually does, exercise **Live bar** and the **console handoff** below. A correct-looking token count can still open the previous reading.

## Replay the visual reference

[Demo v6](renderer-transitions.html) and the [supplied Juiced recording](juiced-scramble-3381761021.cast) are the original files from `9dd38e9cf` on `codex/preserve-motion-demo`. Verify them from this directory without that branch.

```sh
shasum -a 256 -c <<'EOF'
5a046112127a26e3b5a7ab18dfd7f967dabae2d486252bfb106e24c32636cced  renderer-transitions.html
0412ea00b554f8e0f31de92c0cb1b662a3d18c7c50ee5be9a18f9b64a883f219  juiced-scramble-3381761021.cast
EOF
```

Open the HTML directly, turn off **Loop both directions** and set **1.00×**. Run WebKit → Juiced, use **Replay this pattern**, then try Juiced → WebKit. Watch the time between the last solid landing and the last spark going cold. A direction button or shuffle picks a new take. Replay preserves the current one at the same fit. Reloading loses it.

- The page bundles its fonts, xterm and canvas painter. I saw no HTTP requests. It fits one of four scripted layouts. The ANSI side samples a 30 Hz grid. The overlay paints at display cadence and waits for xterm to show a clear before taking those cells. With looping off, the animation stops after cooling. Looping keeps requesting frames through a 1.35 s hold.
- In one 95 × 13 take the rupture and scramble lasted 2.67 s across seven groups. Replay repeated the timing and the **1,317 tokens** finish. The return used six groups and took 2.60 s. The transcript, health reading and test counts are scenery.
- Run `asciinema play juiced-scramble-3381761021.cast` to replay the fixed ANSI sample. Its v2 header specifies 74 × 11. All 59 events are output. The last bar update at 2.6833 s includes **1,317 tokens**, **Tests 2✓ 2✕** and **/health 503**. The 4.45 s event resets attributes, wrapping and the cursor. The cast contains neither the canvas nor live controls. The playground's **ANSI .cast** exports a startup animation.

## Reopen a product moment

Use the same checkout and lockfile for the build and tests. The samples below describe Candybar 1.302.0 at `ce9c4ad7c`, headless Chrome 159, 1280 × 864 CSS pixels and device scale 1. The live console check below also covers the fix made after that capture. Serve the built files from the repository root to exclude the development server's reload client.

```sh
pnpm install --frozen-lockfile
out=$(mktemp -d)
pnpm site:build "$out"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$out"
```

1. Open [84 columns toward ANSI](http://127.0.0.1:8000/motion.html#event=ansi&columns=84&seed=813&at=1000&speed=normal). Start from **Bar builder**, seed 813, 1×, 1,000 ms, no kick, loop off. For each row below start from that URL with the indicated `columns` and destination `event=ansi` or `event=webkit`. Changing direction in the UI rewinds the playhead.
2. Under **Switch**, try **Letters** and **Shatter & Assemble** separately. **Copy moment link** and open it in a fresh tab. Expect the same version, fit, direction, choice, playhead, section timing and flight readings. If the page reports a different fit, check the version, fonts and input before comparing. The fit fingerprints both drawings and their geometry. It excludes action targets.
3. Play to rest. Try **Off** for that direction and reopen its link. Expect the destination immediately with the same final text and a disabled 0 ms transport.

All 12 links reproduced their selected settings and readings. On this build, both animated choices had 14 cues and ended at 2,560 ms with zero particles. Off had no cues or particles. The table shows **particles / contacts** at 1,000 ms. Contacts sum the counts on particles still present. For a different build, compare each copied link with its own source moment. Timing and material changes can legitimately change these numbers.

| Columns | Fit and stage (CSS px) | Destination | Letters | Shatter & Assemble |
| ---: | --- | --- | ---: | ---: |
| 84 | `b540dcfd` · 829 × 49 | ANSI | 853 / 1,870 | 853 / 1,870 |
| 84 | `b540dcfd` · 829 × 49 | WebKit | 283 / 292 | 889 / 1,815 |
| 48 | `d1d9580b` · 482 × 97 | ANSI | 1,066 / 1,995 | 1,066 / 1,995 |
| 48 | `d1d9580b` · 482 × 97 | WebKit | 207 / 323 | 923 / 2,033 |

Toward ANSI, both [compositions](../../src/render/animations.ts) shatter the outgoing WebKit bar. Watch the incoming letters to distinguish scramble from assembly. Toward WebKit, Letters backspaces the ANSI side while Shatter breaks it up. Here the narrower fit wraps onto more rows and can have more material in flight.

## Exercise the controls

**Live bar** opens a separate session from the configuration. The preview direction selects a drawing, while the configuration selects the live renderer. At both widths, with each switch choice including Off, clicking **▸** beside the branch revealed `tidepool 4f2c9e1`. **◂** collapsed the detail and **🍫** opened the menu with **look**. That checks the working bar independently of the inert preview.

### When the reading changes under a link

Before the fix, the terminal could paint **64 tokens** while activating the first digit still opened **/32**. Both readings belonged to the same renderer session, so the session lifetime check passed. Now the [console](../../site/ui/console.ts) publishes the displayed grid and retires it on close. [The terminal](../../site/ui/terminal.tsx) subscribes to that same viewport. Even a listener holding an earlier [map](../../site/ui/grid.ts) can tell that it no longer owns the cells.

The [console test](../../test/browser/handoff.tsx) mounts the shipped terminal with xterm and WebKit at 66 columns. It locates the first digit independently of the button, hit-tests its center, dispatches a synthetic click on the element there and records the URL requested by the player. This checks activation at the painted coordinates. It does not simulate an entire pointer gesture.

- During cooling, the first two responses produced **32 → /32** in Juiced and **64 → /64** in WebKit. The direct Juiced switch with transitions disabled also gave **64 → /64**.
- On that same surface, the next response changed the count to **96**. The test checks for exactly one **/96** on publication without waiting another frame. A retained action from **64 tokens** must be refused even though the renderer session is still current.

To isolate the timing, temporarily hold the 64-token map passed to `ConsoleBar` while allowing the console to publish the 96-token map. Click the first digit in the new xterm row. In a separate headless check, Chrome sent a full mouse gesture to that deliberately stale button. The player reported “The bar changed. Choose the action again.” and opened no URL. Closing the console cleared the viewport.

Run both headless checks from the root. The [playground test](../../test/browser/playground.ts) also reopens a kicked flight and a wrapped return after switching motion off. The command defaults to Chrome on macOS. For another installation, set `CHROME_BIN` to the executable first. Setting it explicitly makes a missing browser fail the checks. Expect two suites and two tests passed.

```sh
CHROME_BIN="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}" \
pnpm test:process --runInBand --runTestsByPath \
  test/integration/process/motion-playground.test.ts \
  test/integration/process/impact.test.ts
```

## Where the work goes

- **Load and fit.** [The page](../../site/motion.html) loads the player, transport, examples, styles and fonts. [Fitting](../../site/ui/motion-fit.tsx) pauses the scenario at 27 s, renders Juiced with startup off and then WebKit, and commits each until pending reads settle. It measures a mounted bar and projects the ANSI rows into positioned cells. Both drawings remain available for seeking. Changing width requires a new fit.
- **Active frames.** The [playhead](../../site/ui/motion-player.ts) samples elapsed time on each animation frame. [Impact](../../src/render/impact.ts) samples the cues and the [simulation](../../src/render/particles.ts) advances particles on 8 ms steps. It skips empty spans and groups nearby moving particles by swarm to compute their interactions. Only complete steps carry forward. Rewinding reconstructs earlier state. The [original painter](https://github.com/promptctl/cc-candybar/blob/5fcf24c96/src/window-app/impact.ts) clips the drawings, updates moving sections and lettering, and paints sparks on canvas. The timeline and flight readings use the same sample.
- **At rest.** Seeking draws once and pauses. With looping off, playback ends when the [scheduled duration](../../src/render/choreography.ts) has elapsed and all the material is cold. At 84 columns toward ANSI with Shatter & Assemble, the last cue ended at 1,429 ms with 279 particles still present. Ten remained at 2,200 ms. There were none at 2,559 ms and the scheduled end was 2,560 ms.
- **Check the clock.** Trace animation frame requests from Play through Replay in the browser performance panel. In all eight animated runs I tracked request IDs from page load through callback or cancellation. No frame was pending at rest and the callback count stayed flat over the next 330 ms. Off requested none. The [guide](../../site/transport.ts) still has a 250 ms timer for the sampled session, even when playback is paused.
- **During a live switch.** The [website host](../../site/ui/panel.ts) and macOS both send the terminal frame to the [WebKit panel](../../src/window-app/engine.tsx). The panel keeps the departing drawing in place until it can animate the switch. Input belongs to the visible revision. The host releases the panel when Juiced takes over.
