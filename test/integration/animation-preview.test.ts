import { clickOf, linksOf } from "../../src/click/read";
import { admitClick } from "../../src/click/wire";
import { placementSeedOf } from "../../src/config/layout-ops";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { textOf } from "../../src/render/frame";
import { PACKAGE_VERSION } from "../../src/version";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  handIn,
  openedSession,
  rendererOf,
  snapshotOf,
} from "../helpers/main-renderer";
import { done, dueFrame, followFeed } from "../helpers/renderer-turns";
import { SESSION } from "../helpers/session-rig";

test("Debug plays the fitted Juiced bar repeatedly, starting on delivery and scaling only the preview", async () => {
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
  // Honor the feed cadence. Skipping a second adds a real lag warning
  // to the fitted labels, changing the inputs we are trying to replay.
  async function advance(ticks: number) {
    for (let i = 1; i < ticks; i++) await frame(0.04);
    return frame(0.04);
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
  const plain = textOf(bar);
  expect(plain).toContain("Cranberry");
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
  const open = async () => {
    await click("🍫");
    await click("⁈");
    expect(textOf(bar)).toContain(`Candybar v${PACKAGE_VERSION}`);
    expect(textOf(bar)).toContain("juiced statusline");
    await click("Debug");
    expect(textOf(bar)).toContain("need WebKit");
    expect(textOf(bar)).not.toContain("Shatter");
  };
  await open();
  await click("Scramble", false);
  const rejected = textOf(bar);
  expect(rejected).not.toMatch(/Cranberry|⁈|Debug/);
  const first = await frame(0.06);
  expect(textOf(first)).toBe(rejected);
  const halfway = textOf(await advance(10));
  expect(halfway).not.toBe(plain);
  bar = await settle();
  expect(textOf(bar)).toBe(plain);

  // Identical input and seed, sampled at the same animation instant.
  for (const [speed, delay] of [
    ["½×", 2],
    ["¼×", 4],
  ] as const) {
    await open();
    await click(speed);
    await click("Replay last");
    expect(textOf(bar)).toBe(rejected);
    expect(textOf(await advance(10 * delay))).toBe(halfway);
    bar = await settle();
    expect(textOf(bar)).toBe(plain);
  }
  await open();
  await click("Type In");
  expect(textOf(bar)).toMatch(/[█▓▒░]/);
  // An external switch can take the bar away between two samples.
  // Returning to Juiced must not resume the abandoned animation.
  for (const renderer of ["native", "juiced"]) {
    answered(
      await handIn(r, {
        kind: "config",
        origin: context.requested,
        config: snapshotOf(source(renderer)),
      }),
    );
  }
  expect(textOf(await frame(0.04))).toBe(plain);
});
