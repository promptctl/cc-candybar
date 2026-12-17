# Harmony variations

Set `globals.variation` to colour an ordinary bar from its active theme. A placement can choose a different scheme in `settings.variation`. The shade dial still selects from each hue’s full ladder. In the default distribution each row starts one hue further along, and the next three placements keep that hue while their shades change. A menu starts at the first hue and advances one hue per disclosure depth.

| Variation | Hues in order |
| --- | --- |
| `harmony-analogous` | Primary −40°, primary, primary +40° |
| `harmony-split` | Primary and its two split complements at +150° and +210° |
| `harmony-triad` | Three hues spaced by 120° |
| `harmony-square` | Four hues spaced by 90° |
| `harmony-golden` | Five successive golden-angle turns of about 137.5°, starting at primary |
| `harmony-arc` | Primary, midpoint to secondary, secondary, midpoint to accent, accent. Both midpoints follow the shorter OKLCH hue arc. |
| `fan` | A configurable sequence centred on primary, in ascending order |

Each hue starts on a rich-js palette role. Its darkenings, lightenings, muted fill and ink come from that role’s family. Before drawing a rung, Candybar checks its colour against the theme’s error, warning and success at the requested terminal depth. If the rung comes within 20° of a chromatic alert, Candybar searches nearby half-degree turns for a role whose **same rung** clears the margin. Authored alert colours keep their palette values.

A grey terminal slot has no hue. Candybar avoids an exact alert slot, including a grey one, whenever another slot on that rung is available. If the entire rung falls inside the reserved colours, it uses the slot with the greatest available separation. An achromatic palette root keeps its own ladder.

## Playing the fan

Place the bundled `harmony` segment anywhere in your root. Click 🌈 to select `fan`, then use the arrows on the segment. The effect arrows step through the catalogue, and clicking the effect name clears it. Lighting effects on fan placements use that placement’s fan hue as their light. The wheel turns the colours already on the cell.

| Global | Range | Default | Controls |
| --- | --- | --- | --- |
| `harmonySpread` | 5°–90° in steps of 5° | 40° | Angle between adjacent hues |
| `harmonyCount` | 2–7 | 3 | Number of hues |
| `harmonyRun` | 2–8 | 3 | Placements per hue |

A fan first moves its spokes together by up to 20° to retain their spacing. If the terminal still merges them, it uses distinct safe slots in angular order within the fan’s neighbourhood. An indexed terminal can show fewer hues than requested. For example, Catppuccin Mocha at 5° spacing and count 7 has seven distinct base colours in truecolour, three at 256 colours and one white slot at 16 colours.

With four hues and 25° spacing the offsets are −37.5°, −12.5°, +12.5° and +37.5°. At wide spreads the fan can wrap around the circle and revisit a hue. The defaults draw the same resting colours as `harmony-analogous`. A restarted session restores its picks. An author can also set all three integers directly in `globals`. For an authored spread stepper, `by` must be a signed multiple of 5. The loader checks the delta even when a click would stop at an endpoint.

## Tokyo Night example

The [runnable config](../examples/harmony.json5) starts in `harmony-split`. Its first three places are the built-in controls. In truecolor, the first authored cell, `branch`, is place 3 and starts hue 1. The ordinary bar draws these backgrounds at the middle shade.

| Place | Cell | Background |
| --- | --- | --- |
| 3 | branch | `#c7ae39` |
| 4 | review | `#b19a23` |
| 5 | build | `#c7ae39` |
| 6 | checks | `#7ddb95` |
| 7 | deploy | `#68c681` |

Open **schemes** to try the other variations. The menu draws its items on the first hue’s ladder. The second row is the optional fan control.
