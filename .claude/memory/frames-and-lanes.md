# Frames, lanes, tmux

## Pushed frames

A subscription turns a connection into a stream of frames. Data and frames travel separately: render requests bring data, and frames are drawn from what the owners stored. A request's answer goes only to its own client and is never pushed, so every pushed frame was drawn by the feed.

The host owns who watches and what each subscriber was sent; the renderer owns when frames are drawn. The host hands the renderer every session's viewers whole, so a lost or reordered delta can never leave a feed open that nobody watches, and it compares each frame per subscriber, sending only what changed for that subscriber's lane.

While someone watches a session, the host can hand its latest encoded frame to a joining subscriber. Replacing a viewer with the same lane and visibility needs no additional draw after that handover. The last viewer leaving releases the frame. Missing bytes or a declined handover ask for a draw through the viewer declaration, including when a sole viewer's departure and replacement share one mailbox slot.

A feed draws its next frame when the drawn frame next changes, no closer than 30 fps while its pane is on a screen and no further apart than 1 s, and at 1 fps while the pane is off screen. The 1 s tick is what refreshes a template reading the instant (an age, a clock), which stamps no change. A tmux server is observed while anything on it needs the observer, a window follower included: a follower hears its server only through the host, so a server observed only for its feeds would leave a window-only session's follower deaf.

Every input carries two readings the host made as its mailbox slot came: the wall instant, which a frame shows, and a monotonic tick, which everything scheduled is measured on. A schedule kept on the wall would run backwards when the clock steps back, so a span is measured on the wall from the instant a frame was drawn for and added to that frame's tick. A frame due for a change is drawn for the change's instant when the reading falls a couple of milliseconds short of it: the wall reads whole milliseconds and a change lands at an exact instant, so a frame drawn for the reading would show the step before its change and be drawn twice.

The renderer reads no clock and sets no timer. Each output declares the one tick it next wants a turn at, the earliest of its feeds, idle menus and held work, and the host keeps one timer for it. A timer that fires before its tick waits out the rest rather than taking a turn, because Node starts a timer from the loop's cached time, so one armed late in a slow turn fires early by as long as that turn ran. Each owner of a wake turn (held work, idle closes, each feed) fails alone and moves its own work on, so one session's failure never slows another's frames. Only a failed wake turn that still asks for a tick no later than its own holds the next a second off, because nothing moved on and it would be handed in again at once. A wake turn waits behind every input that arrives while it waits, because a click queued behind an idle close would land on menus the close had already shut.

Nothing that wakes a feed draws. A changed value, session state, config reload, or pane coming into view can bring an ordinary frame forward, to a moving period after the last frame while shown and a still period while unseen. An exception that escapes a feed turn sets a retry one still period later, which wakes leave in place. A failed presentation delivered to the pane still follows ordinary spacing so a corrective event can wake it. A feed's first frame comes in a later turn than the one that opened it.

A view reports that its data moved from one reaction over everything it draws from, and a draw writes none of that: what a request said is recorded by its context turn, never by a frame. A draw that wrote what its view reacts to would wake its own feed and keep a still bar drawing at the moving rate.

A frame only finds its session's view; it never builds a cache entry or opens a view, because either is I/O on the frame path. Only an event opens one: a request, a reload's successor, or a click that moved the session's config. So an open feed pins its session in the render cache, and its entry is never evicted nor its view closed idle while the feed is open. The pin also wakes the feed when the session's own state changes, so the wake lives exactly as long as the feed. A feed whose session has no view waits until the event that opens one wakes it. A view whose opening threw leaves that error in its place, so an open feed draws the failure rather than freezing on the last bar it pushed.

The fps a frame shows is the feed's ceiling, `≤30` while its pane is shown and `≤1` while not, never a measurement or the gap to the next frame. The number is drawn into the frame, so a value that moved with a render's cost or the bar's own beat would make otherwise unchanged frames differ, and they would all get pushed. A bar Claude Code polls says `polled` rather than a rate, because request arrivals can't tell Claude Code's timer from its event redraws or from a daemon stall, and a count over a trailing second never reads below one.

The rate cell hangs on the menu's anchor, beside the door, because the anchor is the one position every bar is guaranteed. Placed in a preset's root instead, it would be missing from every preset and authored root that didn't name it.

A throw while taking an output's frames or lanes is logged and shown on every bar, and never fails the turn that drew them: the turn's other effects already happened.

Unanswered click and daemon-act diagnostics share one bounded text record. Short messages keep their order. At the limit the bar keeps recent details and can shorten one oversized message around its middle. The full error still follows its usual log path. Each joined record has its own acknowledgement revision, so equal visible text in the same instant can still identify separate arrivals.

## Followers

The Node and native followers share their reconnect decisions through one fixture of cases, which both test suites assert. Only a daemon speaking a newer protocol ends a follower. A bad-request answer comes from an older daemon, which restarts on the new build, so the follower reconnects.

