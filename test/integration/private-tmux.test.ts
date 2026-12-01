import { once } from "node:events";
import net from "node:net";

import { tmuxServer } from "../helpers/private-tmux";
import { atTestEnd, eventually, testDir } from "../helpers/test-end";

describe("a test-owned tmux server", () => {
  test("a kill settles only once the old server has ended, however long a client holds it", async () => {
    const old = tmuxServer(testDir("ccb-private-tmux-"), {
      cols: 80,
      rows: 24,
    });
    // A server told to end waits for its last client to go, so a client
    // still connected holds the old server, its socket open, for as long as
    // the test keeps it.
    const client = net.connect(old.socket);
    atTestEnd("the client holding the old server", () => client.destroy());
    await once(client, "connect");

    const killed = old.kill();
    let settled = false;
    // Read only for whether the kill has settled: its failure is the one
    // awaited below.
    killed.then(
      () => (settled = true),
      () => undefined,
    );
    await eventually(
      () => old.state() === "ending",
      "the held server to be ending",
    );
    expect(settled).toBe(false);

    client.destroy();
    const server = (await killed).start();
    expect(server.server).not.toBe(old.server);
    expect(server.state()).toBe("answered");
  });
});
