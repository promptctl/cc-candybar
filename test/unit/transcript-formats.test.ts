// The parse worker finds a transcript's dialect by its id in a table of its
// own, so the worker bundle holds the dialects and nothing else of the agents.
// Every registered agent's dialect must be the one that table names.
import { REGISTERED_AGENTS } from "../../src/agents/registry";
import { transcriptFormatOf } from "../../src/agents/transcript-formats";

describe("the parse worker's dialect table", () => {
  test.each(REGISTERED_AGENTS.map((agent) => [agent.id, agent] as const))(
    "reads %s's transcripts in the dialect its definition names",
    (_, agent) => {
      expect(transcriptFormatOf(agent.transcripts.format.id)).toBe(
        agent.transcripts.format,
      );
    },
  );
});
