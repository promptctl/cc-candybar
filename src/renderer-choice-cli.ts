import {
  describeFailure,
  requestOutcome,
  type ClientWorld,
} from "./daemon/client-transport.js";
import type { CliPlan } from "./cli-plan.js";
import { parseSessionId } from "./daemon/foundations/session-id.js";
import { parseLane } from "./config/lanes.js";

export async function rendererChoicePlan(
  world: ClientWorld,
  args: readonly string[],
): Promise<CliPlan> {
  const [sessionId, choice] = args;
  const session = parseSessionId(sessionId);
  if (
    !session.ok ||
    args.length > 2 ||
    (choice !== undefined && choice !== "native" && !parseLane(choice))
  ) {
    return {
      code: 2,
      stdout: "",
      stderr:
        "usage: cc-candybar renderer-choice SESSION [native|statusline|pane|window]\n",
    };
  }
  const result = await requestOutcome(
    world,
    () => ({ kind: "renderer-choice", sessionId: session.id, choice }),
    { connectMs: 200, budgetMs: 5000 },
    (response) =>
      "output" in response && typeof response.output === "string"
        ? response.output
        : undefined,
  );
  return result.kind === "ok"
    ? { code: 0, stdout: result.value + "\n", stderr: "" }
    : {
        code: 1,
        stdout: "",
        stderr: "renderer-choice: " + describeFailure(result) + "\n",
      };
}
