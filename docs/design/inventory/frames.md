# Rendered text: the frame and link minting

An inventory read from the code. Verify a claim against the code before building on it. Decisions live in the design docs, which override anything here.

## The frame

A draw produces a frame: rows of styled runs in the colours drawn at its depth (`src/render/frame.ts`). A bar exists as this structure, and every byte of a draw is encoded from it there.

- A run's colours are the ones drawn at the frame's depth, not the ones a config asked for, in one spelling each (a hex for a drawn truecolor colour, else `color(n)`). So a frame is drawn for one depth and is not depth-independent.
- At depth `none` a run has no look and keeps its link.
- A run's link is a drawn link (`src/render/drawn-link.ts`), and the host turns drawn links into published hrefs.

## Link minting

**Built from `effectsUrl` (`src/click/wire.ts`):**
- `src/render/drawn-link.ts`: the drawn link of an effect, a `run`, or a repository answer.
- `src/render/action.ts`: `renderAction`.
- `src/render/menu.ts`: the trigger.
- `src/render/disclosure-close.ts`: `disclosureCloseFragment`.
- `src/render/picker.ts` and `src/render/carousel.ts`: their options, steps and close controls.
- `src/render/diagnostics.ts`: `copyLink` and `viewerLink`.
- `src/config/repo-question.ts`: the repository question.
- `src/renderer/lane-handoff.ts`: the handoff line.

**Not built from it:**
- `scripts/bench/suites/click.ts`: the click bench's link, a direct one whose verb no renderer knows, ending with the tail the main renderer draws.
- Config-authored links through `{{ link url text }}`. Sources: `.git.prUrl` in `src/config/default-dsl-config.ts`, `.git.repoUrl` in `src/config/quick-actions.ts`, and `examples/demo-actions.json5`, which writes literal `cc-candybar://open-vscode/...` links.

**Readers of the scheme:** `parseHandlerUrl` and `isBarLink` in `src/click/read.ts` and `src/click/wire.ts`. The wire still accepts direct `cc-candybar://<verb>/…` URLs, so a reader must take both forms.

**Link tails** (`src/click/link-tail.ts`): a renderer ends each bar link it draws with its daemon's id, the session and the daemon's link token, and the host checks that tail on each click before handing the link to the session's renderer, which reads the rest.
