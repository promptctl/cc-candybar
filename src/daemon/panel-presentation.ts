import type { RendererName } from "./foundations/renderer-name.js";
import { sessionIdOf } from "./foundations/session-id.js";
import type { PanelHandoffs } from "./panel-handoff.js";
import type { PanelPorts } from "./webkit-channel.js";
import type { WindowFollowers } from "./window-followers.js";

// What one renderer's panel reports does to its session's presentation.
// [LAW:single-enforcer] The display binding keeps one live attachment per
// session, and a channel drops what an attachment reports once it is no
// longer live, so every report here is the session's own panel's, whichever
// renderer owns the panel by now: a switch ends, and moves the owner, before
// its panel detaches. Only a switch asks whose panel it was.
export function panelPresentation(
  renderer: RendererName,
  handoffs: Pick<PanelHandoffs, "lost" | "arrive">,
  followers: Pick<WindowFollowers, "reset" | "geometry" | "visible">,
): Pick<PanelPorts, "reset" | "geometry"> {
  return {
    // An attachment began or ended: what the session's panel measured and
    // presented no longer stands.
    reset(id) {
      const session = sessionIdOf(id);
      handoffs.lost(session, renderer);
      followers.reset(session);
    },
    geometry(event) {
      const session = sessionIdOf(event.session);
      // A cold panel reports hidden while it locates its first viewer, and
      // a returning one reports hidden until it is ready: native keeps
      // covered between itself and its page. A visible panel that stops
      // presenting is lost; one waiting for its viewer is not.
      if (
        event.kind === "panelState" &&
        (event.state === "unavailable" ||
          (event.state !== "ready" && followers.visible(session)))
      )
        handoffs.lost(session, renderer);
      followers.geometry(session, event);
      if (event.kind === "panelState" && event.state === "ready")
        handoffs.arrive(session);
    },
  };
}
