<!--
  Interaction authoring reference — written for an AGENT config author.

  Snippet conventions:
    ```json5 check:pass   — a complete config expected to load and draw in the fixture.
    ```json5 check:fail   — a complete config expected to report a diagnostic.
    ```error              — the expected text of that diagnostic.
    ```json5 file:<path>  — a file written verbatim at <path>, relative to every
                            config snippet, before any snippet runs.
  Every ```json5 block in this file MUST carry one of the two annotations.
-->

# Interaction authoring: actions, menus, groups

From a source checkout, draw the configuration in a sample session through the
ordinary daemon.

```bash
./plugin/bin/preview.sh --config-only=/path/to/config.json5
```

Read the preview and any `⚠` diagnostics. In Claude Code, try the changed
preset and use the controls you added. A sample frame shows what drew in
that session. `cc-candybar schema` prints the JSON Schema for editor tooling.

A user config **merges onto the bundled default** by name (globals per-field;
variables/segments/actions/styles/helpers/`root.rows` per-name; a whole tree at
`root` replaces every row).
Declare only what differs. The bundled default already declares every
built-in segment and a styles stdlib (`none`, `vivid`, `muted`, `dim`,
`bright`, `inverted`). The daemon supplies the values its own chrome reads —
`session.id`, `project_dir`, `config_path`, `theme.effective`,
`style.effective`, `term.cols` and the rest — to every config. A config's own
declaration of one is ignored, with a warning naming it and its line.

## The decision rule

One rule, applied once per interactive element:

- **Pick a value from an option domain** (theme, style, endcaps) → `{{ menu "applyAction" "▸" "▾" }}`
  in a segment template. One call = a clickable trigger whose text you write +
  drop-below picker + all backing state, synthesized. When trying the options
  one after another is the point, `{{ carousel "applyAction" "openAction" "label" }}`
  is the same pick as `◀ label ▶`, whose arrows apply (see its section below).
- **Collapse/reveal arbitrary layout** (a details drawer, a links panel) →
  `{ kind: "group", … }` in `root`.
- **A single click effect** (copy, open, cycle, step) → `{{ action "name" … }}`
  bound to a declared action.
- `{{ picker }}` is the desugaring `{{ menu }}` compiles to. Understand it
  (examples/demo-actions.json5 spells it out), **never author it** — hand-wiring
  the page cursor and the when-gated reveal row is how configs silently freeze
  on page 0.

## Actions: the behavior table

Interaction is decoupled by **name**: the `actions:` block declares what a
click does; templates bind clickable regions to those names. The click gate on
the wire is derived from the same declarations, so a template cannot smuggle an
un-gated write.

Setting keys, literal picker values, and style and preset names must be
nonempty and free of slashes, carriage returns, and newlines. Segment names
and placement IDs must also be free of colons, the separator between fields
in a layout operation. Spaces are allowed in these values.

An action declares exactly one of `set` / `persist` / `copy` / `open` /
`settings` / `deal` / `reset` / `undo` / `redo` / `back` / `rewind` / `revert` / `save` / `preset` / `themeDefault` / `slash` / `launch` / `run` / `do`. A `set` or a `persist`
declares exactly one value source:

| declaration | click effect |
|---|---|
| `{ set: key, to: "value" }` | write the literal value to **SessionState** (per-session, until the session ends) |
| `{ set: key, from: "themes" \| "endcaps" \| "styles" \| "variations" \| [...] }` | write the option the template binds (picker/menu domain) — a registered domain name, or an inline array of literal values needing no registration |
| `{ set: key, min: 0, max: 60, by: 2 }` | step the current value by `by`, wrapping in `[min, max]` |
| `{ set: key, int: true }` | write any integer the render binds (a page cursor) |
| `{ set: key, toggleMember: true }` | toggle one member of a multi-select setting. For the effect setting, bind a loop name, for example `{{ action "toggleLoop" "Toggle shimmer" "shimmer" }}`. The click updates the current selection. |
| `{ set: key, cycle: ["a", "b", "c"] }` | step to the **successor** of the value the key holds when the click arrives, wrapping; order members default-state-first. The link names the step, never the member, so it is the same on every draw and clicks that land before the bar redraws add up |
| `{ persist: field, to \| from \| min/max/by \| cycle, … }` | the SAME four value sources as `set`, but writes the field into your **config file** (every session, survives daemon restart) instead of one session: `globals.<field>`, or `presets.<name>.globals.<field>` when the preset your session renders names that field, since a top-level value is shadowed there — see below. No `int` arm: a page cursor is never persisted. |
| `{ reset: field }` | return the setting to the bundled default: delete `globals.<field>` (and the field in a bundled preset's fragment and, for `shade`, `variation` or `style`, in every theme's default) from your config file and clear this session's pick of it |
| `{ undo: true }` | step this session's settings history one click back — restores whatever a PRIOR settings click changed (a session pick, a `persist`/`reset`/layout edit), any key, not just the one this action names (it names none) |
| `{ redo: true }` | re-apply the most recently undone entry |
| `{ back: true }` | restore the previous available menu view for this session. Closed edit transactions, removed menus, and changed settings stay as they are |
| `{ rewind: true }` | discard the current edit draft and leave edit mode. This is edit mode's `↩ cancel` |
| `{ revert: true }` | drop every setting this session picks, whatever put it there, so the bar draws what your config files give — see below. Writes no config file and moves no other session; one `undo` brings every dropped setting back. This is the settings menu's `↩ revert` |
| `{ revert: "look" }` | Restore the defaults for the bar and placement settings the bundled Deal changes. This is the `↺ reset look` button. |
| `{ save: true, layer }` | write every setting this session renders differently from your config to the layer `layer` names, in one edit, and drop those picks from the session. `layer` defaults to `"user"`; `"ask"` has each link bind the layer as its value — see below |
| `{ preset: "save" }` | keep the bar this session renders as a new preset `custom-N` in your config file, and switch the session to it — see below |
| `{ preset: "delete", name: "template" }` | delete the preset the evaluated template names from your config file; refused for a bundled preset or one the file does not declare |
| `{ themeDefault: "save" }` | write this session's shade, variation and style into your config file as the active theme's default (`themeDefaults.<theme>`), and drop the session's picks the file now draws; refused when a rule chose the theme — see below |
| `{ deal: { globals: […], placements: […] } }` | Choose new options for the named settings in the active preset. |
| `{ settings: [ … ] }` | Apply ordinary global and placement settings as one editable look and one undo step. |
| `{ do: ["first", "second", …] }` | fire several declared actions in ONE click — the first is the click's face (its display and current-state mark), the rest ride along; their session writes land together or not at all — see below |
| `{ copy: "template" }` | copy the evaluated template to the clipboard |
| `{ open: "template" }` | open the evaluated target in the editor |
| `{ slash: "/compact" }` | type the slash command into THIS session's Claude Code prompt and submit it, through its tmux pane. The line is `/` then a command name, one line, no control characters — anything else is a load error. A draft in the prompt is stashed and comes back after; mid-turn, Claude Code runs the command or queues it. Outside tmux the button is drawn with no click (`{{ unavailable "name" }}` says why). The click is refused in the bar, typing nothing, while a dialog or picker is open, while you hold a ctrl+s stash, or while the pane is in tmux copy mode. A click is honoured only as a line the config declares |
| `{ launch: "claude-code" }` | start a coding agent candybar can start under the bar: a new tmux window opens beside THIS session's pane, in its project directory and environment, running `cc-candybar launch <agent>`. The agent is one `cc-candybar launch` names — anything else is a load error. A launch that fails keeps its window open with the reason. Outside tmux, or from a client that does not name its install, the button is drawn with no click (`{{ unavailable "name" }}` says why). A click is honoured only as an agent the config declares |
| `{ run: ["<program>", "<arg>", …], env: { NAME: "template" }, refreshes: ["<source>"] }` | run the program with the arguments and environment the bar drew — no shell — after the click returns; each source in `refreshes` reads as loading until the program exits, then shows what it wrote. A failure, or a link the daemon did not draw, is the click's error in the bar — see below |

A `set` action writing SessionState needs a matching `state` **variable** to
read the value back into templates: `{ kind: "state", key: "<same key>",
default: "…" }`. (Two exceptions: never declare state for a `{{ menu }}` —
its state is synthesized, see below — and never for a key a bar setting owns
(`theme`, `style`, `preset`, `effect`, `padding`, a placement's setting): a
setting reads its value through its own domain, so a `state` variable over its
key is a load error. Read a setting's value from its `<field>.effective`
variable, or from `.settings.<name>` inside the placement.) A `persist` action reads its current
value back through whatever variable already projects that `globals` field —
every persistable field has one, declared by the bundled default: `palette` →
`theme.effective`, and every other field → `<field>.effective` (`style`,
`endcaps`, `variation`, `shade`, `colorCompatibility`, `autoWrap`, `padding`). A `persist`
action over a field with no such variable (a hand-authored globals field with
no projection of its own) still writes correctly; it just has no "current
selection" highlight.

No example below authors `bg:` or `fg:`. A segment with no `bg:` wears a tint
the theme derives from its position: row n wears step n of the
`globals.variation` — an ordered list of the theme's decorative roles,
`secondary` then `accent` by default — and each cell of the row one of that
role's own shades, from the window `globals.shade` is turned to, so neighbours
differ without anyone choosing colours and every colour is one the theme
names, and a segment with no `fg:` gets text chosen to read on whatever its
background is. An authored `bg:` is reserved for
meaning — a threshold's `error`, an alert's `warning` — and paints over the
tint. `bg: "none"` is the one word that is no colour: the cell draws its text
on the terminal's own ground with no fill behind it. With no `fg:` the text
keeps the terminal's own colour, which reads on that ground; an authored `fg:`
that calls `{{ bgOf }}` gets the theme's background, a stand-in for a ground
the bar cannot see.

The canonical control-strip config — cycle chip, bounded stepper, copy/open
toolbar:

```json5 check:pass
{
  variables: {
    workMode: { kind: "state", key: "work-mode", default: "focus" },
    detail: { kind: "state", key: "detail", default: "1" },
  },
  actions: {
    cycleMode: { set: "work-mode", cycle: ["focus", "review", "debug"] },
    detailDown: { set: "detail", min: 0, max: 3, by: -1 },
    detailUp: { set: "detail", min: 0, max: 3, by: 1 },
    copySession: { copy: "{{ .session.id }}" },
    openProject: { open: "vscode://file/{{ urlEncode .project_dir }}" },
  },
  segments: {
    controls: {
      template: '{{ action "cycleMode" "🎯 focus" "🔍 review" "🐛 debug" }} ◧ {{ action "detailDown" "◀" }} {{ .detail }} {{ action "detailUp" "▶" }} {{ action "copySession" "⎘ id" }} {{ action "openProject" "↗ proj" }}',
    },
  },
  root: { v: ["controls"] },
}
```

`{{ action "name" display [boundValue] }}` arity rules:

- Every kind needs at least one display (the clickable text).
- A **cycle** action takes either **one display per member** (positional — the
  current member's display renders, so the glyph names the current state and
  the click delivers its successor) or exactly one static display. Nothing else.
- Every other kind takes one display plus an optional bound value
  (`{{ action "applyTheme" . }}` inside a picker binds the option as the value).
- A bare `{{ action }}` on a `set … int` action must render a **numeric**
  display — the display *is* the integer written; a non-integer is rejected
  loudly at click time.

For a custom multi-select menu, `memberChecks "toggleLoop" held parent`
reads the choices from the named `toggleMember` action. Pass the setting's
current value as `held` and its parent's current value as `parent`. For a
global setting, pass the same value twice. The result has a checkbox label
for the empty selection (`.empty`), a label for inheritance where available
(`.follow`), and a `.members` list. Inside that list's `range`, use
`{{ action "toggleLoop" .label .name }}` to bind each checkbox to its member.

### Inline option domains — a picker with no registration

`from` names a domain (`"themes"`, `"endcaps"`, `"styles"`) OR **is** the domain:
an array of literal values needs no name and no registration. Use this for any
picker whose options are just a fixed authored list — `{{ menu }}` works
exactly the same over it:

```json5 check:pass
{
  variables: {
    sortOrder: { kind: 'state', key: 'sort-order', default: 'asc' },
  },
  actions: {
    applySort: { set: 'sort-order', from: ['asc', 'desc'] },
  },
  segments: {
    sortControl: {
      template: '↕ {{ .sortOrder }} {{ menu "applySort" "▸" "▾" }}',
    },
  },
  root: { v: ["sortControl"] },
}
```

### `persist` / `reset` — writing the config file, not a session pick

Every other `set` in this doc changes what the CURRENT session sees. `persist`
changes what EVERY session sees, from the next reload on — it writes the value
into your config file itself, in place. Exactly one value span changes; every
other byte of the file (comments, blank lines, key order, quote style, trailing
commas) is preserved. There is no second durable store: the precedence chain is
bundled default < config file < active preset < session pick, so a
session's own `set` pick still wins over the file's default for that one
session. (For shade, variation and style, the active theme's own default,
`themeDefaults`, sits just under the config file's value: see "A theme's own
default look" below.) A `persist` click is a hand edit as far as the file can tell:
`git diff` on your config shows it, and nothing in the file records which of
the two made it. No config file for any
software on the planet shows whether the application's settings menu updated
it or a human found it and hand-edited it, and this one is no different.

`reset` returns a setting to the bundled default. It removes the path
`persist` writes (`globals.<field>`) and the same field in the fragment of any
bundled preset (`presets.zen.globals.endcaps`, where a save or a `persist`
lands while that preset is active). A preset you declared yourself keeps its own pins,
since they are part of what you wrote. The reset also clears the session's
own pick of that setting, so the bar moves. A path your file never authored is
left alone, and a reset that changes nothing enters no undo history.

Every action that writes config names the layer it writes with `layer`:
`"user"` (your XDG `config.json5`), `"project"` (the approved project's
`.cc-candybar.json5`) or `"local"` (`.cc-candybar.local.json5` beside it, yours
alone in that project). The chain merges them user < project < local. The
loader assigns `"user"` when an action omits `layer`. When clicked, the
writer gets the file by role from the session's held config chain.
`--config` and `$CC_CANDYBAR_CONFIG` select
the user layer, with approved project and local layers still available.
`--config-only` selects the named file alone, writable as `"user"`.
A project layer in a session with no approved project is refused. When the
file does not exist yet, the first write creates it, and a local file it
creates is added to the repository's `info/exclude` so git never shows it. A
`persist` click whose change a layer above would hide (that file sets the same
value) is refused, naming the file, rather than writing a value the bar would
not show. A `save` drawn with that layer above refuses the same way; drawn
from a level view of the layer it writes, it writes whatever a layer above
sets (see "Drafts and `save`").
The payload's `layers.user`, `layers.project` and `layers.local` say which
layers this session can write. Use these flags to gate layer choices in
authored menus. If a click needs the session's config before its first render,
it fails with `session <id> has not rendered yet — no config to act on`.

The `active preset` layer is a whole alternative arrangement: a named `root`
and/or display-`globals` fragment, declared in a top-level `presets:` block and
picked per session. It sits to the right of the config file because the
chain is ordered by how late each layer is decided — everything left of the
preset is read once when the config loads and is shared by every session, while
the preset and the session pick are both resolved on every render. That is what
makes switching to the `zen` preset actually change the endcaps of a user who
once persisted endcaps they liked, and what keeps their next click on endcaps
winning over the preset.

The `session pick` layer is a file too, one per session:
`$XDG_STATE_HOME/cc-candybar/sessions/<session id>/config.json5`. Every
setting a session picks (a `set` of a setting's key) is written there, and
nowhere else:

```json5 check:pass
{
  globals: {
    palette: "nord",
    padding: 2,
  },
}
```

It is yours to write as well: a setting put there by hand, or by any program
that knows the session's id (`{{ .session.id }}`), reaches that session's bar
within a second and no other session's, and a click on the bar afterwards
changes only the setting it picked, leaving your comments and the rest of the
file as you wrote them. The file holds `globals` only, and only the settings a
session can pick; anything else in it is listed on that session's bar and
decides nothing. Remove the file and the session draws your config again. A
session started by `/clear` begins with a copy of the settings the session
before it had.

Reach for `persist` when the picked value should become the new normal, not
a one-off for this conversation — a theme you want every future session to
open in, not just this one. Pair it with `reset` so a persisted choice is
always undoable from the bar itself:

```json5 check:pass
{
  actions: {
    applyThemeForever: { persist: "palette", from: "themes" },
    forgetTheme: { reset: "palette" },
  },
  segments: {
    themeControls: {
      template: '{{ action "applyThemeForever" "nord" }} {{ action "forgetTheme" "↺" }}',
    },
  },
  root: { v: ["themeControls"] },
}
```

`applyThemeForever` needs no matching `state` variable: reading a value back
is required for `set` over a plain key (through `{ kind: "state" }`), never for
`persist`. The
click still carries the session id, for error-surfacing: the session the bar
draws for.

### Drafts and `save`

A setting the menu offers — theme, style, variation, shade, endcaps, wrap,
padding, preset — is a **draft** while the bar your session
renders differs from the bar your config files render on their own (while a
level view is held, the files up to that level). Nothing
records that: the daemon compares the two on every render and publishes how
many differ as the payload input `unsaved`. Pick a value and then pick your
saved one back, and there is nothing to save; a pick the bar ignores (a preset
or style your config no longer declares) is never a draft.

The session still holds that pick, though, and it keeps the setting pinned
against later edits to your files. The payload input `picked` counts every
setting the session picks, drafts or not, and `{ revert: true }` drops them
all, whatever put them there: a click, or another program writing the
session's own file. The settings menu's `↩ revert` is exactly this, shown
while `picked` is above zero.

`{ save: true }` writes every draft to one layer as ONE edit. Each
lands where the next reload reads it: a field the saved preset's own `globals`
names goes into `presets.<name>.globals`, since a top-level value would be
shadowed there, and every other field into `globals`. The daemon reloads the
file before it drops those picks from the session, so the bar reads the saved
values from the very next render and follows the file from then on.
A save writes the user's own file by default; `layer: "project"` or
`"local"` fixes another, and `layer: "ask"` has each link bind one as the
action's value. The
settings menu's `💾 save N` is exactly this, shown while `unsaved` is above
zero, as one link when your own file is the only layer the session can write:

```json5 check:pass
{
  variables: {
    unsaved: { kind: "input", path: "unsaved", type: "number", default: 0 },
  },
  actions: {
    applyTheme: { set: "theme", from: "themes" },
    keep: { save: true, layer: "ask" },
  },
  segments: {
    themeControl: {
      template: '🎨 {{ .theme.effective }} {{ menu "applyTheme" "▸" "▾" }}',
    },
    saveButton: {
      when: "{{ gt .unsaved 0 }}",
      template: '{{ action "keep" (printf "💾 save %d" .unsaved) "user" }}',
    },
  },
  root: { v: [{ h: ["themeControl", "saveButton"] }] },
}
```

Gate the button with `gt`, which renders `true` or `false`: a `when` hides
only on the literal text `false`, so a bare `{{ .unsaved }}` would leave an
empty cell at zero.

A save writes one layer, and judges your picks against the bar it was drawn
on: a pick that bar already draws is not written, every other pick is, and
the save promises that bar draws every pick once it lands. Drawn from a level
view of the layer it writes, that always holds, so the save never moves the
bar and leaves nothing unsaved, whatever a layer above sets. Drawn with a layer
above the one it writes, a pick that layer sets over it is refused, naming it,
since saving it would change nothing you see. A value only a layer above declares
(a preset the project adds) is no draft at a lower layer's view, and a save
there leaves it unsaved. In a session that can
write more than your own file, the settings menu's `💾 save N` opens a choice
of layer: choosing one draws the bar as that layer would with your picks on
top, `💾 save N` counts what that layer's save writes, and its `✓ save to
<layer>` writes there without changing the bar. Closing the menu draws every
layer again. To offer a save to a fixed layer in such a session, put it inside
a level group of that layer, so its count and its write judge the same bar.

The click carries nothing but your session id and the layer — which settings are drafts, and
their values, are read at the moment of the click, so the save writes what the
button counted. The file is the layer the link binds, resolved as any write's
is (below). Each
value is checked again against the gate that admitted it as a pick; a value
that gate no longer accepts, or a file that cannot be written, refuses the
whole save loudly, and every draft stays where it was. A save is one step in
the undo history: undoing it restores the file and the picks together.

`save` carries no key and no value, so anything else is a load error:

```json5 check:fail
{
  actions: { keep: { save: "theme" } },
  segments: { d: { template: "d" } },
  root: { v: ["d"] },
}
```

```error
save must be the literal true
```

A save that asks and is drawn without a layer to bind writes nowhere, so it
is a render error on the bar:

```json5 check:fail
{
  actions: { keep: { save: true, layer: "ask" } },
  segments: { saveButton: { template: '{{ action "keep" "💾 save" }}' } },
  root: { h: ["saveButton"] },
}
```

```error
a save that asks which layer it writes binds the layer as its value
```

### Save as preset

`{ preset: "save" }` keeps the bar your session renders as a new preset. It
takes the first free name `custom-1`, `custom-2`, … (rename it in the file) and
copies the preset you are in — its arrangement, comments included, and its
`globals` — then applies your session’s display settings, drafts included. The new preset also keeps the active theme,
even when it came from the global settings or the built-in default. If a
template chooses the theme, the preset keeps that template. The session
switches to the new preset and drops the picks it now holds. Your renderer
stays with the bar. Use regular Save to keep a new renderer choice across sessions.
`{ preset: "delete", name }` removes a preset your file declares — and
`globals.preset` too when it selects that preset — but never a bundled one.
Each click is one undo step. Neither click writes a file that would not load:
copying a preset that holds a `kind: "group"` (group names are config-wide),
or deleting one an action still targets, is refused with the loader's own
message and changes nothing. The settings menu puts save in its `📚 saves & presets`
tab as `+ preset` and delete under the preset control; this is the same pair
on a bar of your own:

```json5 check:pass
{
  actions: {
    keepBar: { preset: "save" },
    dropPreset: { preset: "delete", name: "{{ .preset.effective }}" },
  },
  segments: {
    presets: {
      template: '▦ {{ .preset.effective }} {{ action "keepBar" "✚" }}{{ if not .preset.bundled }} {{ action "dropPreset" "🚮" }}{{ end }}',
    },
  },
  root: { v: ["presets"] },
}
```

`.preset.bundled` is `false` exactly for a preset you authored.

### The bar's variation

`globals.variation` names which theme roles the closed bar's cells wear: each
row starts on its own step, in order, and a variation may turn along the row
too. `"accent"` (the default: secondary, then accent), `"duo"` (primary,
then secondary), `"mono"` (every row in primary), or `"alt"` (secondary and
accent, also turning along the row every three cells, each row starting on
its own). Cells side by side still differ by shade. It resolves like `endcaps` — the session's pick
over the config value over the default — and the `⚙` beside the settings
menu's theme picker carries a `◀ 🎼 variation ▶` control over it. `variations` is a registered domain and
`{{ .variation.effective }}` its projection, so a control of your own is the
same two lines as any other picker:

```json5 check:pass
{
  globals: { variation: "duo" },
  actions: {
    applyVariation: { persist: "variation", from: "variations" },
  },
  segments: {
    variationControl: {
      template: '{{ .variation.effective }} {{ menu "applyVariation" "▸" "▾" }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: ["variationControl"] },
  ] },
}
```

A name outside the table is a load error that lists the ones there are,
the trial tunings of the accent variation among them, which the settings menu
marks with 🧪 in the `🎼` control's list:

```json5 check:fail
{
  globals: { variation: "accent-primary" },
}
```

```error
globals.variation must be one of: accent, duo, mono, alt, door-primary, door-secondary, door-alternate, start-primary, start-secondary, start-alternate, end-primary, end-secondary, end-alternate, ends-primary, ends-secondary, ends-alternate, harmony-analogous, harmony-split, harmony-triad, harmony-square, harmony-golden, harmony-arc; got "accent-primary"
```

### The bar's shade

`globals.shade` names which of its role's shades each closed cell wears —
the shades Textual generates for every role of every theme, so every colour
the closed bar draws is one the theme names. It is a dial over a window of
three neighbouring shades: `"deepest"` (the role's three darkenings),
`"deeper"`, `"middle"` (the default: one darkening, the role itself, one
lightening), `"brighter"` and `"brightest"` (its three lightenings) — and,
below the deepest window, `"muted"`: a row's cells alternate the role's muted
form and the role itself, under the role's own text colour, as Textual's
labels wear it. Under a window, cells side by side step up and down it a
shade at a time. It resolves like `variation`, and the
`⚙` beside the settings menu's theme picker carries a `◀ 🔆 shade ▶` control over it. `shades` is a
registered domain and `{{ .shade.effective }}` its projection:

```json5 check:pass
{
  globals: { shade: "muted" },
  actions: {
    applyShade: { persist: "shade", from: "shades" },
  },
  segments: {
    shadeControl: {
      template: '{{ .shade.effective }} {{ menu "applyShade" "▸" "▾" }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: ["shadeControl"] },
  ] },
}
```

A name outside the dial is a load error that lists its positions: the
windows lowest first, then the trial jumps (`wide`, `widest`, `pair`,
`pair-wide`), which the settings menu marks with 🧪 in its list:

```json5 check:fail
{
  globals: { shade: "darkest" },
}
```

```error
globals.shade must be one of: muted, deepest, deeper, middle, brighter, brightest, wide, widest, pair, pair-wide; got "darkest"
```

### A theme's own default look: `themeDefaults`

Different themes look best with different shades, variations and styles. A
top-level `themeDefaults:` block gives each theme its own: keyed by theme
name, each entry names any of `shade`, `variation` and `style`. The entry for
the theme the bar wears fills in what nothing above it says. Above it are your
config's own `globals` (and the active preset's), so a theme's default never
overrides a value you set yourself. Above those is the session's pick, as for
every setting. Under it are the floors: `middle`, `accent`,
`none`. Your file's entries merge over the bundled ones by theme name, then
field by field.

```json5 check:pass
{
  globals: { palette: "nord" },
  themeDefaults: {
    nord: { shade: "deepest", variation: "duo" },
    dracula: { shade: "brighter", style: "muted" },
  },
}
```

The `⚙` beside the settings menu's theme picker sets one from the bar: while the look you
are wearing differs from the theme's default, it shows `⤓ default for
<theme>`. That is `{ themeDefault: "save" }`: it writes the session's current
shade, variation and style into `themeDefaults.<theme>` in your config file
in one write, then drops the session's picks the theme's default now draws.
It is one undo step. A field your `globals` (or the active preset's) sets is
not the theme's to hold, since it outranks the theme's default: the entry
keeps the theme's own value there, and a pick of that field stays a draft for
`💾 save`. A theme chosen by a rule (a template in `globals.palette`) has no
name until a render evaluates it, so it takes no default from this block, and
the click is refused. Resetting `shade`, `variation` or `style` (`↺`, `⟲ reset
all`) clears that field from every theme's default too.

Each key must be an installed theme, each value a member of the field's own
domain, and a style a name your `styles` declare:

```json5 check:fail
{
  themeDefaults: { nord: { shade: "darkest" } },
}
```

```error
themeDefaults.nord.shade must be one of: muted, deepest, deeper, middle, brighter, brightest, wide, widest, pair, pair-wide; got "darkest"
```

### The display globals: colorCompatibility, autoWrap, padding

`menuTimeout` (seconds, 15–600, default 120) is how long a session's open
menus — every disclosure body and dropped `{{ menu }}` — stay open with no
click in that session, counted from the later of that click and the first
frame that drew them. They flash for their last 7.5 s, every lit cell a solid
`warning` fill, then close as if their ✕ were clicked, with everything open
inside them. A toggle that opens no menu, such as edit mode's `☑ Live View`, is
left as it is. Claude Code redraws its statusline only on events unless
its `statusLine` sets `refreshInterval: 1`, so without it neither the flash
nor the close shows until the next event. It has a session half, the
`menu timeout` stepper under `⚙ config`.

`autoWrap` and `padding` each have a session half, because each describes how
much bar fits in the terminal a session runs in, and two sessions on one
machine can sit in two different terminals. Both spellings are available for
them: `persist:` writes the durable default every session sees, `set:` writes
only the clicking session's. `colorCompatibility` has no session half: it is
set in the config file, so `persist:` is its only click, and a `set` on its key
is a load error (it would write a session value no render reads).
`colorCompatibilities` is a registered domain exactly like `themes`/`endcaps`,
sourced from the same enum the loader validates `globals.colorCompatibility`
against, so there is no second list to drift out of sync. `autoWrap` is
boolean, so it takes a two-member `cycle`; `padding` is a bounded range, so it takes a stepper pair — neither needs a registered domain.
`padding` runs from 1 to 16 cells per side. Each pad cell is a blank braille
cell (U+2800), which is how Candybar finds the rows Claude printed the bar on,
so a bar always carries at least one.

`autoWrap` and `padding` resolve like every other pickable global: **the
session's own pick, over the persisted default, over the config file's value,
over the built-in floor.**
A session value outside the field's domain — a stale entry from when the range
or vocabulary was wider — is treated as no session value at all and falls
through to the default, rather than throwing or rendering something the label
disagrees with.

```json5 check:pass
{
  actions: {
    applyColorCompat: { persist: "colorCompatibility", from: "colorCompatibilities" },
    toggleWrap: { persist: "autoWrap", cycle: ["true", "false"] },
    paddingDown: { persist: "padding", min: 1, max: 16, by: -1 },
    paddingUp: { persist: "padding", min: 1, max: 16, by: 1 },
  },
  segments: {
    colorControl: {
      template: '{{ .colorCompatibility.effective }} {{ menu "applyColorCompat" "▸" "▾" }}',
    },
    wrapToggle: {
      template: '{{ action "toggleWrap" "wrap: on" "wrap: off" }}',
    },
    paddingControl: {
      template: '{{ action "paddingDown" "◀" }} padding {{ .padding.effective }} {{ action "paddingUp" "▶" }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: ["colorControl", "wrapToggle", "paddingControl"] },
  ] },
}
```

`{{ .colorCompatibility.effective }}` /
`{{ .padding.effective }}` are the bundled default's projections of the
resolved config value — the same seam `{{ .theme.effective }}` rides for
`palette` — so each trigger's label is always the value that actually
rendered, never a restated guess. A colour-depth or padding change takes effect
on the very next render, live, with no daemon restart: `persist` edits the
config file, and the daemon reloads it through the same watcher a hand edit
trips.

For `autoWrap` and `padding` you can offer the session-scoped version of the
same control by swapping `persist:` for `set:`. Nothing else changes — same
domains, same bounds, same `.effective` label — and the two can coexist, one
control for "just this terminal" beside one for "everywhere":

```json5 check:pass
{
  actions: {
    // This session only.
    wrapHere: { set: "autoWrap", cycle: ["true", "false"] },
    padHereDown: { set: "padding", min: 1, max: 16, by: -1 },
    padHereUp: { set: "padding", min: 1, max: 16, by: 1 },
    // Every session, durably.
    wrapEverywhere: { persist: "autoWrap", cycle: ["true", "false"] },
  },
  segments: {
    layoutControls: {
      template: '{{ action "padHereDown" "◀" }} padding {{ .padding.effective }} {{ action "padHereUp" "▶" }}  {{ action "wrapHere" "wrap: on" "wrap: off" }}  {{ action "wrapEverywhere" "pin wrap: on" "pin wrap: off" }}',
    },
  },
  root: { v: [{ h: ["directory", "layoutControls"] }] },
}
```

Both halves are wired into the template above, which is the point: `wrap: …`
changes only this terminal, `pin wrap: …` changes the default every session
gets. An action nobody renders is a declaration with no affordance — the loader
accepts it, and the bar shows nothing.

### Picking a whole arrangement: `presets`

A preset changes several of those things at once. Declare it in the top-level
`presets:` block as a named fragment carrying a `root`, a `globals` delta, or
both, and pick it with the ordinary `set` seam over the `presets` domain — the
domain is your own block's names, plus `"default"`, the identity fragment that
means "this config's own `root` and `globals`, unchanged". `"default"` is
always selectable, whether or not you declare it, so a menu can always get back
to where it started.

The bundled default ships six ready-made presets on top of its own two-row
`"default"` arrangement, merged by name under anything you declare, each for a
different way of working:

- `"compact"` — one row (directory, git, context), for narrow terminals and
  split panes.
- `"verbose"` — the default's own rows plus a third, surfacing four segments
  the default declares but leaves out (`gitPr`, `burnrate`, `speed`,
  `tokenSparkline`).
- `"zen"` — one quiet row (directory, context) with `plain` endcaps under the `dim`
  style, for heads-down work.
- `"git"` — the open PR beside the git state, and a status row cut to model,
  context and activity, for branch-and-review work.
- `"usage"` — every cost and limit segment, one concern per row, including
  today's spend across every session (`today`), which no other preset stages.
- `"dense"` — the default's segments plus session spend on one row, which
  auto-wrap folds only where the terminal runs out.

A preset's `globals` (endcaps, style, padding) are part of the arrangement: picking
`"zen"` changes the endcaps and style too. Every preset carries the settings-menu
door, so switching to any of them never strands a session without a way back.
Try them without writing a config at all — open the door and click `▦` — or pin
one as your default with `globals: { preset: "compact" }`.

```json5 check:pass
{
  actions: {
    applyPreset: { set: 'preset', from: 'presets' },
  },
  segments: {
    presetControl: {
      template: '▦ {{ .preset.effective }} {{ menu "applyPreset" "▸" "▾" }}',
    },
  },
  presets: {
    compact: { globals: { padding: 1 }, root: { v: ["presetControl"] } },
    roomy: { globals: { padding: 2 } },
  },
  root: { v: [
    { h: ["directory", "model"] },
    "presetControl",
  ] },
}
```

The renderer is a core setting shared across presets. Its default is `web`. A session without local WebKit support falls back to the native statusline. Choose it in the renderer picker or set `globals.renderer` at the top level. Saving a preset leaves your renderer choice in the session. Older presets with a `renderer` entry still load and keep that entry in the file. Candybar ignores it when switching presets.

A preset may supply a layout in `root`, display defaults in `globals`, and
looks for the settings door, rate indicator, and click-mode toggle in
`fixedPlacements`. The bar resolves all three fields for the active preset.
`variables` and `actions` are registered once — the timers, watchers and click gate they build are shared
by every session on that project — so a per-session pick cannot reach them, and
naming one in a preset is a load error. A preset's `globals` also may not carry
`preset`, which would make a second authority on which preset is active.

Each preset's `root` goes through the same layout validator the top-level
`root` does, so a stray segment name fails at load with the preset in the path
(`presets.compact.root`), not silently at click time.

### Pinning a preset as the default: `persist` / `reset`

A `set` pick over `presets` is a per-session preview, exactly like `set:
"palette"` — it changes what THIS session sees, from the next render, with no
daemon restart. Pin one as the config default the SAME way you would a
theme: `persist: "preset"` writes `globals.preset` into your config file;
`reset: "preset"` deletes it again. Nothing about `preset` makes this a
special case — it is just another `Globals` field name to `persist`/`reset`,
the same zero-engine-edits seam `segments.<name>.palette` rides above.

```json5 check:pass
{
  actions: {
    pinPreset: { persist: "preset", from: "presets" },
    unpinPreset: { reset: "preset" },
  },
  segments: {
    pinControl: {
      template: '📌 {{ menu "pinPreset" "▸" "▾" }} {{ action "unpinPreset" "↺" }}',
    },
  },
  presets: {
    compact: { globals: { padding: 2 } },
  },
  root: { v: ["pinControl"] },
}
```

The pin lands in the config file the session rendered, and `presets` is a
per-config domain — the second one, after `styles` — so the name a pin writes
is one that file's merged `presets` block already declares: the same domain
the `{{ menu }}` picked it from. From then on it is an ordinary
`globals.preset` line in your file. Delete or rename that preset by hand
later and the load-time typo check catches the line exactly as it would one
you typed yourself (`globals.preset "compact" does not match any declared
preset`), because the file does not remember which of you wrote it.

### Editing a preset's layout: `removeSegment` / `insertSegment`

A preset's `root` is data you write once. `removeSegment` and `insertSegment`
are the click-driven seam for changing it: `persist` a *structural* edit
against `presets.<name>.root` — the config-file path of the preset's own
`root` — instead of naming a value source. Both are fully literal — a
`removeSegment` names a placement's id (a bare `"model"` placement's id is
`model`), an `insertSegment` names the segment to place plus the `anchor`
placement's id and a `relation` of `"before"` or `"after"` — so each declared
action is exactly one legal request, gated the same one-value way a literal
`persist … to` already is. An inserted segment keeps its own name as its id
while that id is free, and is written as `{ seg, id: "<name>-2" }` (the next
free number) when it is not.

```json5 check:pass
{
  actions: {
    dropModel: { persist: "presets.compact.root", removeSegment: "model" },
    addGitPr: { persist: "presets.compact.root", insertSegment: "gitPr", anchor: "directory", relation: "after" },
  },
  segments: {
    editControl: {
      template: '{{ action "dropModel" "-model" }} {{ action "addGitPr" "+gitPr" }}',
    },
  },
  presets: {
    compact: { root: { h: ["directory", "model"] } },
  },
  root: "editControl",
}
```

Position is addressed by the segment's own NAME, never by a sibling index — an
index would point at the wrong node the moment an earlier edit shifted the
tree under it. Each click rewrites the authored tree in your config file:
one segment reference is spliced into or out of the `root` the file declares,
in the same `{ h: [...] }` / bare-name grammar you write, with the comments
around it intact. Two clicks land in order because the second edits the tree
the first left behind. `reset: "presets.compact.root"` deletes the preset's
`root` from the file; a preset with no root of its own stages your config's
top-level `root`, so that is what `compact` renders after the reset. For a
preset that never declared a root, the key addresses that top-level `root`
itself: the reset deletes it, and a click edits the one row of it holding
the clicked segment. A `set` twin doesn't
exist either: a structural edit is always a durable write, the same way
`persist`'s other arms already are. For stepping ONE click back instead of
deleting the whole tree, see `undo`/`redo` below — the same history steps a
layout edit back exactly as it steps any other durable write.

The target need not be a preset you wrote. `presets.<name>.root` works
against the bundled `compact` and `verbose` too: `presets` merge by name and
then by field, so the first click on a preset your file does not declare
writes only `presets.<name>.root` — the bundled root in the grammar you
write, with the edit applied — and the rest of the bundled `compact` keeps
reaching you from the bundled declaration. A `reset` of that root
removes the emptied `compact` with it, so the preset tracks the bundled one
again. A preset staging your config's own root is narrower still: the first
click materializes only `root.rows.<row>` — the one bundled row holding the
clicked segment — and edits that row.

A click whose target or anchor the tree no longer holds — the bar rendered
before a later edit removed that segment — is a loud click error (`… holds
no placement "model" — the bar you clicked is stale; it reloads on the next
render`), never a silent drop. The file and the history are untouched, and
the next render rebuilds the chrome against the current tree.

### Picking which segment to insert: `insertSegmentFrom`

`insertSegment` is fully literal — the segment name is fixed at config-author
time. `insertSegmentFrom` is its domain-sourced sibling: the same tree op,
but the segment name is whatever the template's bound option resolves to at
render, exactly the `to`-vs-`from` split every other value source already
draws. `anchor`/`relation` stay literal (the POSITION is still author-time
data); only WHICH segment lands there is picked live — so a `{{ menu }}` can
drive a structural edit the same way it drives an ordinary `persist … from`:

```json5 check:pass
{
  actions: {
    addAfterGit: { persist: "presets.compact.root", insertSegmentFrom: ["gitPr", "model"], anchor: "gitaculous", relation: "after" },
  },
  segments: {
    editControl: {
      template: '{{ menu "addAfterGit" "+" "✕" }}',
    },
  },
  presets: {
    compact: { root: { h: ["directory", "gitaculous"] } },
  },
  root: "editControl",
}
```

The domain works exactly like any other `from` — a registered name or an
inline array — so an option domain built specifically for this position (e.g.
"every segment not already in this preset's tree") registers or is authored
inline like any other; nothing about the target being a tree makes the domain
itself special. The gate mirrors `insertSegment`'s: the derived allow-list is
the encoded op token for every domain member, so a click naming a segment the
domain never listed decodes to nothing the gate admits.

### Undoing/redoing any settings change: `undo` / `redo`

`reset` deletes ONE named path outright — the coarse "forget this setting"
case. `undo`/`redo` step your session's settings history: every settings
change the session's clicks made, wherever it landed — a theme picked for this
session, a theme pin in the config file, a padding nudge, a segment-palette
pin, a `removeSegment`/`insertSegment` structural edit, an edit-mode `+`/`-`,
a `reset` — back and forth, one click at a time, regardless of which key or
which config declared the action that made it. Neither carries a key: there is
nothing to name, since the history itself decides which step moves. The
bundled settings menu carries `↶` (undo) and `↷` (redo) in its save cell,
each shown only while it has a step to take, beside `↩ revert`, which is
one step: undo brings back every setting it dropped.

```json5 check:pass
{
  actions: {
    pinDracula: { persist: 'palette', to: 'dracula' },
    back: { undo: true },
    fwd: { redo: true },
  },
  segments: {
    bar: {
      template: '{{ action "pinDracula" "🎨" }} {{ action "back" "◀" }} {{ action "fwd" "▶" }}',
    },
  },
  root: "bar",
}
```

A step is one click. A click that writes several things — a save and the
session picks it releases — is one step, undone together. What counts as
a settings change is a session pick of a setting the menu offers (theme,
style, variation, shade, endcaps, wrap, padding, preset) and
every write to a config file; opening a menu or paging a picker is not, so
undo never walks back through navigation. A click that changes nothing (a
pick of the value already in place) records no step.

The history is kept per session in
`$XDG_STATE_HOME/cc-candybar/sessions/<session id>/history.json`, fifty steps deep — the
oldest fall off. A config-file change holds the changes the click made, each
at its setting with what the click read there, so `undo` writes their inverse
over the file as it now stands; a first-ever write created the file, so
undoing it removes the file rather than leaving an empty one the loader
rejects.

`undo` applies a step only while every setting it touched still reads as the
step left it; `redo` makes the mirror check. A write elsewhere in the same
file — by you or by **another session** — does not stop it. If one of those
settings changed since, the click refuses, loudly, naming it
(`undo: <setting> in the <role> layer changed since that edit — refusing to
overwrite it; this session's undo history no longer steps it`), and writes
nothing. Every step this session holds for that file chains through the
state that is now gone, so they all leave this session's history at that
moment; its other steps stay undoable. Another session's changes are
never in your history: two sessions on one config file each undo only their
own clicks, and neither can overwrite the other's.

