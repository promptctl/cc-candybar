# Harmony variations

Set `globals.variation` to colour an ordinary bar from its active theme. A placement can choose a different scheme in `settings.variation`. The shade dial still selects from each hue’s full ladder. In the default distribution each row starts one hue further along, and the next `harmonyRun` placements keep that hue while their shades change. A menu starts at the first hue and advances one hue per disclosure depth.

Each scheme is a set of points on the hue wheel:

| Variation | Points |
| --- | --- |
| `harmony-analogous` | Primary |
| `harmony-split` | Primary and its two split complements at +150° and +210° |
| `harmony-triad` | Three points spaced by 120° |
| `harmony-square` | Four points spaced by 90° |
| `harmony-golden` | Five successive golden-angle turns of about 137.5°, starting at primary |
| `harmony-arc` | Primary, midpoint to secondary, secondary, midpoint to accent, accent. Both midpoints follow the shorter OKLCH hue arc. |

The three knobs lay a fan over every point of whichever scheme is in use:

| Global | Range | Default | Controls |
| --- | --- | --- | --- |
| `harmonySpread` | 5°–90° in steps of 5° | 40° | Angle between neighbouring hues of a point’s fan |
| `harmonyCount` | 1–7 | 3 | Hues per point. 1 is the plain scheme. |
| `harmonyRun` | 2–8 | 3 | Placements per hue |

The hues go spoke by spoke, and each spoke visits every point, so a short row already walks the scheme. With the defaults, `harmony-triad` steps through primary −40°, +80°, +200°, then primary, +120°, +240°, then primary +40°, +160°, +280°. `harmony-analogous` is the scheme of one point, so it is the plain fan: primary −40°, primary, primary +40°.

Each hue starts on a rich-js palette role. Its darkenings, lightenings, muted fill and ink come from that role’s family. Before drawing a rung, Candybar checks its colour against the theme’s error, warning and success at the requested terminal depth. If the rung comes within 20° of a chromatic alert, Candybar searches nearby half-degree turns for a role whose **same rung** clears the margin. Authored alert colours keep their palette values.

A grey terminal slot has no hue. Candybar avoids an exact alert slot, including a grey one, whenever another slot on that rung is available. If the entire rung falls inside the reserved colours, it uses the slot with the greatest available separation. An achromatic palette root keeps its own ladder.

## Tuning the knobs

Place the bundled `harmony` segment anywhere in your root. Its 🌈 arrows step through the harmony variations, and clicking the scheme’s name returns to `harmony-analogous`. The next arrows step the three knobs, and the bar redraws in the scheme you picked. The effect arrows step through the catalogue, and clicking the effect name clears it. Lighting effects on a harmony placement use that placement’s harmony hue as their light. The wheel turns the colours already on the cell.

The spokes a scheme lays on one palette root are fitted together, so two points’ fans that come near each other still draw distinct hues. They first move together by up to 20° to retain their spacing. If the terminal still merges them, Candybar uses distinct safe slots in angular order within each spoke’s neighbourhood. An indexed terminal can show fewer hues than requested. For example, Catppuccin Mocha’s analogous fan at 5° spacing and count 7 has seven distinct base colours in truecolour, three at 256 colours and one white slot at 16 colours.

With four hues and 25° spacing a point’s offsets are −37.5°, −12.5°, +12.5° and +37.5°. At wide spreads a fan can wrap around the circle; spokes that land on exactly the same angle are the same hue. With one hue per point, spread has nothing to space and leaves the bar as it is. A restarted session restores its picks. An author can also set all three integers directly in `globals`. For an authored spread stepper, `by` must be a signed multiple of 5. The loader checks the delta even when a click would stop at an endpoint.

## Tokyo Night example

The [runnable config](../examples/harmony.json5) starts in `harmony-split` at the default knobs. Its first three places are the built-in controls. In truecolor, the first authored cell, `branch`, is place 3 and starts hue 1, the first spoke of the +150° point. The ordinary bar draws these backgrounds at the middle shade.

| Place | Cell | Background |
| --- | --- | --- |
| 3 | branch | `#f2935c` |
| 4 | review | `#db7f4a` |
| 5 | build | `#f2935c` |
| 6 | checks | `#caca58` |
| 7 | deploy | `#b4b544` |

Open **schemes** to try the other variations. The menu draws its items on the first hue’s ladder. The second row is the knob control.
