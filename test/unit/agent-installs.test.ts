// Install keeps its own row for each registered agent, in the order their
// statuslines are asked, so an agent added to the registry with no row here
// would never be configured or verified by install, and say nothing.
import { REGISTERED_AGENTS } from "../../src/agents/registry";
import { AGENT_INSTALLS } from "../../src/install/targets";

test("install says what it does for every registered agent, once each", () => {
  const rows = AGENT_INSTALLS.map(([agent]) => agent.id);
  expect([...rows].sort()).toEqual(REGISTERED_AGENTS.map((agent) => agent.id).sort());
  expect(new Set(rows).size).toBe(rows.length);
});