## The renderer and its lane

A renderer's lane declaration sets the desired pane policy. The host's latest accepted statusline request locates that session. A pane move or a temporary setup failure is reconciled from those requests even when the renderer's policy stays the same. Pane lanes are referenced by declaration and not by acts, because an act makes the renderer remember what it asked, and that memory drifts from the host's when the host releases a pane on its own.

A session has one renderer, a value of one setting, so at most one lane is ever admitted for it: two displays on at once is unrepresentable, not refused. The renderer is read where the config is, in the renderer process, and every output declares each viewed session's lane, a turn that threw included, so the host's gate ends a deselected lane while the render throws. A subscribe to a lane the session's renderer doesn't select is refused at once, and a subscriber whose lane is deselected is ended, told why. A session with no view yet has no renderer to read, since only an event opens a view, so its subscriber is admitted and the renderer its view opens with decides.

The refusal keeps the code the vendored attach launcher retries on, whatever its words say: the launcher matches that code to keep asking every few seconds instead of giving up, which is how choosing the juiced statusline later reaches a launcher already running.

Whether a session can choose the juiced statusline comes from the session's own environment, like every session fact: the launcher spawns Claude Code as its child and, from inside it before release, sets a variable to that process's own pid, so the session counts as attached only where that pid is the statusline client's parent. It is set from inside because no pid the launcher or its preload knows names the child, and the pid check matters because every process the session starts inherits the variable, a stock Claude Code run inside it included. Inferring it in the host from the launcher's subscribes fails: a subscribe outlives the launcher (a plain resume of the same session still reads attached), and one that lands before the session's request is missed. A subscriber count can't say it either, because a launcher refused while another renderer is chosen follows nothing. The pane and window are started by the host, so their availability is the session's tmux pane and, once a window was tried, the window helper's own reason.

While the tmux pane is followed, Claude Code's own statusline shows one small row instead of a second bar: a button that resets the renderer, drawing the bar back there, and the diagnostics indicator, so an error is seen even where the pane's bar isn't. Choosing the pane alone draws nothing. The window hands off nowhere: it lies over the statusline Claude Code still draws, so the polled bar stays whole beneath it.

While a lane draws the bar, the lane is where it moves, so Claude Code's statusline draws it without running effects: polled between the lane's frames, they would only jump. Such a frame leaves the session's one motion as it stands and never counts as newer than a lane frame, because the host confirms frames in any order: a statusline frame that handed back the motion it read, or that outranked a lane frame drawn before it but confirmed after, would rewind the lane's loops.

## Strips

The tmux bar pane is split off Claude's pane, and takes its frame's height only where the rows that moves leave the bar's bound where it was. tmux changes a pane's height at the border below the row it stands in (above it when that row is last), a row being a cell of the pane's nearest top-bottom cell. So whether a resize trades rows with Claude's pane is read off tmux's layout tree, never off where the panes sit: two layouts can place every pane alike and resize them differently, and killing a pane can leave one top-bottom cell inside another, where a strip right below Claude's pane does not trade rows with it. Where the two stand in neighbouring rows, the bar resizes the upper one, and every surface's bound is read off the rows the two hold together, never off Claude's pane alone, whose rows move with the strip's. Where Claude's pane stands outside the strip's top-bottom cell, the strip resizes itself and never reaches it. Anywhere else a resize drags Claude's pane along, moves a share of it, or takes the rows of a pane between, so the strip keeps the height the person gives it and the bound fits in it. The rows are read from tmux after every change, never carried from before one.

## A follower's pointer

A follower that draws a session reports what it delivers (for the pane, the gestures its tmux `mouse` setting lets through, and hover) and the region under the pointer, and the host keeps those per subscription. Only a lane whose frames say where a pointer acts (the pane's hit map, the window's runs) may own the pointer, because the hover it reports is the region it found there. A report is not an input of the session's frames: the renderer draws from it as it draws from the viewers, and a follower that stops drawing takes its facts with it. tmux's `mouse` is read per pane, since a session's value overrides the global one, from the same `list-panes` call that places the pane (a format spells it 1 or 0), so it costs the tick no process of its own, and the pane turns the mouse modes on when it starts drawing and restores them on exit.

## The attach launcher

A Bun-compiled Claude Code honours BUN_OPTIONS. It doesn't honour BUN_INSPECT_PRELOAD or NODE_OPTIONS. BUN_INSPECT names a single socket, so two sessions can't share it, and BUN_INSPECT_CONNECT_TO dials out without holding the process. This was measured on one Claude Code release, so recheck it if attaching stops working. The preload execs node with the launcher in the same pid and removes itself from BUN_OPTIONS, so no Bun child process runs it again. When it can't attach, it refuses rather than start a stock session.

## The resume command

`--resume` finds no conversation for a session that has no transcript yet, so such a session needs `--session-id` instead. The copied resume command always passes `--resume`, and nothing chooses `--session-id` for that case.
