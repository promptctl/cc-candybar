# Rendering

## One path

The daemon delivers statusline requests to the renderer and publishes the frames it returns. The setup wizard sends a sample session through this same route. A feed turn records its frame's full list of faults when that list changes from the feed's last accepted frame.

## One instant per render

A terminal feed retains the layout of its last delivered frame. A tick can sample its rows while the session inputs, measured width, observed draw projections, settled rules and animation timeline still fit. A changed input or expired template runs the layout again. A dropped delivery leaves the previous fit available. Each row keeps its most recent paint until that row's own effect changes.

The managed pane receives a complete signed ANSI frame and hit map. The host retains the last encoded rows for each watched terminal lane. Each signed row and its color depth identify its encoding. A changed row with printable ASCII can update individual cells, including their styles and links. A row with Unicode text replays from column one so tmux applies its own character widths. A resize, newly shown pane or vertically clipped frame uses a full paint. Byte counts for the pane's terminal and the host's serialized response measure different stages.

The daemon samples each render's instant once and binds it to the template engine's single clock for the synchronous walk. Every time read in that render, from template functions to time variables, sees the same instant. A clock read outside a draw throws. Inside a draw, an ordinary MobX computed cannot read a clock because it has no way to expire its value. A view part that the compiler identified as time-dependent tracks its own expiry.

Variables that read time project it into their caller. A part records the clock reads made by the branch it evaluated. Raw `now` holds only for the same instant. A displayed age, civil time or stepped animation holds until its next visible change. Session animation also depends on its speed and playhead. Each part that reads a cached answer passes its time bounds to the enclosing draw, so the feed can schedule the next change even when no template ran.

Configured clocks publish the plain text of their Go layout. Their deadlines use the same conversion from fractional epoch seconds to a JavaScript date as the formatter. A zone label can change even if the UTC offset stays fixed.

The payload stores instants (epoch seconds), never values relative to now. Ages and ETAs are projections over those instants. If a shell or file source's cache key reads a projection, the load refuses it: a cache policy reruns its source when a stored value changes, and the instant is not a stored value. The compiler works out which templates read the instant, including indirect reads. A template that reaches the clock through a name it doesn't spell out (an index lookup, say) is refused when it draws.

## Parts

Every template a draw evaluates is a derived part of the view's store. MobX tracks its data inputs. The view expires any recorded clock reads when the draw leaves their time bounds or changes their timeline. A branch that did not read a clock has no deadline. Rebinding a view with the same session and publishing the same draw facts leaves their readers asleep.

A picker can read a timed selection while drawing. A globals rule that supplies a source key must use stored inputs. If a kept rule reaches a draw-only field indirectly, it reports a rule warning and uses its fallback.

## A draw writes no input

A session view's payload is composed from its session's world state, the hook, the hints, the session's picks and the histories' depths, and its inputs derive from it, so a cache policy over the payload reruns in the turn its fact moves (a request's arrival, a lane's landing, a click), never inside a draw. What moves with the instant (`today`, `feeds`, `drawing`) cannot live in the payload, since it would change every frame, so each draw projects it for itself. A selection's `.effective` comes from its slot, outside the payload, so a rule reading any `.effective` would read its own answer, and the loader refuses it. A refresh that throws stores nothing of its own, so its failure is kept per session and lane; without that, the lane would read as not answered forever.

## Templates

- A `when` hides its segment only when it renders the literal text "false". So a gate must render a boolean. An `or` over numbers that are all zero renders "0", and the segment then shows as an empty coloured cell.
- A missing field is an error, not empty text. A document with nothing to read is a missing field too, never an error of its own, so one gate (`hasKey`) hides what reads it until its source writes.
- Sprig's regex functions use ECMAScript regex syntax, not RE2.
- Parse once and evaluate many times, because parsing is the expensive step. The build has no parser of its own: it looks every template up from the one compile stage the load also judges with, so no text a config holds can make a build throw (config.md).

## Layout

