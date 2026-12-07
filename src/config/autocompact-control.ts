// Claude Code's auto-compact window, read and moved from the bar
// (brandon-context-ceiling-xta.e3p): where Claude Code itself will summarize
// the context. Claude Code's `/autocompact` is the window's only writer, so
// each control types that command into the session; the daemon names the
// window − and + land on (autoCompactControls, src/segments/autocompact.ts),
// and ↺ hands the window back to `auto`.

import type { ActionDecl } from "./action.js";
import { SLASH_UNAVAILABLE } from "./lanes.js";
import { AUTOCOMPACT_WINDOWS } from "../segments/autocompact.js";
import { slashLine } from "../claude-input/slash-line.js";

// [LAW:locality-or-seam] Instanced under any name prefix, like the command
// tray: the bundled `autocompact` segment and the settings menu's
// `candybar.autocompact` are two instances of this one control. `formatCount`
// spells the window's token count from a template expression: the bundled
// instance calls the config's overridable `formatTokenCount` helper, the
// menu's inlines the rule (src/config/format-token-count.ts).
//
// `template` lays the window's readout and then what the instance draws after
// it, given the controls and the template expression saying why they cannot
// act ("" where they can): a menu says why beside them, and a bar may leave
// them out where they cannot act, to keep the width.
export function autocompactControl(
  prefix: string,
  formatCount: (n: string) => string,
): {
  readonly template: (
    after: (controls: string, unavailable: string) => string,
  ) => string;
  readonly bg: string;
  readonly when: string;
  readonly actions: Readonly<Record<string, ActionDecl>>;
} {
  // The window reads anywhere. Its controls are slash clicks, drawn without
  // a link where none can type (`unavailable`, src/render/action.ts), so the
  // verb's need is theirs.
  const controls =
    `{{ if gt .autocompact.lower 0 }} {{ action (printf "${prefix}%d" .autocompact.lower) "−" }}{{ end }}` +
    `{{ if gt .autocompact.higher 0 }} {{ action (printf "${prefix}%d" .autocompact.higher) "+" }}{{ end }}` +
    `{{ if gt .autocompact.window 0 }} {{ action "${prefix}auto" "↺" }}{{ end }}`;
  return {
    template: (after) =>
      '{{ if ne .autocompact.error "" }}⇲ ⚠ {{ .autocompact.error }}{{ else }}' +
      "⇲ {{ if eq .autocompact.window 0 }}auto{{ else }}" +
      `${formatCount(".autocompact.applied")}{{ end }}` +
      after(controls, `.${SLASH_UNAVAILABLE}`) +
      "{{ end }}",
    // [LAW:no-silent-failure] An unreadable settings file paints `error`.
    bg: '{{ if ne .autocompact.error "" }}{{ color "error" }}{{ else }}{{ tint }}{{ end }}',
    when: '{{ or (ge .autocompact.window 0) (ne .autocompact.error "") }}',
    // [LAW:one-source-of-truth] One action per window Claude Code accepts, so
    // the lines a click can type are exactly AUTOCOMPACT_WINDOWS; the template
    // picks one by name.
    actions: {
      [`${prefix}auto`]: { slash: slashLine("/autocompact auto") },
      ...Object.fromEntries(
        AUTOCOMPACT_WINDOWS.map((w) => [
          `${prefix}${w}`,
          { slash: slashLine(`/autocompact ${w}`) },
        ]),
      ),
    },
  };
}
