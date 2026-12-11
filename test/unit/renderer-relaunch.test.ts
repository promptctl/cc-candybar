import {
  attachRendererFields,
  effectsUrl,
  VERB_ATTACH_RENDERER,
} from "../../src/click/wire";
import { parseClick } from "../../src/daemon/click-reading";
import { relaunchArgs } from "../../src/daemon/claude-relaunch";
import { publishLink } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TEST_SIGNER } from "../helpers/link-signer";

const session = sessionIdOf("recorded-session");
const issuer = { session, renderer: DEFAULT_RENDERER_NAME };

test("only a drawn restart for this session and exact process authorizes the host action", () => {
  const target = { kind: "attach-renderer" as const, session, pid: "1234" };
  expect(
    parseClick(publishLink(target, TEST_SIGNER, issuer), TEST_SIGNER),
  ).toMatchObject({
    kind: "link",
    source: issuer,
    relaunchPid: 1234,
    click: {
      session,
      steps: [
        {
          kind: "state-writes",
          writes: [{ verb: "set-state", args: ["renderer", "juiced"] }],
        },
      ],
    },
  });
  const proof = TEST_SIGNER.sign(attachRendererFields(session, "1234"));
  const attach = {
    verb: VERB_ATTACH_RENDERER,
    args: [session, "1234", proof],
  } as const;
  const preference = {
    verb: "set-state",
    args: [session, "renderer", "juiced"],
  } as const;
  for (const effects of [
    [{ ...attach, args: [session, "5678", proof] }],
    [preference],
    [attach, preference],
  ]) {
    const admission = parseClick(
      TEST_SIGNER.signLink(effectsUrl(effects), issuer),
      TEST_SIGNER,
    );
    expect(admission).not.toHaveProperty("relaunchPid");
  }
});

test("resume preserves exact option values without replaying a prompt or forking the saved conversation", () => {
  const config = "config with spaces and $(printf literal).json";
  expect(
    relaunchArgs([
      "claude",
      "--model=sonnet",
      "--settings",
      config,
      "--fork-session",
      "--resume",
      "old",
      "--",
      "old prompt",
    ]),
  ).toEqual({
    kind: "args",
    args: ["--model=sonnet", "--settings", config],
  });
  for (const flag of [
    "--unknown",
    "--no-session-persistence",
    "--worktree",
    "--settings",
  ])
    expect(relaunchArgs(["claude", flag]).kind).toBe("refused");
});