Clicking `undo` with nothing to undo — or `redo` with nothing to redo — is a
loud, transient message in the bar (`undo: nothing to undo`
/ `redo: nothing to redo`, on the same `candybar.clickError` channel any failed click
surfaces through), never a silent no-op. A fresh settings change after an
`undo` abandons whatever was undone (the classic redo-stack branch: `redo`
truncates rather than staying reachable past a new edit).

### Apply a look with one undo step

A `settings` action takes a nonempty list of absolute writes. Use a global setting's session key, or name a per-segment setting by its placement ID, segment name and setting. The write reaches every preset that places that ID and segment. A bare placement uses its segment name as its ID. A `preset` field is still accepted on such a write, but it no longer limits it to one preset. Values use the same string spellings as the controls.

```json5 check:pass
{
  globals: { nativeTransitions: true },
  actions: {
    concert: { animate: 'reel', settings: [
      { key: 'shade', value: 'muted' },
      { placement: 'clock', segment: 'clock', setting: 'leftEndcap', value: 'prism' },
      { placement: 'clock', segment: 'clock', setting: 'rightEndcap', value: 'flame' },
    ] },
  },
  segments: {
    clock: { template: '{{ action "concert" "Concert look" }}' },
  },
  root: { h: ['clock'] },
}
```