- Padding is structural. Templates emit content only. Padding is applied where the cell is laid out, before sizing, so it fits inside a declared width.
- A fill cell can't be sized where it's authored, because the leftover width is a fact about the whole row. Instead, the cell declares its demand, and one place settles every demand. It measures the row through the same draw that will write it, rather than modelling the chrome. A row that already overflows hands out nothing. The demand is a typed field of the cell, so any code that rebuilds a cell carries it or fails to typecheck.
- Claude Code draws each line of the bar truncated, so an over-wide line loses its right end where the bar can't see it. Rows break only between strip items, so a cell wider than a line is divided into several. A cut isn't the answer: it removes content nobody chose to remove, and no part of a cell is safe to lose, because controls sit at both ends and between.
- Endcap shapes are rich-js's joiners. Chrome widths are measured through the joiner, never kept in a table.
- Colour depth has no "auto" setting. The daemon is detached, so detection would read the daemon's terminal, not the user's. A real auto would need a client hint.

## Failures draw; they don't throw

A failing globals rule falls back to its slot's default and warns. A failing placement draws ⚠. At load, an undeclared segment drops that placement and reports its source file. Two placements of the same missing segment produce two diagnostics. A container whose condition throws hides its children and names them in the warning. The bar's diagnostics viewer and the render event that states them carry the messages.

## Diagnostics

Every error, warning, notice and question reaches the screen one way: an indicator in the settings door's own cell, and a viewer that takes the body's place and shows one message whole. The indicator lives in the door's cell because the door is the one position every bar is guaranteed, so no layout can leave it out. While a lane draws the bar elsewhere, the statusline is the handoff line with the same indicator after it, because the statusline is where a person looks when the lane's bar is out of view; its click opens the one viewer, which the statusline then draws, and no message text is ever drawn twice.

The list is built once per draw, before the draw, and the indicator and the viewer read that one value, so they can't disagree within a frame. A render warning is known only after the walk, so a draw counts the warnings recorded from earlier frames. Each renderer (a request's answer, the feed's frames) keeps its own record, because they draw at different widths and roots and one shared record would flip with whichever drew last; the session's list is every renderer's records together, in one fixed order, so a viewer opened on one surface finds its message on the other. Every frame records its warnings, compared by value, because a fault can start or stop while nothing else about the frame moves (a refresh that begins failing, a rule that reads the clock). A moved record is shown by its renderer's next frame and never wakes a feed: the indicator's own cells can change what a frame warns, so a frame that woke on its own warnings could wake itself forever. A renderer's own record stands until its next frame replaces it, even across a reload or resize: emptied first, a warning still met would look gone for one frame, and an open viewer on it would close and reopen. Another renderer's record counts only while drawn from the same config, since that renderer may have stopped drawing. A record names its config by a generation, never references it, so it can't keep a retired config alive.

The indicator wears the list's worst level, and the list runs worst first, so its click opens a message of the level it wears. A repository question and the handoff line are informational, not warnings: amber for what is not going wrong teaches a reader to ignore amber.

The viewer's clicks write a message's identity, never a position: a list that shifts under an open viewer would show another message at the same position. The identity is the severity and what the message is about, because a message's text can move while it stays the same one (a line number shifts when an earlier warning is fixed). Its producer names what it is about, by type, so a text cannot pass for a kind; a message with nothing steadier than its text is about its text, so a changed text is another message and closes a viewer open on the old one. The viewer closes once its message leaves the list. Every surface draws it within the rows and columns Claude Code shows of a statusline, since the statusline draws it too and a feed's one frame reaches every lane; its header is measured as drawn, and it pages within a message whose key names every page. While the session's strips bound the bar, the bound is theirs alone: the client measures Claude's pane, whose rows move with a strip trading rows with it, so a bound read off the client's terminal would move every time the strip did.

The indicator and viewer depend on the `cc-candybar://` handler, and that is accepted: a broken handler breaks every click on the bar.

## Effects

