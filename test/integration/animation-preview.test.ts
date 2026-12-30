import { clickOf, linksOf } from "../../src/click/read";
import { admitClick } from "../../src/click/wire";
import { placementSeedOf } from "../../src/config/layout-ops";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { textOf, type Frame } from "../../src/render/frame";
import { AnimationPreviews } from "../../src/renderer/animation-previews";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import { instantOf, tickFromMilliseconds } from "../../src/utils/instant";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  handIn,
  openedSession,
  rendererOf,
} from "../helpers/main-renderer";
import { done, dueFrame, followFeed } from "../helpers/renderer-turns";
import { SESSION } from "../helpers/session-rig";

test("a late WebKit impact receipt preserves the glyph preview that replaced it", () => {
  const previews = new AnimationPreviews();
  const rows: Frame = {
    rows: [
      { kind: "menu", runs: [{ text: "Animation" }] },
      { kind: "bar", runs: [{ text: "Cranberry" }] },
    ],
    depth: "none",
    motion: "still",
    pending: [],
    nextChange: Infinity,
  };
  const fit = (ms: number) =>
    previews.draw(SESSION, rows, "webkit", true, {
      at: instantOf(new Date(ms)),
      tick: tickFromMilliseconds(ms),
    });
  const play = (id: string) =>
    previews.play(SESSION, { target: "debug", id, speed: null });

  play("shatter");
  const outgoing = fit(0);
  expect(outgoing?.window).toMatchObject({ kind: "impact", barRows: [1] });
  expect(fit(10)?.window).toEqual(outgoing?.window);

  play("typeIn");
  outgoing?.accept?.();
  const incoming = fit(20);
  expect(incoming?.window).toMatchObject({ kind: "glyph" });
  expect(incoming?.window?.sequence).not.toBe(outgoing?.window?.sequence);
  expect(incoming?.frame.rows[1]).not.toEqual(rows.rows[1]);
  incoming?.accept?.();
  expect(fit(40)?.window).toEqual(incoming?.window);

  play("shatter");
  const replay = fit(60)?.window;
  expect(replay).toMatchObject({ kind: "impact", id: "shatter", barRows: [1] });
  expect(replay?.sequence).not.toBe(outgoing?.window?.sequence);
});

test("Look previews the startup animation on the fitted Juiced bar", async () => {
  const r = rendererOf();
  const source = (renderer: string) =>
    JSON.stringify({
      globals: { renderer, effect: "none" },
      segments: {
        name: { template: "Cranberry" },
        branch: { template: "animation-preview" },
      },
      root: { h: ["name", "branch"] },
    });
  const { context } = await openedSession(r, source("juiced"), {
    session: SESSION,
  });
  answered(await followFeed(r));
  const publish = publishingFrames(TEST_SIGNER);
  let elapsed = 0;
  async function frame(seconds = 0, accept = true) {
    elapsed += seconds;
    const offer = await dueFrame(r, elapsed);
    const shown = publish(offer.bar, {
      renderer: DEFAULT_RENDERER_NAME,
      session: SESSION,
    });
    answered(await done(r, { session: SESSION, id: offer.receipt }, accept));
    return shown;
  }
  async function settle() {
    const deadline = elapsed + 6;
    let current;
    do {
      current = await frame(0.04);
    } while (current.motion === "moves" && elapsed < deadline);
    expect(current.motion).not.toBe("moves");
    return current;
  }
  let bar = await frame();
  const body = (out: typeof bar) =>
    textOf({ ...out, rows: out.rows.filter((row) => row.kind === "bar") });
  expect(body(bar)).toContain("Cranberry");
  async function click(label: string, accept = true) {
    const target = linksOf(bar).find((l) => l.text.includes(label));
    if (!target) throw Error(`No "${label}" on ${textOf(bar)}`);
    const { verb, value } = clickOf(target.url);
    const result = answered(
      await handIn(r, {
        kind: "click",
        click: admitClick(verb, value, TEST_SIGNER).click,
        context: heardContextOf(context),
        placementSeed: placementSeedOf("animation-preview"),
      }),
    );
    expect(result.stored.map((write) => write.store)).not.toContain(
      "session-config",
    );
    bar = await frame(0.04, accept);
  }
  await click("🍫");
  await click("look");
  await click("startup");
  const previews = linksOf(bar).filter((link) =>
    link.text.includes("▶ Preview"),
  );
  expect(previews.map((link) => link.text.trim())).toEqual(["▶ Preview"]);
  await click("▶ Preview");
  expect(body(bar)).not.toMatch(/Cranberry|[█▓▒░]/u);
  expect(bar.motion).toBe("moves");
  bar = await settle();
  expect(body(bar)).toContain("Cranberry");
});