Every member must fit the configuration when clicked. The last value listed for a target wins, and related settings must be legal together. A missing placement or invalid value refuses the group and names the problem on the bar. Reapplying the same look leaves undo depth unchanged.

Outside Arrange, the click updates this session. Undo and Redo step the whole group. A wrench can then change either endcap independently. In Arrange the same click previews the group and participates in the draft's undo history. Save writes ordinary settings into the selected layer. Cancel drops the preview. Reset chooses defaults and can itself be undone.

### Animate a settings change

Add `animate: 'reel'` to an action to show each changed setting spinning through its own options and braking onto the value the click chose. The concert action above animates the bar’s shade and the clock’s two endcaps. The **?** in the bundled theme swatch row uses the same reel for a single theme pick. The reel supports settings whose controls list individual choices, including booleans and named options such as themes and endcaps. The host starts the spin when it receives the click, so a button that has been on screen for a while still plays its spin.

An action reads the editable value throughout the spin. For example, when a shade click has chosen `muted`, `.shade.effective` already reads `muted`. A label can display the passing shade with `.shade.shown`. For a placement, `.settings.leftEndcap` reads the editable end and `.shownSettings.leftEndcap` reads the end drawn in this frame. At rest the two reads agree.

To label a button with the passing shade and pin the landing, use `{{ action "pin" .shade.shown .shade.effective }}`. The last argument is the value the action writes. If you omit it on an option action, the label supplies the value, so `{{ action "pin" .shade.shown }}` deliberately picks the shade visible when the link was drawn. Literal options and values supplied through variables, helpers or pipelines follow the same binding rule.

In **🎨 look**, choose a **📺 renderer** and open **⚙ options** for its speed and **fade in/out** checkbox. Check **native statusline fade in/out** or set `globals.nativeTransitions` to `true` to see reels on the polled statusline. Fades start off there and on in the juiced statusline, tmux pane and WebKit window. To change those defaults, set `juicedTransitions`, `tmuxTransitions` or `webTransitions` in `globals`. Replace the old `globals.transitions` key with the settings you want for each renderer. The bar drops an old shared session pick.

Templates can read `.transitions.effective`, `.animationSpeed.effective` and `.engine.effective` for the renderer drawing this frame. If a tmux pane is still starting, these read the native statusline’s settings. Use `.tmuxTransitions.effective` to read the pane’s own choice at any time. A cache key can read that member, but the three frame-dependent values can change between draws.

An ordinary setting change follows the speed of the renderer drawing the bar, such as `globals.nativeSpeed` on the polled statusline. On a polled statusline the reel reserves a whole refresh for the starting option and a whole refresh for an intermediate choice, even at a faster speed. With transitions off, the first frame after the click shows the chosen values. In either case, the wrench can edit the landing immediately, Save writes the chosen values, and one Undo restores the previous settings.

### Choose an entrance and a switch

Open **🍫 → 🎨 look**. Open **startup** or **switch**, choose a treatment, then use **▶ Preview** or one of the two direction buttons. Preview closes the menu and plays once on your bar. Use **💾 save** to keep the choices. **↶** undoes a change and **↺** resets one setting.

For repeated playback, open **🍫 → About → Debug → Animation**, choose a speed (**¼×**, **½×** or **1×**) and pick an example. Beside **Segments**, toggle **+16** to add 16 samples and **x4** to quadruple the number of content segments authored in this preset. Hidden segments and those in closed groups count too. Both can be selected in either order. The multiplier applies after the addition, and generated samples join the normal segment flow. Choose **↻ Replay last** to compare the same motion. Toggle the controls off or leave **Debug** to remove the samples.

| Field in `globals` | Choices | When it plays |
| --- | --- | --- |
| `startupAnimation` | `auto` (default), `scramble`, `reverseScramble`, `forwardTypeIn`, `typeIn`, `off` | The first visible ANSI bar in Juiced or Tmux Pane. Auto uses `scramble` on both. `typeIn` types the last label first, the previous pane default. `forwardTypeIn` starts at the first label. |
| `switchAnimation` | `letters` (default), `shatter`, `off` | Between WebKit and Juiced. Letters scrambles into Juiced and backspaces on the way back. Shatter & Assemble moves pieces both ways. |

Reverse changes the order in which labels settle. Each label still types left to right. WebKit can preview the same lettering on its fitted rows. The next event takes your choice. The polled statusline shows the current bar directly. A switch needs both renderers' transitions enabled and a fitted bar at each end. With reduced motion, the guide starts with transitions disabled. Pick **Off** for either event to skip it independently. For session actions, use `candybar.startupAnimation` and `candybar.switchAnimation` as the pick keys. The file uses the field names above.

### Celebrate a recovery

Paste this into a fresh session with the WebKit window. Click **Deploy failing**. The next label flashes, recoils and lights its neighbors. Click again to return to failing. Only the next recovery gets the full effect.

```json5 check:pass
{
  globals: { startupAnimation: "forwardTypeIn", switchAnimation: "shatter" },
  variables: { rollout: { kind: "state", key: "rollout", default: "failing" } },
  actions: { advance: { set: "rollout", cycle: ["failing", "healthy"] } },
  segments: {
    deploy: {
      template: '{{ webSignal "deploy/production" .rollout "failing" "healthy" "flash" "recoil" "reflection" }}{{ action "advance" (printf "Deploy %s" .rollout) }}',
    },
  },
  root: { h: ["model", "deploy", "context"] },
}
```

`webSignal name value` tracks one reading in a placement. Append the previous value, the new value and one or more effects. `flash` lights the reading, `recoil` moves it and nearby labels, and `reflection` lights its neighbors. Keep just `"recoil"` to try movement alone. A new name establishes a baseline. Unchanged values stay quiet and other changes keep the ordinary sweep. Juiced and Tmux Pane briefly light changed readings. Turn off the drawing renderer’s transitions to keep just the label updates.