- Each selected loop keeps its own start time within the session and scope (the bar or a placement). Adding or removing another loop preserves that start time. Restarting the daemon restarts all loops.
- rich-js reuses a frame's settled colour shares only when it gets the same effect object, so effect objects are kept per row across renders, under a name the row carries from where it is laid. A name taken from a position (a line number, a count of lines of a kind, an index among siblings) moves when a line lands before the row and hands it its upper neighbour's motion, so a row is named by the placement or menu that laid it. A composed row takes the first placement under its container that is not edit chrome, in the tree and not the drawing: chrome stands in every tree, and a row's leading `+` follows its siblings, so a row named from it would be renamed by a placement added above it.
- A selection paints its loops in the order it was written, each over the last, and no loop is placed by its name, so a new catalogue loop needs nothing here. A placement with its own selection confines the result to that placement. The loops read the whole row's geometry, which keeps the bar's animation aligned across cells that follow it.
- Animation speed changes the slope of an animation clock anchored at the last drawn frame. So a speed change never jumps phase, and a render that throws doesn't move the clock. Real-time readouts (the lane spinner, the menu-timeout flash) stay on the wall clock.

## Transitions

The host knows which picture reached its surface. A split feed can show a handoff on one lane and the full bar on another, so the renderer’s shared delivery receipt can’t identify the outgoing glyphs. Use xterm’s committed cells or the panel’s published palette. Placement keys and the two sides of a divider travel on fitted runs in memory. The native wire carries the plain rows.

- A placement that stops drawing is never evaluated again, because the payload that hides it is often one its template fails on. While it dissolves, it replays its own last rows with links removed.
- Two frames are compared only when they were drawn from the same source: the same loaded config object, preset, width and session-state revision. So a first render, a resize, any state write (a menu opening, say) and a reload fade nothing in.
- A draw returns its frame, layout record, animation, warnings and menu observations as values. The host confirms delivery to the worker that drew the frame. A statusline reply counts when its write completes. A pushed frame counts when any subscriber accepts it, including one already displaying identical bytes and events. For a reader with Inspect, the placement and observation must also match. A pending identical write confirms its newest matching draw only when it finishes. A dropped or unencodable reply leaves the previous baseline in place. A slow subscriber holds at most one writing frame and the newest pending frame. The layout record and segment cells belong to the same surface. Debug shows the last delivered request's cells when available and the feed's cells for a feed-only view.
- The record and the transitions in flight belong to a surface: a request's answer and a feed's frames draw at their own widths and roots, so each compares only against its own last frame, on the view. The animation clock belongs to the session, so both surfaces animate in one phase.

## Motion

A frame reports when it next changes, read off what it drew: its cells' holds, and the holds told to the draw by animations that draw no cell of their own, such as a colour that steps. Every animation in a frame is placed on the host clock, so those holds are wall seconds whatever drew them. A part that counts on the session's animation clock runs on the session timeline, and the closing flash, which counts down to a real close, runs on the host clock at rate 1. Each catalogue loop runs on a timeline offset by its own start before the row layers are composed. The outer row reports the hold stamped by its render, so the closing flash can sleep between changes and a colourless row can stay still.

The flash is one animation over the whole idle period, dark until it begins, so a frame says when the flash starts. A frame that only appeared would leave its start unannounced.

## WebKit panels

- A panel's page does display work only for pixels someone can see, or could see without warning. Native orders a panel out whenever its statusline is hidden, by the terminal leaving or by normal windows covering all of it, and orders it back in only after the page has drawn for that return. That is what lets an ordered-out page idle without ever showing a stale picture. The page's covered state means its pixels can appear without notice though nobody sees them now: native is about to order it in, or it is ordered in behind something that is no cover, such as a sibling session's panel. A view goes stale with time as well as with input, because its frame says when it next changes, so a page that has been away a while reads it again before it answers a return. A statusline that normal windows hide reaches the page as hidden, since that panel is ordered out until the statusline shows again.
