// [LAW:verifiable-goals] A `globals.style` or `globals.effect` rule whose result
// names no member, measured where a person meets it: the daemon's own request
// handling and the bar's diagnostics.
//
// Both floors change nothing (`none` is the identity style and the still bar),
// so a bar that fell to one looks exactly like a bar whose rule chose it. The
// effect rule's good branch names `none` for that reason: the two sessions'
// bars read the same, and the ⚠ is the only thing that tells the miss from the
// choice.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { DIAGNOSTIC_LEVELS } from "../../../src/render/diagnostics";
import { textOf } from "../../../src/render/frame";
import { render } from "../../helpers/daemon-e2e";
import { indicatorOf, readDiagnostics } from "../../helpers/diagnostics-viewer";
import { backgroundsOf } from "../../helpers/frame";
import { startDaemon } from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

jest.setTimeout(30_000);

// Each rule branches on the session id, which the daemon carries per render, so
// one daemon reaches every branch by being asked for another session.
const GOOD_SESSION = "rule-good";
const MISSES = [
  {
    session: "style-rule-bad",
    path: "globals.style",
    produced: "no-such-style",
    drawn: "S=none E=none",
  },
  {
    session: "effect-rule-bad",
    path: "globals.effect",
    produced: "no-such-effect",
    drawn: "S=muted E=none",
  },
] as const;
const [STYLE_MISS, EFFECT_MISS] = MISSES;

function configFor(env: NodeJS.ProcessEnv): void {
  const configDir = path.join(env.XDG_CONFIG_HOME!, "cc-candybar");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    path.join(configDir, "config.json5"),
    JSON.stringify({
      globals: {
        style: `{{ if eq .session.id "${STYLE_MISS.session}" }}${STYLE_MISS.produced}{{ else }}muted{{ end }}`,
        effect: `{{ if eq .session.id "${EFFECT_MISS.session}" }}${EFFECT_MISS.produced}{{ else }}none{{ end }}`,
      },
      segments: {
        label: {
          template: "S={{ .style.effective }} E={{ .effect.effective }}",
          bg: "surface",
          fg: "foreground",
        },
      },
      root: { h: ["label"] },
    }),
  );
}

describe("globals.style and globals.effect as rules, through the daemon", () => {
  test("a result naming a member draws it with no ⚠; one naming nothing draws the floor under an amber ⚠ naming the rule and the name", async () => {
    const { env } = prepareIsolatedDaemonEnv("cc-candybar-slot-rule-e2e");
    configFor(env);
    const projectDir = mkdtempSync(
      path.join(os.tmpdir(), "cc-candybar-slot-rule-project-"),
    );

    const daemon = startDaemon(env);
    try {
      // Both rules name a member: the bar wears them and has nothing to say,
      // in the frame that met them and in the one after.
      await render(daemon, GOOD_SESSION, projectDir);
      const good = await render(daemon, GOOD_SESSION, projectDir);
      expect(textOf(good)).toContain("S=muted E=none");
      expect(indicatorOf(good)).toBeNull();

      for (const miss of MISSES) {
        // The bar is still drawn, at the slot's floor.
        const met = await render(daemon, miss.session, projectDir);
        expect(textOf(met)).toContain(miss.drawn);
        // The reason is on the bar from the frame after the one that met it.
        const after = await render(daemon, miss.session, projectDir);
        expect(textOf(after)).toContain(miss.drawn);
        expect(indicatorOf(after)).toBe("⚠ 1");
        expect(backgroundsOf(after)).toContain(
          DIAGNOSTIC_LEVELS.warning.colors.bg,
        );
        expect(backgroundsOf(after)).not.toContain(
          DIAGNOSTIC_LEVELS.error.colors.bg,
        );
        const pages = await readDiagnostics(
          daemon,
          miss.session,
          projectDir,
          after,
        );
        expect(pages.map(({ text }) => text)).toEqual([
          expect.stringContaining(
            `${miss.path} rendered "none": "${miss.produced}" names no`,
          ),
        ]);
      }
    } finally {
      await daemon.stop();
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