For a real feed, [try the deployment and health examples](live-sessions.md#show-what-changed). To carry a reading's effect into another project, start from [the tested minimal example](live-sessions.md#reuse-a-moving-reading).

### Deal an editable look

Click **🎰 deal** beside the theme in **🎨 look** or in the **✎ arrange** toolbar to mix the bar’s look and give each placement its own theme, named palette style, variation, shade, two outer endcaps and an outgoing seam. With transitions enabled, the deal spins through those settings’ options. Each pick is immediately editable. Undo restores the preceding look in one step. In Arrange, Save keeps your changes and Cancel restores the look you started editing.

Deal spreads themes across placements before repeating one. When themes repeat, it looks for unused combinations of theme, palette adjustment, variation, and shade.

Click **↺ reset look** beside Deal to restore the active preset’s default look, even after saving a Deal. Deal and Reset Look share the same style settings. Both leave the renderer and other settings in place. You can undo the reset in one step. Save to keep the restored look across sessions.

Each reel in a deal runs on elapsed **real seconds** from the click. It cycles through its choices, then leaves progressively longer gaps between clicks. Each setting has its own starting position and lands between three and eight seconds after receipt. A placement can keep changing shade after its theme has landed. A join can hold its final shape while its neighbours still change its colours.

The statusline and a feed sample the same deal. At one poll per second you see fewer of the early clicks. Changing renderer or adjusting its animation speed during a deal keeps every reel’s original stop time. With transitions off, the mixed look appears on the first draw.

An authored deal can be as small as a single setting. This one changes the bar’s shade and the right end of each placement in the active preset.

```json5 check:pass
{
  actions: { shuffle: { deal: { globals: ['shade'], placements: ['rightEndcap'] } } },
  segments: { clock: { template: '{{ action "shuffle" "Shuffle" }}' } },
  root: { h: ['clock'] },
}
```

Supply either list or both. A placement name selects each placement declaring that setting, including placements hidden by a condition. A placement’s look reel samples concrete choices from its wrench. Inheritance (`bar` for a look or endcap and `ends` for an outgoing seam) stays available as a manual choice. A seam takes its colours from the adjacent cells and keeps its shape when a neighbour changes colour. Effects and the harmony fan controls retain their dedicated settings. Each choice uses the host’s click receipt time and the setting’s identity, so rearranging a row preserves its draw for that instant. The draw carries the options the control withheld and the displayed name of any rule-selected global. At click time a live pick takes precedence over that name. Changing a named deal’s scope invalidates its earlier links. A missing setting, an empty available domain or a control without an option list refuses the whole deal.

In a deal scope, `placements: ["look:seam", "look:paletteStyle"]` selects the
two built-in looks across all placements. The bundled deal uses these names.
Bare names select each placement's ordinary setting, including a custom
`seam` or `paletteStyle` declared by its segment.

### Several effects in one click: `do`

`do` names actions you already declared and fires them all from one click, in
order. Reach for it when one intent needs two writes — "enter edit mode AND
start with no placement configured" is exactly how the settings menu's
`✎ arrange` is built. It has no gate of its own: each member keeps the gate it already
derives, so nothing a `do` fires could not be clicked alone.

```json5 check:pass
{
  variables: {
    panel: { kind: 'state', key: 'panel', default: 'closed' },
    focus: { kind: 'state', key: 'focus', default: 'off' },
  },
  actions: {
    toggleFocus: { set: 'focus', cycle: ['off', 'on'] },
    closePanel: { set: 'panel', to: 'closed' },
    focusAndClose: { do: ['toggleFocus', 'closePanel'] },
  },
  segments: {
    bar: {
      template: '{{ action "focusAndClose" "◎ focus" "◉ unfocus" }}',
    },
  },
  root: "bar",
}
```

- **The first member is the click's face.** The region shows the first
  action's display rule — above, `toggleFocus` is a two-member cycle, so the
  `do` takes one display per member exactly as `toggleFocus` would — and its
  current-state mark. A `{{ menu }}`/`{{ picker }}` can apply a `do` whose
  first member is an option action; each option then also fires the rest.
- **Only the first member may take its value from the template.** This
  includes `from`, `int`, `insertSegmentFrom`, and a save with `layer: "ask"`.
  The loader rejects these actions as followers because the template only binds
  the first member. A save with a fixed layer can follow another action.
- **Members fire in the order listed, each against the state the click
  found.** Every member computes its write from the state as the click
  arrives, not from the state an earlier member leaves: a cycle steps to the
  successor of the value its key holds then.
- **Settings share one commit.** Session picks and writes to the selected configuration layers from a click are checked together. A refused member or durable write leaves the settings history in place. An open Arrange draft remains available for correction or retry.
- **External effects have independent outcomes.** A copy, launch or slash command requested by the click can take effect even if a settings write is refused. Undo covers Candybar settings. A program that has already started keeps running.
- A `do` lists at least two members, none of them twice, and none of them may
  itself be a `do` — list its members directly instead.

### Other gestures, hover and the click mode: `on`

A region's click is its action's own effects. `on:` binds other gestures of
the pointer to other declared actions, so one region can answer a right click
or an alt+click without a second region beside it:

```json5 check:pass
{
  variables: {
    panel: { kind: 'state', key: 'panel', default: 'open' },
    focus: { kind: 'state', key: 'focus', default: 'off' },
  },
  actions: {
    open: {
      set: 'panel',
      to: 'open',
      on: { right: 'close', 'alt+left': 'close', hover: 'blur' },
    },
    close: { set: 'panel', to: 'closed' },
    blur: { set: 'focus', to: 'off' },
  },
  segments: {
    bar: { template: '{{ action "open" "▸ panel" }}' },
  },
  root: "bar",
}
```

- **A gesture is `[ctrl+][alt+][shift+]` then `left`, `middle` or `right`.**
  Modifiers may be written in any order and mean the same gesture; binding one
  gesture twice is an error. `left` alone is the plain click, which is the
  action's own effects, so `on:` cannot bind it.
- **A target is any declared action.** It runs against the state the bar drew,
  as the region's own click does. A target that takes its value from the
  template (`from`, `int`) is allowed only when the declaring action takes one
  too: both are given the region's displayed value.
- **The tmux bar pane delivers the gestures tmux forwards to it; the statusline
  delivers the plain click.** tmux's own default binding takes `alt+right` for
  its pane menu, so the pane never sees it, and a terminal may keep a modifier
  click (often `shift`) for its own selection. Over SSH too: the pane needs no
  handler on the remote machine, because each gesture's link is signed like
  the plain click's and a forged or altered one runs nothing. A press leaves
  keyboard focus where it was.
- **Hover is a value, not an action.** `.hover` is the name of the action under
  the pointer, or empty. Every region bound to that action is hovered
  together, and a region with no named action is never hovered. The pane
  reports it while tmux `mouse` is on and clears it when the pointer moves onto
  a cell with no region or the pane stops drawing. tmux sends no motion to a
  pane the pointer is not over, so hover is the last region the pane saw, not
  where the pointer is now. An `on: { hover: … }` binding is what a click runs
  in the statusline's hover mode, standing in for a pointer that surface cannot
  see; on a surface that delivers hover itself the binding does not run, and
  the pointer's place is `.hover`.
- **`.mouseDown` names the hovered action while it is held.** On a surface
  that reports presses, a template can use `{{ if eq .mouseDown "open" }}`
  to give the same action stronger feedback during a press. Releasing the
  button or moving off the control clears `.mouseDown`. It is also empty
  for unnamed links and when a click simulates hover.
- **`.surface` says what the drawing surface delivers**, as space-joined
  gestures (`left` for the statusline). One config draws on both surfaces, so a
  binding the surface cannot deliver is not an error; use `.surface` to
  show what only a pane can do:

```json5 check:pass
{
  variables: {
    panel: { kind: 'state', key: 'panel', default: 'open' },
  },
  actions: {
    open: { set: 'panel', to: 'open', on: { right: 'close' } },
    close: { set: 'panel', to: 'closed' },
  },
  segments: {
    bar: {
      template: '{{ if eq .hover "open" }}{{ action "open" "▾ panel" }}{{ else }}{{ action "open" "▸ panel" }}{{ end }}',
    },
    hint: {
      template: 'right-click: close',
      when: '{{ has "right" (splitList " " .surface) }}',
    },
  },
  root: { h: ["bar", "hint"] },
}
```

**The click mode.** The statusline cannot see the pointer move or deliver an
alt+click, so the bar carries a three-way toggle beside the settings door,
shown only where the surface lacks those gestures. Its glyph is the mode, and a
click steps it:

| Glyph | Mode    | A click on a region                                                                                                    |
| ----- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `☝`   | `click` | runs the region's action                                                                                               |
| `⌖`   | `hover` | runs the region's `hover` binding; a region with none becomes the hovered region until another click or a mode change |
| `⌥`   | `alt`   | runs the region's `alt+left` binding; a region with none is drawn with no link                                         |

A link no action names (a menu's own rows, a picker's option, an authored href) is not a region and is the same in every mode. In the bar pane with `mouse` on, a press on an authored href is the pane's, and the pane runs nothing for it; any link-opening gesture the terminal keeps for itself is the terminal's. The mode belongs to the session. It returns to `click` after the same idle
period that closes menus, and stepping it puts the hovered region away. A
surface that delivers the mode's own gesture ignores the mode: a pane with
`mouse` on draws every region by its own gestures.

The toggle, the settings door and the diagnostics indicator work in every mode
because each binds itself under `hover` and `alt+left` in its own data; nothing
in the draw exempts them. A control of yours that must stay reachable in every
mode does the same, by naming itself:

```json5 check:pass
{
  variables: {
    mute: { kind: 'state', key: 'mute', default: 'off' },
  },
  actions: {
    toggleMute: {
      set: 'mute',
      cycle: ['off', 'on'],
      on: { hover: 'toggleMute', 'alt+left': 'toggleMute' },
    },
  },
  segments: {
    bar: { template: '{{ action "toggleMute" "🔔" "🔕" }}' },
  },
  root: "bar",
}
```

A gesture that is not one, and the plain click, are refused with their reason:

```json5 check:fail
{
  actions: {
    open: { set: 'panel', to: 'open', on: { hold: 'close' } },
    close: { set: 'panel', to: 'closed' },
  },
}
```

```error
ends in a button
```

```json5 check:fail
{
  actions: {
    open: { set: 'panel', to: 'open', on: { left: 'close' } },
    close: { set: 'panel', to: 'closed' },
  },
}
```

```error
is the plain click, which is the action's own effects
```

### A click that cannot act here: `unavailable`

Any action may name a declared variable whose value says why it cannot act in
the session the bar is drawn for, `""` where it can. Where the value is not
empty, every region, list row and arrow that would fire the action is drawn as
its text with no link, so the button stays where it was laid and nothing
vanishes. `{{ unavailable "name" }}` returns that reason for the template to
say once beside its buttons:

```json5 check:pass
{
  variables: {
    "deploy.unavailable": {
      kind: "template",
      template: '{{ if eq .git.branch "main" }}{{ else }}needs the main branch{{ end }}',
    },
  },
  actions: {
    deploy: { run: ["just", "deploy"], unavailable: "deploy.unavailable" },
  },
  segments: {
    deployButton: {
      template: '{{ action "deploy" "⇪ deploy" }}{{ with unavailable "deploy" }} {{ . }}{{ end }}',
    },
  },
  root: "deployButton",
}
```

- **The variable must be declared.** A name no variable holds is a load error,
  since it would read as "can act" everywhere.
- **A `do` cannot act when any action it fires cannot.** A gesture (`on:`)
  that cannot act is left unbound, and the region's plain click still draws.
- **A catalogue member can carry its own reason.** `{{ unavailable "name"
  "member" }}` asks about one member of an option action's domain: a renderer
  the session cannot use is listed with why, takes no click, and the ◀ ▶
  arrows step over it.
- **A segment that would rather not show where its button cannot act** gates
  on the variable itself: `when: '{{ eq .deploy.unavailable "" }}'`.

### A command button: `slash`

The settings menu already carries `/compact`, `/model` and `/clear` (the
last one asks for a second click), and the bundled `commands` segment places
the same buttons on the bar. A button for any other command —
your own project slash command included — is one `slash` action and one
`{{ action }}`:

```json5 check:pass
{
  actions: {
    review: { slash: '/review' },
    compactKeepApi: { slash: '/compact keep the API design' },
  },
  segments: {
    myCommands: {
      template: '{{ action "review" "⌕ review" }} {{ action "compactKeepApi" "⊘ compact" }}{{ with unavailable "review" }} {{ . }}{{ end }}',
    },
  },
  root: "myCommands",
}
```

- **The line is the whole command, arguments included.** A click types exactly
  the declared line and presses Enter; the URL only picks which declared line,
  so no click can type text the config does not hold.
- **Name your segment something the bundled default does not.** A
  `segments.commands` of your own is a field delta over the bundled tray, not
  a new segment.
- **A command that destroys work wants a confirm step.** Spell it as a
  `state` key the first click arms, and a `do` over a disarm and the `slash`
  that the armed view shows (the bundled `/clear` and `⟲` (reset all) are built
  this way, `src/config/confirm-step.ts`). The arming action names
  `unavailable: "slash.unavailable"`, so outside tmux it cannot arm a confirm
  that could never fire.
- **Outside tmux the buttons stay and take no click.** A click types into the
  tmux pane this session's Claude Code runs in, so every `slash` action
  carries the variable `slash.unavailable` without declaring it (see *A click
  that cannot act here*). `{{ unavailable "review" }}` is why, `""` where a
  click can type: the segment above says it once after its buttons. A segment
  that would rather not show at all where no click can type gates on
  `when: '{{ eq .slash.unavailable "" }}'`.

### Running a program: `run`

A button that runs a program — another tool's own command, to move a value it
keeps — is a `run` action. A plugin that shows a per-session value
([segment-authoring.md](segment-authoring.md), "A value per session")
declares the program that moves it beside the source it reads:

```json5 file:limit/plugin.json5
{
  sources: {
    status: { scope: "session", refresh: { watch: true }, read: { file: { json: true } } },
  },
  segments: {
    limit: {
      when: '{{ hasKey .self "status" }}',
      template: 'limit {{ .self.status.value }} {{ action "self.raise" "[+]" }}',
    },
  },
  actions: {
    raise: {
      run: ["./limit", "raise", "--session", "{{ .session.id }}"],
      env: { LIMIT_HOME: "{{ .self.status.home }}" },
      refreshes: ["status"],
    },
  },
}
```

Your own config may declare one too. It names a source by its full name:

```json5 check:pass
{
  plugins: ["./limit/plugin.json5"],
  actions: {
    resetLimit: { run: ["limit", "reset", "--session", "{{ .session.id }}"], refreshes: ["plugins.limit.status"] },
  },
  segments: { limitReset: { template: '{{ action "resetLimit" "⟲ limit" }}' } },
  root: { rows: { status: { h: ["model", "plugins.limit.limit", "limitReset"] } } },
}
```

- **`run` is the program, then its arguments — no shell.** Each item is a
  template; nothing is split, globbed or expanded. A shell is a program like
  any other (`["sh", "-c", "…"]`). `env` maps variable names to templates.
- **`refreshes` names the sources the program rewrites.** A plugin names its
  own sources bare (`"status"`); your file names one by its full name
  (`"plugins.limit.status"`). A name that is not a declared source is a load
  error.
- **The draw evaluates it, and the click runs what was drawn.** The
  arguments and `env` are evaluated as the bar draws the button, as a
  `copy`'s text is, and the link carries the result, signed with a key only
  the daemon holds. A click runs exactly what the button showed, evaluating
  nothing of its own. A link the bar did not draw — edited or forged — runs
  nothing, and whoever sent it is told why (on macOS, a notification). A
  link naming a run the session's config does not declare runs nothing, and
  the refusal shows in the bar. So does a link drawn before you edited its
  action: it ran what the old declaration promised.
- **The program gets the session's environment.** It is the environment
  the session's agent gave the clicked session's statusline, with every
  variable that agent uses to state a session fact set from the session. For
  Claude Code, `CLAUDE_CODE_SESSION_ID` is its id, `CLAUDE_PROJECT_DIR` its
  project directory, and `CLAUDE_CONFIG_DIR` its Claude Code directory (unset
  when that is the default). For Antigravity CLI, `ANTIGRAVITY_CONVERSATION_ID`
  is its id and `ANTIGRAVITY_APP_DATA_DIR` its app data directory. The daemon
  was started by some other session's shell, so none of
  its own environment reaches the program. `env` is laid over the result. A
  session the daemon has not heard from since it started has no environment
  it knows, so its click runs nothing and the bar says why; its next
  statusline request brings it.
- **It runs in the directory of the file that declares it**: the plugin's
  folder, or your config file's directory. A relative program (`./limit`)
  resolves there, and a bare name (`limit`) is looked up on the session's
  `PATH`. The session's directories reach the program only through its
  environment.
- **It runs after the click returns, for at most 10 seconds.** A non-zero
  exit, a timeout, or a program that cannot start puts its stderr, trimmed —
  or the reason, when it printed nothing — in the bar where a refused click's
  error shows.
- **A refreshed source reads as loading until the program exits.** From the
  click until the program ends, each source in `refreshes` is pending: a
  segment reading it draws its loading cell, never the value from before the
  click. When the program ends, the source is read again and the bar shows
  what the program wrote.
  A long segment that wrapped keeps the widths of its pieces from the last frame
  presented on that surface, so the rows below it stay in place while it loads.
  A surface drawing the placement for the first time shows one loading cell.

The arguments are a list:

```json5 check:fail
{
  actions: { deploy: { run: "make deploy" } },
  segments: { deployButton: { template: '{{ action "deploy" "⇪ deploy" }}' } },
  root: { rows: { status: { h: ["model", "deployButton"] } } },
}
```

```error
run must list the program and its arguments, each a template string, the program first and not empty, got "make deploy"
```

and `refreshes` names only sources:

```json5 check:fail
{
  variables: { limit: { kind: "literal", value: 3 } },
  actions: { bump: { run: ["limit", "bump"], refreshes: ["limit"] } },
  segments: { bumpButton: { template: '{{ action "bump" "+" }}' } },
  root: { rows: { status: { h: ["model", "bumpButton"] } } },
}
```

```error
actions.bump refreshes "limit", which is a literal variable: a run refreshes only a declared source
```

## Edit mode: `+`/`-` chrome for free

Composing the layout by hand-writing `removeSegment`/`insertSegmentFrom`
actions per position works, but doesn't scale to "every segment gets a `-`,
every gap gets a `+`" — that would mean authoring one action per segment per
preset. Edit mode does that authoring for you: reference the ONE reserved
action `edit.toggle` anywhere in your bar, and every preset's resolved layout
gets `-`/`+` chrome spliced in for free, gated behind the same on/off state
your trigger toggles.

```json5 check:pass
{
  segments: {
    directory: { template: '~/project' },
    git: { template: '⎇ main' },
    editControl: { template: '{{ action "edit.toggle" "✎" }}' },
  },
  root: { v: [ { h: ['directory', 'git'] }, 'editControl' ] },
}
```

**`edit.toggle` is the entire declaration.** Referencing it anywhere is what
opts a config in — the loader detects the reference (the same AST-based
detection `{{ menu }}` uses to find its own placements) and, only then,
synthesizes:

- `edit.mode` — a `state` variable holding `closed` (the default) or
  `arrange` (the `✚`/`✖` chrome below); `edit.configure`, holding `closed` or
  `<preset>:<id>` (the one placement whose settings hang open, a level inside
  arranging) — and `edit.toggle` itself, a `cycle` action between
  `closed` and `arrange`. Wire your own trigger to it, or copy `editControl`
  above verbatim. Leaving edit mode closes what it opened (a configured
  placement, a `✚`'s list, the `(?)`), and closing the settings menu leaves
  edit mode.
- For **every** preset (the `"default"` floor included) and every ordinary
  segment in its resolved root: a red `✖` (a synthesized `removeSegment` action
  behind `{{ action }}`) drawn inside the segment's own cell, then a green `✚`
  in a cell of its own (a synthesized `insertSegmentFrom` action behind
  `{{ menu }}`, ranging every declared segment — one already on the bar is
  added as a second placement with an id of its own) that inserts after it. The
  `✚` opens a **library**, not a grid of names: each segment's `group:` is a
  page (`←`/`→` turn through them, the nav row names the group and its place;
  a group of more than eight turns over onto further pages),
  and each segment is one row of its name and `description:`, the whole row the
  click that inserts it. A segment declaring no `group:` stands under `other`,
  plus one `✚` leading each run — so N segments
  in a row read `✚ [✖ seg1🔧] ✚ [✖ seg2🔧] ✚ … [✖ segN🔧] ✚`. Every affordance is gated on edit
  mode being `arrange` — the same disclosure predicate a group body or a
  `{{ menu }}` gates on, over the `edit.mode` key — so each is invisible
  until the toggle opens, and present in the compiled tree either way.
- Every placement also carries a `🔧` closing its cell — every placement has
  at least the `theme` setting. Clicking it writes `<preset>:<id>` to `edit.configure`, which
  hangs one control per setting below that placement (the `✚`/`✖`/`🔧` chrome
  stays, and the bar shows live output so a setting's effect is visible) — shown, with every row holding it, whatever their `when`
  says, so a setting that hides its own placement can be turned back; the
  controls write unsaved values that `💾 save` writes into the placement
  (see "One segment, many placements" in `docs/segment-authoring.md`). One
  key holds the configured placement, so configuring another closes this one;
  the body's `✕` returns to arranging.
- While edit mode is open each segment reads as its **name**, whether or not
  its own `when` or an enclosing container's would show it, so a segment hidden right now can still be
  found and removed. `☐ Live View` (the `edit.live` toggle, on the row above the
  bar) puts the live output back; a segment with no cell right now —
  hidden, or rendering nothing — then has no `✖` either, so find it in the
  names view (a failing segment keeps its `✖` and `🔧` on its `⚠` cell).
- The row above the bar shows `✓ save`, or `✓ done` when there is nothing to
  keep. Save commits the layout and unsaved settings, including placement settings,
  and leaves edit mode. `↩ cancel` discards the draft. Undo and redo preview each
  edit within the draft. `↺ reset layout` restores the bundled layout when the file
  authors its own layout for the active preset. `☐ Live View` switches to the live view.
  The menu's idle timeout leaves an edit draft with changes available.

**Every bar has it.** The global settings menu (below) is in every config, and
its `✎ arrange` entry fires the same switch, so edit mode is live in any config you write, for every row in every
preset. You never declare the toggle yourself; reference it from your own
template if you want a second way in.

**It's a splice, not a render branch.** Edit mode is not a special render
mode — `-`/`+` are ordinary `SegmentDecl`s with ordinary `removeSegment`/
`insertSegmentFrom` actions, spliced into the same container and segment
nodes every root lowers to — inside disclosure bodies too, so the cells of an
open group keep their `+`/`-`. Toggling `edit.mode` changes which `when`
predicates pass; it never changes what code runs. Padding and
endcaps apply to chrome exactly as they apply to any segment you'd write
by hand.

**Clicks land in the SAME `presets.<name>.root` tree** `removeSegment`/
`insertSegmentFrom` already write to — the preset's `root` in your config
file — so `undo`/`redo` (above) cover an edit-mode click for free, and a
structural edit made through edit mode survives a daemon restart exactly like
a hand-authored one, because as far as the file can tell it is one.

Segments already under a reserved namespace (`groups.`/`menus.`/`edit.`
itself) are excluded from both halves — removing a group's own toggle or a
menu's own host segment would strand its synthesized siblings, so edit mode
only ever touches ordinary content.

**Every bar ships this on**: the global settings menu's `✎ arrange` fires
`edit.toggle`, so any config that hosts the menu has edit mode. The chrome
this synthesizes is real, always-compiled tree structure — a test asserting a
preset's exact segment list needs to filter out `edit.`-namespaced names, the
same way a `kind: "group"`-using test already filters `groups.`-namespaced
ones.

### Knowing when a preset's layout has been edited: `.preset.customized`

Edit mode's `+`/`-` clicks rewrite `presets.<name>.root` in your config
file, and a bundled preset's first click copies its whole declaration in
there first (see "Editing a preset's layout" above). So a preset you never
wrote can come to have a `root` in your file, and the bar should be able to
say so.

`.preset.customized` is that signal — a boolean input var, true exactly when
your config FILE authors a root at the ACTIVE preset's root path
(`.preset.effective`): `presets.<name>.root` for a preset that declares one,
your config's top-level `root` for a preset that stages it. Hand-written or
click-written makes no difference, by design — the file does not record
which, so the signal cannot either. It reads the file, not a diff: a `root`
you typed yourself counts exactly as much as one a click left behind.
Reference it in a `when` and pair it with `reset` over the SAME
`presets.<name>.root` key `removeSegment`/`insertSegmentFrom` already write
to — the reset deletes that root from the file, so the bundled declaration
(or, for a preset staging the config root, the bundled two-row default)
shows through on the next reload, with no new gate to register (the key is
already writable the moment any structural-edit action targets it).

```json5 check:pass
{
  // `.preset.customized` reads whether the FILE authors the ACTIVE preset's
  // root (`.preset.effective`) — pin "compact" as the default so it's the
  // one `dropModel`/`resetCompactLayout` (and this example's own
  // narrative) are actually about, exactly like `persist: "preset"` above
  // pins one for real. `compact` declares its own root here, so the key
  // addresses `presets.compact.root` — a preset with no root of its own
  // would send both the clicks and the reset to this config's `root`.
  globals: { preset: "compact" },
  actions: {
    dropModel: { persist: "presets.compact.root", removeSegment: "model" },
    resetCompactLayout: { reset: "presets.compact.root" },
  },
  segments: {
    directory: { template: '~/project' },
    model: { template: 'opus' },
    layoutStatus: {
      template: '{{ action "resetCompactLayout" "↺ layout customized" }}',
      when: '{{ .preset.customized }}',
    },
  },
  presets: {
    compact: { root: { h: ["directory", "model"] }, globals: { padding: 2 } },
  },
  root: { v: ["directory", "model", "layoutStatus"] },
}
```

In this example the banner is on from the first render — the file authors
`presets.compact.root` — and `resetCompactLayout` deletes that root, leaving
`compact` to stage the config's own `root`. Because that top-level `root` is
authored too, the signal stays true, and a second reset would delete it.
That is the honest reading of "the file authors a root": a config that
writes its own `root` is customized relative to the bundled default, whether
a click or a keyboard did it.

**Edit mode synthesizes this for you too.** Referencing `edit.toggle`
(above) doesn't just splice `-`/`+` per gap — it also prepends this exact
banner above every preset's chrome-spliced root, targeting that preset's own
`presets.<name>.root` key. The synthesized banner is edit chrome like `-`/`+`,
so it is gated on edit mode being open AND `.preset.customized` — a config
that authors its own `root` is "customized" from its first render, and a
permanent one-click deletion of that root outside edit mode is not a status
row. Author the banner yourself when you want it visible regardless of edit
mode, or in a config that edits `presets.<name>.root` WITHOUT wiring edit
mode at all (the pattern above).

### Persisting a per-segment field: `segments.<name>.palette`

Every `persist`/`reset` target so far has named a `globals` field — the
whole-bar default. A segment's own `palette:` (the theme every placement of
that ONE segment wears unless a placement sets its own `theme`, ignoring the
session theme — see "One segment, many placements" in
`docs/segment-authoring.md`) is a *different* field shape, but the SAME mechanism
reaches it: spell the target `segments.<name>.palette` instead of a bare
`globals` field name, where `<name>` is a segment your config actually
declares.

```json5 check:pass
{
  actions: {
    applySidebarPalette: { persist: "segments.sidebar.palette", from: "themes" },
    resetSidebarPalette: { reset: "segments.sidebar.palette" },
  },
  segments: {
    sidebar: { template: "sidebar" },
    sidebarPaletteControl: {
      template: '🎨 {{ menu "applySidebarPalette" "▸" "▾" }} {{ action "resetSidebarPalette" "↺" }}',
    },
  },
  root: { v: [{ h: ["sidebar", "sidebarPaletteControl"] }] },
}
```

This is genuinely zero engine edits over the `globals`-field case — the
option-domain-as-data seam (`from: "themes"`), the derived write gate
(`deriveConfigActionValidators`), and the write path itself are all the
SAME code, unaware the key happens to name a segment rather than a
`globals` field. Only the key's own SHAPE differs, and only `<name>` is
config data: any segment you declare can get its own palette-persist
control this way. Two constraints are specific to this shape, both caught
at load time: `<name>` must be a segment your config declares (a typo or a
segment you haven't written yet is a load error naming the segments you
DO have), and the value source must be `to`/`from`/`cycle` — never a
bounded stepper (`min`/`max`/`by`), because a palette is a NAME, not a
number.

"A segment your config declares" includes the bundled ones — `directory`,
`gitaculous`, `model`, and the rest merge into every config by name — so
`segments.model.palette` is a legal target in a file that never mentions
`model`. The first write adds exactly one field: `segments` merge by name
and then by field, so a declaration under a bundled name is a delta over it,
and this file is complete on its own — `model` keeps the bundled template
and wears `nord`:

```json5 check:pass
{
  segments: { model: { palette: "nord" } },
}
```

Only a segment of your own must carry a `template`; a new name without one
is a load error naming the one way an absent template is legal. `reset`
removes the `palette` line, and the `model: {}` it leaves empty goes with
it, so the segment tracks the bundled declaration again.

A segment's `palette:` has no SessionState half — `persist` is its only seam,
so there is no session `set` twin to pair it with. (The display globals
`autoWrap` and `padding` do have one; `colorCompatibility` does not, and a
`set` on it is a load error.)

### The global settings menu: `candybar.menu`

One disclosure is present in **every** bar, whatever the config says: the
global settings menu, rendered as `🍫`. It is one symbol per state rather than a
label plus an arrow: `🍫` closed, `✖` open. By default it is the leading cell of
the bar's first row, and it wears the theme's tint like every other cell.
`globals.menuGlyph` sets the closed glyph (top-level `globals` only — one menu
is shared by every preset). Place the reserved `candybar.menu` segment name
yourself to move it anywhere else. The cell beside it, saying how the bar is
redrawn (`display` for a local WebKit window, `≤30 fps` or `≤1 fps` for a
terminal feed, or `polled` for a client request), goes wherever the door goes, and
stays on the bar while the menu is open. Beside it sits the click-mode toggle
(see *Other gestures, hover and the click mode*), where the surface needs it.

```json5 check:pass
{ globals: { menuGlyph: "🍬" } }
```

The door (`candybar.menu`), rate indicator (`candybar.fps`), and click-mode
toggle (`candybar.clickMode`) each have their own wrench in **Arrange**.
**🎰 deal** spins their looks alongside the authored placements. Save keeps
their settings under the active preset, even when the bar uses the default
door position. This example gives the door and toggle different themes and
the polled cell a muted shade.

```json5 check:pass
{
  presets: {
    default: {
      fixedPlacements: {
        "candybar.menu": { theme: "nord" },
        "candybar.fps": { shade: "muted" },
        "candybar.clickMode": { theme: "gruvbox" },
      },
    },
  },
}
```

Opening it shows the always-available functionality. The menu opens
**above** the bar: one line over the bar's rows, wrapping when the bar is
too narrow for it, with the body of its open tab below it. The door rises
with it — now `✖`, it leads the menu's line and closes the menu, and the
bar's row closes up where it was. The line holds the `🎨 look`,
`📚 saves & presets`, `⚡ session` and `⚙ config` tabs; one tab is open at a
time, and the open one wears its state colour. Closing
the menu closes its tab, so the menu always reopens with none open. Here the
theme and style are picked in this session and not yet saved, and the
theme's `⚙` is open:

```
✖ ⓘ ◁ ▾ 🎨 look •   📚 saves & presets   ⚡ session   ⚙ config   ✎ arrange   💾 save 2 ↩ revert ↶ ⟲
✕ 🎨 theme ▀▀▀ ↺   ⚙ •   ◀ ✦ endcaps ▶   ✨ effect
✕ ◀ ◐ style ▀▀▀ ▶ ↺   ◀ 🎼 variation ▶   ◀ 🔆 shade ▶   ⤓ default for tokyo-night ▀▀▀
  ◀ 📺 renderer ▶ (?)   ⚙ options
  ◀ startup ▶   ◀ switch ▶
polled   host   directory   gitaculous    ← the bar, less the door
```

Every row an open disclosure drops leads with a `✕` that closes **that**
disclosure, in the same state colour its trigger wears while open: the
gear's `✕` closes the gear and leaves the menu open. Nothing stacks — a row
carries the `✕` of the innermost disclosure it belongs to, and a picker line
keeps the picker's own. This is true of every disclosure on the bar (a group
body, a `(?)` line), not only this menu; no author writes it and no author can
decline it. The menu opens above the bar and its door rises with it: the menu's
line leads with the door itself, wearing `✖`, then `◁ back` (muted while
there is nothing to go back to), and the bar's row closes up where the door was.

- **`⚡ session`** holds, on one row, **`⎘ id ⎘ resume ↗ proj ↗ log ↗ repo ↗ config`**, the quick actions: copy the session id
  or the shell command that resumes the session, open the project or the transcript in your editor, open the repo's web
  page, open the config file the bar renders from (shown only when there is one).
  The same tray is the bundled `toolbar` segment, which any row can place,
  bound to the bundled `copySession`/`copyResume`/`openProject`/`openTranscript`/`openConfig` actions,
  which any template can bind. The menu's tray binds its own reserved copies,
  so overriding one of those actions changes `toolbar`, not the menu. Its
  second row is `/compact /model /clear`, typed into this session's prompt.
  Its third is a `▶` button for each coding agent candybar can start, each a
  `launch` action: a click opens a tmux window beside this session's pane, in
  its project, running that agent under the bar.
- **Every setting in the menu changes this session only**, at once. While any
  of them differs from your config file, `💾 save N` sits at the end of the
  menu's line, counting them; clicking it writes them all to the config file and
  the part disappears. In a session that can write more than your own file it
  first offers the layers this session can write, each drawing the bar as that
  layer would, with `✓ save to <layer>` beneath the one chosen (see "Drafts and
  `save`" above). `↩ revert`, shown
  while this session holds any pick at all, drops every one of them, so the
  bar draws what your files give. Beside them, `↶` and `↷`
  undo and redo every one of those changes, saves included. Click `⟲` and
  confirm `⟲ reset all?` to restore the defaults while keeping your renderer.
  This button appears when it can reset at least one setting. To reset the
  renderer itself, use `↺` beside the renderer picker.
- **`🎨 look`** holds, on its first row, the theme picker with its `⚙` (style,
  variation, shade, and `⤓ default for <theme>` while the look differs from
  the theme's default), the endcaps and the effect. On its
  second row, `📺 renderer` selects how the bar is drawn (`globals.renderer`: `native`,
  `juiced`, `tmux` or `web`). Open `⚙ options` beside the picker to adjust only the selected renderer’s
  animation speed (`globals.nativeSpeed`, `juicedSpeed`, `tmuxSpeed`,
  `webSpeed`: `1x`, `5x`, `10x` or `20x`; the bundled default draws the
  native statusline at `1x`, which its slow polling draws smoothly, and the
  renderers that push their own frames at `5x`). The checkbox beside the speed toggles fades and reels for that renderer. The bar animates at the speed of
  the renderer drawing it. A slot-machine deal runs in real seconds. A renderer not drawing the bar keeps its speed for
  when it does. A renderer chosen whose lane is not drawing the session (a
  tmux pane outside tmux, or one still starting) leaves the bar to the native
  statusline, which draws it at `nativeSpeed`.
- **`📚 saves & presets`** holds the preset switcher and `+ preset`, which
  keeps the bar as a new preset and switches to it. Under the preset control,
  `🚮 delete <name>` removes the preset you are in when you made it (see
  "Save as preset" above).
- **`⚙ config`** holds wrap, padding and the menu timeout.
  Every setting is ONE control, in
  exactly one place. A control shows `↺` while resetting it would change
  something — it holds a draft, or your config file holds a value for it —
  and clicking it returns the setting to the bundled default at every layer;
  a value your own preset pins is not marked, since a reset leaves it. A tab
  or submenu holding such a control is marked `•` (`🎨 look •`, `⚙ •`), open
  or closed, so what differs from the default is findable without opening
  each one. The
  controls are generated from the `globals` declarations: a field with a list
  of alternatives gets a `◀ label ▶` picker, `effect` gets a list of independent
  toggles, a boolean gets a `☑`/`☐` toggle, and a bounded number gets a
  `◀ ▶` stepper — the same controls configure mode generates for a
  placement's `settings`. `default_empty_value`, `default_separator` and
  `menuGlyph` are free text and are set in the config file only, as is
  `colorCompatibility` (`truecolor`, `256`, `ansi`, `none`), which has no
  control at all.
- **`✎ arrange`** opens the Arrange toolbar. The settings tabs return when you finish. Back, Undo and Redo appear on the toolbar as editing makes them available.

Preset, style, variation, shade and endcaps are each `◀ label ▶`: `◀` and `▶`
apply the previous and next value, and clicking the label opens the list of
every choice under the row, on the page holding the current one, paged to the
width. A style in that list is its name beside its swatch. The theme is the
theme picker: closed, it reads `🎨 theme ▀▀▀` — its label and the swatch of the
theme in force — with a `⚙` beside it. Clicking the label opens it: the label
names the theme in force beside its swatch, and under it a row
`◀ ? ▶ ← ▀▀▀ [▀▀▀] ▀▀▀ →` applies the previous theme, a random one and the
next, then pages through every theme's swatch, the one in force bracketed, so
stepping through themes recolours the bar at each step; two rows beneath demo
the selected theme as the bar would draw it. The `⚙` opens the theme's
configuration — the style, variation and shade controls. The style list carries
`{{ themePreview }}` in the row beneath; the preset, variation and shade lists
carry `{{ layoutPreview }}`, the whole arrangement drawn small in the colours
it would wear. Everything a tab opens shares one accordion key, so opening the
theme's swatches closes the gear: the panel is narrow, and two open drop-downs
would overflow it. A pick leaves its list open, so you can try several in a
row; the `✕` leading it closes it.

You do not declare it and you cannot delete it. What you *can* do is choose
where it goes, by placing the reserved segment name `candybar.menu` in your
layout — the anchor. Place it and the menu renders there; leave it out and the
menu leads the bar's first row. Nothing else differs between the two:
the same toggle, the same body, the same clicks.

```json5 check:pass
{
  root: { v: [
    { h: ["directory", "gitaculous"] },
    { h: ["candybar.menu", "model", "context"] },
  ] },
}
```

The anchor may appear **at most once** per layout. It names one disclosure
backed by one state key, and one key holds one open state, so a second
placement would be two toggles fighting over it:

```json5 check:fail
{
  root: { v: [
    { h: ["directory", "candybar.menu"] },
    { h: ["model", "candybar.menu"] },
  ] },
}
```

```error
it may appear at most once per layout
```

The menu is visible under every condition. A `when` you write — on a row, or
on the `root` itself — gates your content, never the menu: the default
placement gives the menu its own row above a gated node instead of putting it
inside, so a bar gated away entirely still shows its door. For the same reason your own placement of the
anchor may not sit under a `when` or inside a group's body:

```json5 check:fail
{
  root: { v: [
    { h: ["directory", "candybar.menu"], when: "{{ ne .git.branch \"\" }}" },
  ] },
}
```

```error
the menu is visible under every condition, so its placement may not be gated
```

**Every config gets the menu.** It needs nothing from yours: what it reads —
`session.id`, the `.effective` settings, `project_dir` — the daemon supplies
to every config.

Everything the menu synthesizes lives under the reserved `candybar.` namespace
— a variable, action, or segment of your own under that prefix is a load error,
the same contract `groups.` / `menus.` / `menupages.` / `edit.` carry (see
"Squatting a reserved namespace" below). Edit mode also treats those names as structural: no
`-` affordance is offered beside the menu, so the way back into edit mode cannot
be edited away.

## `{{ menu "applyAction" "▸" "▾" }}` — the picker disclosure

The apply-action name is the menu's **entire declaration**. The loader
synthesizes everything else under the reserved `menus.*` namespace: the
open/closed state and the click gates, and the page cursor (state var + int
action) beside them under the reserved `menupages.*`. The trigger's *text* is
the one thing it does not synthesize — you bind that, below. The body is a
paged picker over the apply action's option domain, dropped onto the line below
the enclosing row while open.

An option cell is normally coloured by where it sits in the band the menu
opens. Over a **colour-valued** domain — `themes`, `placementThemes` and
`styles`, the ones whose members ARE colours — every option is its name, written
in the menu's own text on its one background, then the **swatch** of the palette
picking it would put in force: three cells, the palette's `primary`, `secondary`
and `accent` over its own `background`. Nothing is authored for this and nothing
can turn it off; it follows from the domain, so `{{ menu "applyTheme" … }}`
draws every theme beside its swatch while `{{ menu "applyEndcaps" … }}` keeps
the band's colours. A `distribution` option has no effect on a colour-valued
picker, since the swatch is a fact about the option rather than about its
position.

```json5 check:pass
{
  actions: {
    applyTheme: { set: "theme", from: "themes" },
  },
  segments: {
    themeControl: {
      template: '🎨 {{ .theme.effective }} {{ menu "applyTheme" "▸" "▾" }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    "themeControl",
  ] },
}
```

Rules that fall out of the synthesis:

- **Declare only the apply action.** No page action, no page state var, no
  open-state var, no when-gated picker row. If you find yourself declaring a
  variable named anything like `themePage`, you are hand-building the
  desugaring — delete it and let `{{ menu }}` synthesize.
- **The trigger text is yours, all of it.** A menu emits nothing you did not
  write: bind one display per state (`"▸" "▾"` — a disclosure is a two-state
  cycle, so this is the same binding a cycle `{{ action }}` takes) or one static
  display used in both (`"+"`). The text *around* the call is yours too, dynamic
  values welcome (`{{ .theme.effective }}` above). Bind no display and it is a
  load error, never a glyph you never chose. (Contrast: a group's `label` is a
  static string, and its ▸/▾ is spliced into the toggle the loader synthesizes —
  see groups below.)
- A `{{ menu }}` lives **only in a segment's `template`** — not in `bg`/`fg`/
  `when`, not in a shared helper — and a menu-hosting segment is placed **once**
  in the layout.
- The apply name must be a **string literal**, and its options dict fully
  literal — identity is gated at load, before any render.

Rare knobs travel as **one trailing `(dict …)`** — note Go template syntax:
**space-separated, no commas**:

| option | type | default | meaning |
|---|---|---|---|
| `closeOnPick` | bool | `false` | picking an option also closes the menu (default: stay open to try options in a row) |
| `paged` | bool | `true` | paginate the body to the terminal width with ←/→ (a short domain shows one page, no arrows); `false` wraps instead |
| `key` | string | omitted | accordion grouping: menus sharing a key are mutually exclusive — opening one closes the others. Omitted = independent. A key in a reserved namespace (`groups.`, `menus.`, `menupages.`, `edit.`, `candybar.`) is a load error |
| `distribution` | string | `"van-der-corput"` | how the dropped band places its options' tints — one of the five names in the `distribution` section below. The same field a `{ h }`/`{ v }` row carries; a menu is a placer too |

Two menus in an accordion (one open at a time), the endcaps pick closing its
menu:

```json5 check:pass
{
  actions: {
    applyTheme: { set: "theme", from: "themes" },
    applyEndcaps: { set: "endcaps", from: "endcaps" },
  },
  segments: {
    themeControl: {
      template: '🎨 {{ .theme.effective }} {{ menu "applyTheme" "▸" "▾" (dict "key" "pickers") }}',
    },
    endcapsControl: {
      template: '✦ endcaps {{ menu "applyEndcaps" "▸" "▾" (dict "key" "pickers" "closeOnPick" true) }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: ["themeControl", "endcapsControl"] },
  ] },
}
```

## `{{ carousel "applyAction" "openAction" "label" }}` — the closed face of a choice

The same pick as a `{{ menu }}`'s grid — one option-domain action, the same
domain, the same gated click — drawn as one control that says what it sets:

```text
◀ theme ▶
```

All three arguments are required strings. `▶` applies the option after the
value the action's key holds now and `◀` the one before it, wrapping round the
ends, so the bar changes on every click. The label is the third argument and
never the value. Clicking it fires `openAction`, and what opens is yours to
wire: the action below flips a key, and a `{{ menu "applyTheme" }}` segment
shown `when` that key is `"open"` is the list. Where the domain is colour-valued, the swatch
of the value in force sits beside the label: `◀ style ▀▀▀ ▶`.

```json5 check:pass
{
  globals: { palette: "nord" },
  variables: {
    themeList: { kind: "state", key: "themeList", default: "closed" },
  },
  actions: {
    applyTheme: { set: "theme", from: "themes" },
    openThemes: { set: "themeList", cycle: ["closed", "open"] },
  },
  segments: {
    myTheme: { template: '{{ carousel "applyTheme" "openThemes" "theme" }}' },
  },
  root: { rows: { identity: { h: ["model"] }, status: { h: ["myTheme"] } } },
}
```

```render
 🍫   polled  ☝  ✱ Opus 4.8 󰶼 
 ◀ theme ▀▀▀ ▶ 
```

Its clicks write the session's `theme`, the key the settings menu's `🎨 theme`
control writes unsaved, so the two always agree. A spelled `openAction` that is
not a declared action fails the load, as any unknown action does; a computed
one is a render error, `carousel "applyAction": open must name a declared
action…`, and so is an action that writes a value the template binds (an
option, an int cursor, a segment to insert), since the label binds none:
`carousel "applyAction": open "x" writes a value the template binds…`.

A carousel owns no state of its own — it steps from the action's current value —
so the call is the whole declaration.

`{{ themePreview }}` is its companion: two rows sampling the palette the bar is
drawn in right now — first each tint a closed cell can wear, then the colour an
open disclosure's trigger wears beside its plane, and the `warning`/`error`
alerts — each drawn by the same function the bar draws that cell with, so it
cannot show a colour the bar under that theme would not. Under a carousel, that
is the theme (or style) its arrows last applied.
Named an option action, `{{ themePreview "applyAction" }}` samples instead the
palette the action's domain draws the option its key holds in — what the
settings menu's theme picker demos. Over `themes` that is the theme as it
ships, with no style applied: the theme picker shows the theme, and the style
control beside it shows the style, so under a style the demo is not the bar's
own colours (`{{ themePreview }}` with no name is). An action over a domain
that is not colour-valued is a render error, `themePreview references action
"x", whose options are not colour-valued…`.

`{{ swatch "applyAction" }}` is the swatch of the option the action's key holds;
`{{ swatch "applyAction" "nord" }}` the swatch of the option named. It is what
stands beside a theme name, so a name you show in your own template can carry
it too, and an `{{ action }}` display may be one, so the swatch is the button:
`{{ action "openThemes" (swatch "applyTheme") }}`. `{{ swatches "applyAction" "pageAction" }}` is the theme picker's row:
`◀ ? ▶` applying the previous option, a random one other than the one in force
and the next, then a page of swatches, each applying its option, the one in
force bracketed, with `←`/`→` turning the page through the `int` action
`pageAction`. With transitions enabled, `?` reels through the themes and settles on the one it picked. The arrows and individual swatches use the apply action’s own presentation. The body’s `✕` closes the row.

```json5 check:pass
{
  globals: { palette: "nord" },
  variables: {
    themesPage: { kind: "state", key: "themes-page", default: "-1" },
  },
  actions: {
    applyTheme: { set: "theme", from: "themes" },
    themesPage: { set: "themes-page", int: true },
  },
  segments: {
    themeRow: { template: '{{ swatches "applyTheme" "themesPage" }}' },
    themeDemo: { template: '{{ themePreview "applyTheme" }}' },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { kind: "group", name: "themes", label: "🎨 theme", children: ["themeRow", "themeDemo"] },
  ] },
}
```

A page cursor below zero is the page holding the option in force, so the row
opens where the theme is, and `◀ ? ▶` turn the row to the page holding the
theme they apply, so the row follows the theme they land on. They write that
page as its number, so a cursor your own `when` reads as closed below zero
stays open.

`{{ layoutPreview }}` is the same idea for the arrangement: one line per row of
the layout the bar is in, each segment a block labelled with its name (less any
namespace) in the tint its place deals it. It draws the arrangement, not the
content: every segment the layout places is one block — a segment its `when`
hides has none, and no template is evaluated, so a segment that renders two
lines or nothing is still one block — and edit mode's `+`/`-` are not part of
it. Every label is cut alike, down to one column, until each row fits. An authored `bg:` is not what a
block wears: that colour states a fact about live data, not about where the
segment sits.

```json5 check:pass
{
  actions: {
    applyTheme: { set: "theme", from: "themes" },
    openThemes: { set: "themesShown", cycle: ["closed", "open"] },
  },
  segments: {
    themeRing: { template: '{{ carousel "applyTheme" "openThemes" "theme" }}' },
    themeSample: { template: "{{ themePreview }}" },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { kind: "group", name: "themes", label: "🎨 theme", children: ["themeRing", "themeSample"] },
  ] },
}
```

The apply action must hold a value to step from: a `{ set, from }` action
whose key a `state` variable reads back, or a `{ persist, from }` action. A settings key the daemon resolves every render — `theme`, `style`,
`preset`, `endcaps`, `variation`, `shade`, `autoWrap`, `padding` —
needs no `state` variable: it reads back through its `.effective` projection
(`theme.effective`), which wins over a `state` variable on the same key, so the
arrows step from the value the bar is rendering with even before the session picks
one, and it agrees with the settings menu's control for that key. For any other
key, without the `state` variable the carousel could never see what its last
click wrote, so it is a render error naming the variable to declare,
`carousel references action "choose", whose key "pick" no variable reads
back…`. An `insertSegmentFrom` action inserts a segment and holds nothing, so a
carousel over one is a render error naming the action. A current value outside
the domain counts as the domain's first option.

## `styles`: named theme adaptations (the third option domain)

A **style** adjusts the colours of a base theme. Declare a name in the top-level
`styles` block and set any of the four rich-js `ColorAdjustment` axes.
Each omitted axis keeps its identity value.

| axis | meaning |
|---|---|
| `hueShift` | degrees, additive rotation (error/success/warning stay hue-locked) |
| `chromaScale` | saturation multiplier — `0` grayscale, `1` identity, must be `>= 0` |
| `lightnessScale` | lightness multiplier — `1` identity, `-1` inverts |
| `lightnessShift` | lightness additive, applied after the scale |

Selection reuses the standard seam: one session key (`style`), one action with
`from: "styles"`, one `{{ menu }}`. `globals.style` sets the config default
(session pick wins); `.style.effective` is the resolved active name for
trigger labels. The bundled stdlib (`none`, `vivid`, `muted`, `dim`, `bright`,
`inverted`) merges under your names — `none` is the identity style and the
resolution floor. A placement can select the same named adjustments with
`settings.paletteStyle`. For example, `{ theme: "nord", paletteStyle: "vivid" }`
inside a placement's `settings` applies `vivid` to Nord. Without an override,
a pinned theme uses its original palette and a placement following the bar
uses the bar's styled palette.

```json5 check:pass
{
  styles: {
    vapor: { hueShift: 40, chromaScale: 1.2 },   // stdlib inherited beside it
  },
  actions: {
    applyStyle: { set: "style", from: "styles" },
  },
  segments: {
    styleControl: {
      template: '◐ {{ .style.effective }} {{ menu "applyStyle" "▸" "▾" }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    "styleControl",
  ] },
}
```

### A style chosen by data, not by a name

`globals.style` also accepts a **template**, evaluated every render like a `when`.
Its result names a style. This is the one way to recolour the *whole bar*
coherently from one fact — every segment moves through the theme's own
vocabulary, so nothing needs a `bg:` override to say "things are hot now":

```json5 check:pass
{
  globals: {
    // Below 80 % of the rate-limit window the bar is untouched; past it the
    // whole thing goes muted, then dim. One expression, every segment.
    style: '{{ cascade (round .block.nativeUtilization) "0:none" "80:muted" "95:dim" }}',
  },
}
```

Four things to know about that slot:

- **A plain name still works.** The expression form is recognised by shape — a
  `{{` in the value — and a style name can never contain braces, so there is
  nothing to declare and nothing to switch on.
- **A session pick still wins.** Clicking a style outranks the expression;
  the expression is the *default*, one rung down. That includes picking `none`
  explicitly — a pick is a decision, so a hot bar does not override it.
- **A result naming no declared style becomes `none`**, exactly as a stale
  session pick does. A typo makes the bar plain, never broken.
- **A template that fails when it runs also wears `none`, and says so** — a
  `fail`, or a field the payload does not carry. The bar still renders, the
  diagnostic above it names the slot:

```json5 check:fail
{
  globals: { style: '{{ fail "not wired yet" }}' },
}
```

```error
globals.style rendered "none": the rule failed — not wired yet
```

- **A malformed template is a load error**, reported against `globals.style` when
  the config loads — not once per repaint:

```json5 check:fail
{
  globals: { style: '{{ if .model.display_name }}hot' },   // no {{ end }}
}
```

```error
Template parse error in globals.style: expected `{{end}}`
```

- **Saving a picked style replaces the expression** with the name you
  picked, because `globals.style` is the one slot both live in. That is what
  committing a default means here; keep the expression if you want the rule
  rather than the answer.

`.style.effective` reads the selected style, including a name chosen by the
expression. Use `◐ {{ .style.shown }}` to label each passing style during a reel.

The block validates loudly: axis names outside the four, non-finite numbers,
and negative `chromaScale` are load errors, and `globals.style` must name a
declared style (checked after the merge, so naming a stdlib style is fine):

```json5 check:fail
{
  styles: {
    neon: { saturation: 2, chromaScale: -1 },
  },
}
```

```error
Unknown style key "saturation". Expected one of: hueShift, chromaScale, lightnessScale, lightnessShift
```

`powerline`, `capsule`, `plain` and the other joiner names are **endcaps** — the joiner shape, set with
`globals.endcaps`. They are not styles unless a config declares styles under
those names, so a `style` holding one matches no declared style:

```json5 check:fail
{ globals: { style: "capsule" } }
```

```error
globals.style "capsule" does not match any declared style (have: none, vivid, muted, dim, bright, inverted)
```

### A theme chosen by data, the same way

`globals.palette` accepts a template too, and it is the same slot rule one
dimension over: a style adapts whatever theme is in force, a theme *replaces* it.
Reach for this when the fact is about the environment rather than the
temperature — which checkout you are in, which cluster you are pointed at:

```json5 check:pass
{
  globals: {
    // One expression picks the whole theme. A plain name still works here;
    // the template form is recognised by the `{{`, exactly as for `style`.
    palette: '{{ cascade (round .block.nativeUtilization) "0:tokyo-night" "80:gruvbox" }}',
  },
}
```

Everything the `style` slot promises holds here — a plain name still works, a
session pick outranks the expression, a malformed
template is a load error against `globals.palette` rather than a per-repaint
throw, and a template that fails when it runs wears the default theme under a
reason above the bar. `.theme.effective` reads the selected theme, including a
name chosen by the expression. A `🎨 {{ .theme.shown }}` label follows the
palette drawn in each frame of a theme reel.

Both rules may also live in a preset's own `globals` (`presets.<name>.globals.palette`),
where they are the default while that preset is active.

One thing differs, and it is worth knowing before you write the expression. A
style naming nothing goes quietly to `none`, because a bar wearing no style is a
perfectly sensible bar. A *theme* naming nothing cannot be quiet: there is no
"no theme", so the bar falls back to the default theme **and says so above the
bar**:

```json5 check:fail
{
  globals: { palette: '{{ if true }}tokoy-night{{ end }}' },   // transposed letters
}
```

```error
globals.palette
```

The bar still renders — a theme chosen from live data must not be able to blank
your statusline when the data reaches a branch you typo'd — but you will see the
reason behind the diagnostics indicator beside the settings door until you fix it. A **per-segment** `palette:` will
not take a template at all: that pin is resolved once when the config loads, so a
rule there could never be evaluated.

### The whole bar in motion: `globals.effect`

`globals.effect` selects the loops that colour the whole bar. Join loop names
with `+` to run them together. They paint in the order written, each over the
ones before it. For example, `wheel+shimmer` turns each segment's hue at a
pace set by its position while a band of light crosses the row. `pulse` makes
the row breathe and `sparkle` adds short lit strokes. `tide` sends a wave of
light in from the edge, `ember` moves a hot spot across a low glow, and
`dapple` drifts soft pools of light along the row. The default, `none`,
leaves the bar still.

Open `✨ effect` under `🎨 look` to see which loops are on, each numbered by
the order it paints in. Click a loop to switch it on or off. A loop switched
on paints last. The others keep their order and their place in the animation.
Click `none` to clear the selection, or `💾 save` to write it to the config.

```json5 check:pass
{ globals: { effect: "wheel+shimmer" } }
```

It is the same slot as `style`: a template there picks the effect from live
data, a session pick outranks it, a result naming no effect becomes `none`
in silence, and a template that fails when it runs becomes `none` under a
reason above the bar. This rule adds shimmer to the turning hues while a tool runs.

```json5 check:pass
{
  globals: {
    effect: '{{ if .activity.tool.running }}wheel+shimmer{{ else }}wheel{{ end }}',
  },
}
```

An unknown loop in a literal selection is a load error.

```json5 check:fail
{ globals: { effect: "wheel+glitter" } }
```

```error
globals.effect must be "none" or distinct loop names joined by "+", applied in the order written (loop names: shimmer, pulse, sparkle, wheel, tide, ember, dapple) or a template, got "wheel+glitter"
```

The effects are slow by design, tuned for Claude Code's fastest statusline
refresh of one frame a second. At `1x`, pulse breathes over 53 seconds and
wheel has a 907-second cycle. Shimmer sends bands at irregular intervals. Set
`statusLine.refreshInterval: 1` in Claude Code's settings: without it the bar
redraws only on events (a new message, a mode change), and the motion jumps
from one to the next. Each effect starts
calm when it comes on, so a rule switching it on mid-session begins gently.
`colorCompatibility: "none"` draws no colour, so no effect shows there.

## `kind: "group"` — the layout disclosure

A group collapses an arbitrary layout subtree behind a synthesized ▸/▾ toggle
segment. Declared inline in `root`:

`{ kind: "group", name, label, children, open?, direction?, key?, level?, bg?, fg?, when?, distribution? }`

- `name` — an identifier (letters/digits/`_`, not starting with a digit, never
  `"closed"`); it names the synthesized `groups.*` artifacts.
- `label` — the toggle's display text. **Static string only** — it is spliced
  into a synthesized template at load. Dynamic labels are deliberately
  unsupported; if the trigger must be dynamic, use `{{ menu }}` (any-template
  trigger) or author the raw grammar yourself.
- `key` — same accordion semantics as the menu option: siblings sharing a key
  are mutually exclusive. **Nested** groups must use *distinct* keys. A closed
  parent hides its children, and closing it returns every group and
  `{{ menu }}` inside it to how a fresh session finds them, so it reopens with
  them closed, or open for a group that declares `open: true`.
- `level` — `"user"`, `"project"` or `"local"`. While the group is open, this
  session's bar is drawn from the saved levels up to that one (the user's own
  file; then the repository's file; then the local file beside it), with the
  session's unsaved changes on top, so it shows what that level would draw
  once they were saved there. Every level group shares one key, so opening
  one closes any other: the bar is drawn at one level at a time. Closing the
  group lets the view go and the bar draws every level again; so do closing
  whatever encloses it, Back, and the menus' idle close. A view writes no file,
  changes no other session's bar, and keeps what the session may write: every
  level it can save to is still offered. A level group names no `key`, is
  never `open: true`, and sits in a file its level draws: a `"user"` group in
  the repository's file would be left out of its own view, which hides the
  toggle that closes it (all three are load errors).
- `open: true` — initially open; at most one group per shared key.
- `direction` — how the body container stacks (`vertical` default). Every
  row of the open body leads with a `✕` that closes the group (it writes the
  group's key — the shared `key` for an accordion — back to `"closed"`, the
  same write the toggle's own click makes); a nested group's rows carry that
  group's `✕`, not the parent's.
- `distribution` — how the body container places its children's tints; it is
  the body's field, not the toggle's (the same field a `{ h }`/`{ v }` row
  carries — see `distribution` below). A body's rows pick nothing, so it needs
  `direction: 'horizontal'`; on a vertical body it is a load error.

The accordion drawer:

```json5 check:pass
{
  segments: {
    sessionDetails: { template: '🪪 {{ trunc 8 .session.id }}' },
    links: { template: '{{ link "https://github.com/promptctl/cc-candybar" "↗ repo" }}' },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: [
      { kind: "group", name: "details", label: "session details", key: "drawer", children: ["sessionDetails"] },
      { kind: "group", name: "links", label: "links", key: "drawer", children: ["links"] },
    ] },
  ] },
}
```

Looking at the bar level by level, inside a drawer of its own, so closing the
drawer draws every level again:

```json5 check:pass
{
  segments: {
    shown: { template: '🎨 {{ .theme.effective }}' },
    note: { template: 'drawn at this level' },
  },
  root: { v: [
    { h: ["directory", "shown"] },
    { kind: "group", name: "levels", label: "look by level", children: [
      { kind: "group", name: "asGlobal", label: "global", level: "user", children: [{ kind: "segment", name: "note", id: "noteGlobal" }] },
      { kind: "group", name: "asProject", label: "project", level: "project", children: [{ kind: "segment", name: "note", id: "noteProject" }] },
      { kind: "group", name: "asLocal", label: "local", level: "local", children: [{ kind: "segment", name: "note", id: "noteLocal" }] },
    ] },
  ] },
}
```

The `groups.`, `menus.` and `menupages.` namespaces are **reserved** in all
three sections (variables, actions, segments) — synthesis owns them
unconditionally, whether or not any group/menu exists in your config.

## `distribution` — how a placer spreads its cells' tints

A segment with no `bg:` wears a tint selected from the theme's vocabulary by
its position (the convention stated above every example): the placement of
its row among the rows chooses the hue, and its placement among the cells of
that row chooses the shade. A row places every cell along it through any
`{ h }` nested in it: a group's cells sit side by side with the row's other
cells, so `["a", { h: ["b", "c"] }, "d"]` places its four cells as
`["a", "b", "c", "d"]` does. A `{ v }` inside a row draws its first child on
the row's line and each other child on a line of its own below the row, each
placed from where the `{ v }` sits. Nothing nested in a row places anything
of its own, so a `distribution` there is a load error
(`sets "distribution" on a container inside a row`). A disclosure body is
read the same way: its items are placed along their rows, each cell wearing
one of the band's item colours, so a `distribution` inside a body's row is
the same load error. A body's rows pick nothing, so one on a vertical
container in a body is refused too (`sets "distribution" on a vertical
container in a disclosure body`) — a group's `distribution` places its body's
children only with `direction: 'horizontal'`.
`distribution` is the one field that says *how* a placer spreads those
positions across the vocabulary. There are two kinds of placer and one field:

- a **container** — `{ h: [...], distribution: "…" }`, `{ v: [...] }`,
  `{ kind: "container", … }`, or a `{ kind: "group", … }`, where it places the
  group's **body** (the container its children sit in). The top-level `root`
  is one: as a whole tree, `root: { v: [...], distribution: "…" }` places its
  rows; as a `{ rows: { … }, distribution: "…" }` fragment it carries the
  field per field like `when` — absent, the base root's placement stays;
  alone over `rows: {}`, it re-places the rows a preset inherits;
- a **`{{ menu }}`** — `(dict "distribution" "…")` in its options dict, placing
  the options of the band it drops.

Omit it and the placer uses `van-der-corput`. It is per instance: a row with
`monotonic` recolours only its own cells; every other row and every menu keeps
its own placement.

| name | reads the sibling count? | what you get |
|---|---|---|
| `van-der-corput` (default) | no | bit-reversal sequence 0, ½, ¼, ¾, ⅛, … — neighbours land far apart |
| `golden-angle` | no | index × φ mod 1 — the same isolation, a different spread |
| `uniform` | no | every child at ½ — one tint for the whole row |
| `monotonic` | yes | evenly spaced positions in declaration order — a row steps through its window's shades in the order the window lists them, an equal run on each (six cells over three shades: entries 0, 0, 1, 1, 2, 2), so past three cells some neighbours share a shade |
| `ends-interleaved` | yes | evenly spaced, alternating from both ends inward |

Isolation is a property of the distribution you chose, not of the system.
A count-free distribution gives it for free: declaring another child or
deleting one recolours nobody. `monotonic` and `ends-interleaved` read the
count, so declaring one more child re-spaces its siblings — you spend that
isolation to buy an ordered ramp. That is a fair trade wherever the set is
closed, and a menu's option domain is exactly that: the count *is* the set,
nothing is ever added behind its back. A `when`-hidden child still counts under
every distribution (every child is walked), so a predicate flipping re-spaces
nothing.

Keeping neighbours apart is a property of the distribution too. Under
`van-der-corput` no two cells side by side wear one shade, at every position of
the shade dial and however long the row runs. `golden-angle` keeps them apart
over a window of three shades, but not over the two-shade positions (`muted`,
`pair` and `pair-wide`), where some neighbours share one. `monotonic`,
`ends-interleaved` and `uniform` make no such promise: the first two spread the
window evenly, and `uniform` wears one shade.

The field on both placers — a row keeping isolation under a different spread,
a menu ramping its closed domain:

```json5 check:pass
{
  actions: {
    applyTheme: { set: "theme", from: "themes" },
  },
  segments: {
    themeControl: {
      template: '🎨 {{ .theme.effective }} {{ menu "applyTheme" "▸" "▾" (dict "distribution" "monotonic") }}',
    },
  },
  root: { v: [
    { h: ["directory", "model"] },
    { h: ["context", "cacheTimer", "block", "weekly"], distribution: "golden-angle" },
    "themeControl",
  ] },
}
```

An unknown name is a load error listing the five (see "An unknown distribution
name" below).

## `(?)` — instructions where they are needed

The bar ships a `(?)` in edit mode, and it needs nothing in your config: it
trails the bar's last row and explains what `+`, `-` and the `↺ reset layout`
button do when clicked. Where that row is itself gated by another disclosure
it takes a line of its own instead, so the `(?)` can never end up hidden
behind something you have to open first.

It is an ordinary disclosure. `(?)` closed, `✕` open, one session-scoped state
key, and a body that is a row of plain text cells. There is no help widget
and no tooltip type: a `(?)` differs from the group above only in the text its
trigger binds and in what its body contains.

The sentences themselves live in `src/help-text.ts`, the same corpus `--help`
prints, so the bar and the CLI cannot drift into two wordings of one fact.

To write your own, use a group whose label is the glyph and whose body is a
segment of text — nothing here is privileged. Note what the sugar gives you:
a group appends the disclosure glyph to its label in both states, so `label:
"(?)"` renders `(?) ▸` closed and `(?) ▾` open. The `(?)`/`✕` swap the two
bundled ones use binds two unrelated strings per state, which is raw-grammar
territory — a `state` variable, a `cycle` action and your own
`{{ action "…" "(?)" "✕" }}`, exactly as the group section above directs for
any custom trigger. A group's body also defaults to `direction: "vertical"`,
so more than one help line stacks; say `direction: "horizontal"` to get the
row of text cells the bundled ones render.

```json5 check:pass
{
  segments: {
    deploy: { template: '🚀 staging' },
    deployHelp: { template: 'green = deployed, amber = building' },
  },
  root: { v: [
    { h: ["directory", "deploy", { kind: "group", name: "deployHelp", label: "(?)", children: ["deployHelp"] }] },
  ] },
}
```

Keep help short. A body cell is a cell like any other, so a long sentence
wraps and costs extra rows at narrow widths. One complete thought per cell,
each leading with the glyph it explains, is what the bundled help does. Place
the group wherever it reads best, usually right after the segment it explains:
a cell's colour is fixed by its own position in its row, so adding a `(?)`
recolours nothing outside the row it joins.

## Mistakes and the errors they produce

Each entry shows the wrong config and the diagnostic it produces. The
fixtures assert these diagnostics against the loader and renderer.

### A `{{ menu }}` with no trigger text

A menu's trigger is authored, exactly like a cycle action's display: the
renderer appends no ▸/▾ of its own. `{{ menu "applyTheme" }}` — correct in
older releases, and the spelling old training data reaches for — names no
trigger at all, so it is a load error rather than a glyph you never wrote.
(The far older positional tail, `{{ menu "applyTheme" "themePage" false true }}`,
fails here too: three displays where a two-state disclosure takes one or two.)

```json5 check:fail
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '🎨 {{ menu "applyTheme" }}' } },
  root: { v: ["trigger"] },
}
```

```error
has a {{ menu }} whose trigger needs a display (the clickable text) — a menu binds its trigger text the way a cycle action binds a display — write {{ menu "applyTheme" "▸" "▾" }} (one per state) or {{ menu "insertHere" "+" }} (one static display for both), with the rare knobs in ONE trailing dict: {{ menu "applyTheme" "▸" "▾" (dict "closeOnPick" true "paged" false "key" "pickers") }} (defaults: closeOnPick false, paged true, no key).
```

### A mistyped or unknown menu option

Option names are case-sensitive; the error restates the full legal vocabulary
with defaults:

```json5 check:fail
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '{{ menu "applyTheme" "▸" "▾" (dict "closeonpick" true) }}' } },
  root: { v: ["trigger"] },
}
```

```error
unknown {{ menu }} option "closeonpick" — the options dict takes "closeOnPick" (bool, default false), "paged" (bool, default true), "key" (string, accordion grouping), "distribution" (one of "van-der-corput", "golden-angle", "ends-interleaved", "monotonic", "uniform"; default "van-der-corput")
```

### An unknown distribution name

The field validates against the five names; the error lists them in the order
it always lists them. A `{{ menu }}`'s `(dict "distribution" "spiral")` fails
with the same list, prefixed `{{ menu }} option "distribution"`:

```json5 check:fail
{
  root: { v: [
    { h: ["directory", "model"], distribution: "spiral" },
  ] },
}
```

```error
root.v[0].distribution must be one of: van-der-corput, golden-angle, ends-interleaved, monotonic, uniform; got "spiral"
```

### Commas inside `(dict …)`

Go template arguments are space-separated. A JSON-style comma is a template
parse error:

```json5 check:fail
{
  actions: { applyStyle: { set: "endcaps", from: "endcaps" } },
  segments: { trigger: { template: '{{ menu "applyStyle" "▸" "▾" (dict "key" "pickers", "closeOnPick" true) }}' } },
  root: { v: ["trigger"] },
}
```

```error
Template parse error in segments.trigger.template: expected `)`
```

### A dynamic value in the options dict

Menu identity is gated at load; every option value must be a literal:

```json5 check:fail
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '{{ menu "applyTheme" "▸" "▾" (dict "key" .group) }}' } },
  root: { v: ["trigger"] },
}
```

```error
whose options (dict …) is not fully literal — every option value must be a literal so the menu can be gated at load (a dynamic entry like (dict "key" .x) cannot)
```

### A session key in a reserved namespace

The bar mints its own session keys under its reserved namespaces (`groups.`, `menus.`, `menupages.`, `edit.`, `candybar.`): edit mode keeps its panels and lists under `edit.`, and a click's error is `candybar.clickError`. A key you author as a `state` variable's key, a `set` target or a group's key IS the session key, so one in a reserved namespace could read or overwrite one of the bar's, and is refused. A `{{ menu }}` accordion key is spelled into a menu key of its own, so it is refused only where it meets the bar's: an accordion in `edit.`, whose state would end with every edit, and the settings menu's own accordions, such as `candybar.pickers`. Any other key is your own:

```json5 check:fail
{
  actions: {
    applyTheme: { set: "theme", from: "themes" },
  },
  segments: {
    themePicker: {
      template: '🎨 {{ menu "applyTheme" "▸" "▾" (dict "key" "candybar.pickers") }}',
    },
  },
  root: { rows: { identity: { h: ["directory", "themePicker"] } } },
}
```

```error
session key "candybar.pickers" names the settings menu's own accordion, in the "candybar." namespace — rename it
```

### A dynamic LAST argument, where the options dict would also fit

Trigger displays may be dynamic — identity does not depend on them. But the
options dict is the *last* argument, so a non-literal in that slot is a shape
the renderer would classify by whatever it evaluates to, and it could land on a
different reading than the loader's. Where both readings are legal the call is
rejected rather than resolved by a guess:

```json5 check:fail
{
  variables: { glyph: { kind: "literal", value: "▾" } },
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '{{ menu "applyTheme" "▸" .glyph }}' } },
  root: { v: ["trigger"] },
}
```

```error
whose last argument is neither a literal nor a literal (dict …)
```

Spell the options out to disambiguate — an empty `(dict)` is enough, and both
displays may then be dynamic:

```json5 check:pass
{
  variables: { open: { kind: "literal", value: "▾" }, shut: { kind: "literal", value: "▸" } },
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '{{ menu "applyTheme" .shut .open (dict) }}' } },
  root: { v: ["trigger"] },
}
```

### A `{{ menu }}` outside a segment template

A menu derives its identity from the segment it sits in, so it is valid only
in `template` — not `bg`/`fg`/`when`, and not in a shared helper:

```json5 check:fail
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: "🎨", when: '{{ menu "applyTheme" "▸" "▾" }}' } },
  root: { v: ["trigger"] },
}
```

```error
uses {{ menu }} in its "when" — a menu is only valid in a segment's "template" (its placement is published only there; "when" needs a predicate). Move the {{ menu }} into the template.
```

```json5 check:fail
{
  helpers: { themeMenu: '{{ menu "applyTheme" "▸" "▾" }}' },
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '{{ template "themeMenu" }}' } },
  root: { v: ["trigger"] },
}
```

```error
helper "themeMenu" uses {{ menu }}, but a menu must live directly in a segment template — its identity is derived from the segment it sits in, which a shared helper does not have. Inline the {{ menu }} call into each segment that needs it.
```

### A segment placed twice under one id

A placement's `id` is what its menus' open state is keyed by, so two
placements of one segment need two ids — a bare `"trigger"` takes the
segment's name as its id:

```json5 check:fail
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '🎨 {{ menu "applyTheme" "▸" "▾" }}' } },
  root: { v: [ "trigger", { h: ["trigger"] } ] },
}
```

```error
root has 2 placements with the id "trigger"
```

Give the second its own id and each copy's menu opens on its own:

```json5 check:pass
{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { trigger: { template: '🎨 {{ menu "applyTheme" "▸" "▾" }}' } },
  root: { v: [ "trigger", { h: [{ seg: "trigger", id: "trigger2" }] } ] },
}
```

### Squatting a reserved namespace

```json5 check:fail
{
  variables: { "menus.mine": { kind: "state", key: "x", default: "" } },
}
```

```error
"menus.mine" is in the reserved "menus." namespace (synthesized by {{ menu }} helpers) — rename it
```

### A setting value the setting does not have

A `set` on a setting's key (`theme`, `style`, `effect`, `preset`, `endcaps`,
`variation`, `shade`, `harmonySpread`, `harmonyCount`, `harmonyRun`, `autoWrap`, `padding`, `menuTimeout`,
`nativeTransitions`, `juicedTransitions`, `tmuxTransitions`, `webTransitions`,
`candybar.startupAnimation`, `candybar.switchAnimation`,
`renderer`, `nativeSpeed`, `juicedSpeed`, `tmuxSpeed`, `webSpeed`) may only write members of
that setting's domain. Anything else would load, be admitted by the click
gate, and change nothing. The check covers a `to`, a `cycle`'s members, a
`from`'s options and a stepper's ends, and refuses an `int` cursor, which
writes whatever integer the template binds:

```json5 check:fail
{
  actions: { round: { set: "endcaps", to: "banana" } },
}
```

```error
actions.round.to: "banana" is outside the endcaps domain — a click would write it and nothing would change; endcaps takes one of
```

A `persist` of any globals field (under `globals`, a preset's globals or a
theme's default) is judged the way the loader judges the file the click would
write: each value it can write must be one that place accepts, so a rule is
accepted only where the file takes one (a theme or style rule in `globals`, not
a number or a theme's default). It is refused at the field that states the
value, with the loader's own reason:

```json5 check:fail
{
  actions: { wider: { persist: "padding", to: "99" } },
}
```

```error
actions.wider.to: persisting "99" would write a file the loader refuses — padding must be an integer between 1 and 16, got 99
```

A `style` action holding a name no style declares:

```json5 check:fail
{
  actions: { round: { set: "style", to: "capsule" } },
}
```

```error
actions.round.to: "capsule" is outside the style domain — a click would write it and nothing would change; style takes one of "none", "vivid", "muted", "dim", "bright", "inverted"
```

### A typo'd action or variable name

Every `{{ action }}`/`{{ menu }}`/`{{ picker }}`/`{{ carousel }}` reference and
every dotted variable read is resolved at load against the merged config —
through every helper the template calls, so a typo inside a helper is reported
at `helpers.<name>`:

```json5 check:fail
{
  segments: { trigger: { template: '{{ action "applyThmee" "🎨" }}' } },
  root: { v: ["trigger"] },
}
```

```error
template references unknown action "applyThmee"
```

```json5 check:fail
{
  segments: { trigger: { template: '{{ .curent_dir }}' } },
  root: { v: ["trigger"] },
}
```

```error
Template references unknown variable ".curent_dir"
```

### Two value sources on one `set`

```json5 check:fail
{
  actions: { broken: { set: "theme", to: "dracula", from: "themes" } },
}
```

```error
a set action declares exactly one value source: to, from, min, cycle, toggleMember, int — found: to, from
```

### A `do` member that takes its value from the template, listed after the first

Only the first member of a `do` is bound the region's display, so a later
member that writes a template-bound value would have nothing to write:

```json5 check:fail
{
  actions: {
    close: { set: 'panel', to: 'closed' },
    pickTheme: { set: 'theme', from: 'themes' },
    broken: { do: ['close', 'pickTheme'] },
  },
}
```

```error
actions.broken do: "pickTheme" takes its value from the template, so it can only be the first member
```

### A `do` listing another `do`

```json5 check:fail
{
  actions: {
    a: { set: 'x', to: '1' },
    b: { set: 'y', to: '1' },
    both: { do: ['a', 'b'] },
    broken: { do: ['both', 'a'] },
  },
}
```

```error
actions.broken do: "both" is itself a do action — list its members here instead
```

### Wrong display count on a cycle action

Three members need three displays (one per member) or exactly one static
display. A wrong count produces a `⚠` cell when the action draws:

```json5 check:fail
{
  actions: { cycleMode: { set: "work-mode", cycle: ["focus", "review", "debug"] } },
  segments: { chip: { template: '{{ action "cycleMode" "🎯 focus" "🔍 review" }}' } },
  root: { v: ["chip"] },
}
```

```error
segment "chip": error calling action: action "cycleMode" cycles 3 members; bind one display per member (3) or one static display, got 2
```

### An unclosed template action

```json5 check:fail
{
  segments: { trigger: { template: '{{ action "x" ' } },
  root: { v: ["trigger"] },
}
```

```error
Template parse error in segments.trigger.template: unclosed action
```

### Nested groups sharing a key

Siblings share a key (accordion); an ancestor and descendant never do — one
key cannot hold two open names:

```json5 check:fail
{
  segments: { info: { template: "hi" } },
  root: { v: [
    { kind: "group", name: "outer", label: "outer", key: "drawer", children: [
      { kind: "group", name: "inner", label: "inner", key: "drawer", children: ["info"] },
    ] },
  ] },
}
```

```error
group "inner" shares key "drawer" with its ancestor group "outer" — a shared key holds ONE open group, so an ancestor and a descendant cannot share one. Sibling accordions share a key; nested groups use distinct keys.
```

### A preset's globals selecting a preset

Which preset is active has exactly one authority. A preset's own `globals`
naming one would be a second:

```json5 check:fail
{
  presets: { roomy: { globals: { preset: "compact" } } },
}
```

```error
a preset cannot select a preset
```

### A `persist`/`reset` naming an undeclared segment

`segments.<name>.palette` must name a segment your config actually declares
— a typo (or a segment you haven't written yet) is a load error, not a
click-time surprise:

```json5 check:fail
{
  actions: { applyGhostPalette: { persist: "segments.ghost.palette", from: "themes" } },
  segments: { sidebar: { template: "sidebar" } },
}
```

```error
names segment "ghost" which is not declared
```

### A bounded stepper over a field that holds no integer

A palette is a NAME, not a number — `min`/`max`/`by` has no meaning here, nor
over any other field that holds no integer; use `to`, `from`, or `cycle` like
every other name-shaped target:

```json5 check:fail
{
  actions: { bumpSidebarPalette: { persist: "segments.sidebar.palette", min: 0, max: 5, by: 1 } },
  segments: { sidebar: { template: "sidebar" } },
}
```

```error
a stepper writes the integers from 0 to 5, and segments.sidebar.palette does not hold an integer — use "to", "from", or "cycle" instead
```

### `insertSegment` naming an undeclared segment

Same load-time check as `segments.<name>.palette`, one seam over. (A
`removeSegment` target and an `anchor` are placement ids, which the op itself
adds and removes, so the click checks them instead: a click naming an id the
bar no longer holds is refused and the file is left as it was.)

```json5 check:fail
{
  actions: { addGhost: { persist: "presets.compact.root", insertSegment: "ghost", anchor: "sidebar", relation: "after" } },
  segments: { sidebar: { template: "sidebar" } },
  presets: { compact: { root: "sidebar" } },
}
```

```error
insertSegment "ghost" is not a declared segment
```

### A value source other than `removeSegment`/`insertSegment`/`insertSegmentFrom` over a preset-root target

`presets.<name>.root` addresses a tree, not a scalar — `to`/`from`/`cycle`/
a bounded stepper have no meaning as a tree op:

```json5 check:fail
{
  actions: { bumpLayout: { persist: "presets.compact.root", min: 0, max: 1, by: 1 } },
  segments: { sidebar: { template: "sidebar" } },
  presets: { compact: { root: "sidebar" } },
}
```

```error
can only be paired with "removeSegment", "insertSegment", or "insertSegmentFrom"
```

## Before you report done

1. Draw the changed config and inspect the `⚠` diagnostics.
2. Try the changed preset and controls in a live session.
3. You declared **no** `menus.*`/`menupages.*`/`groups.*` names, no page cursors, no
   open-state vars — if a menu needed backing state, you let it synthesize.
4. Anything you could not express with `{{ menu }}`, a group, or a named
   action: read examples/demo-actions.json5 for the raw mechanism before
   inventing a new shape.
5. If you added a `persist` action, you paired it with a `reset` (the
   settings menu's convention — an undoable default is always undoable from the
   bar itself), and you verified it by clicking it and reading the diff:
   `git diff` (or a before/after copy) of the config file the session
   rendered shows exactly one value changed and nothing else touched, and
   the next render reflects it. The diff confirms that `persist` targeted
   the intended field. Watch out for the session-pick
   trap specifically: if you're ALSO testing the matching `set` action in
   the same session, that session's own pick will keep winning over the
   file's default (by design — see "persist / reset" above), which can look
   like the persist write silently failed when the diff says it didn't.
