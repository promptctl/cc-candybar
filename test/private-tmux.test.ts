import { once } from "node:events";
import net from "node:net";

import { tmuxServer } from "./helpers/private-tmux";
import { atTestEnd, testDir } from "./helpers/test-end";

describe("a test-owned tmux server", () => {
  test("a start after its kill begins a new server, however long the old one takes to end", async () => {
    const server = tmuxServer(testDir("ccb-private-tmux-"), {
      cols: 80,
      rows: 24,
    });
    // A server told to end waits for its last client to go, so a client
    // still connected holds the old server, its socket open, for as long as
    // the test keeps it.
    const client = net.connect(server.socket);
    atTestEnd("the client holding the old server", () => client.destroy());
    await once(client, "connect");
    const replaced = server.kill().then(() => server.start());
    // The client goes only once whatever the kill let run at once has run.
    await new Promise((resolve) => setImmediate(resolve));
    client.destroy();
    await replaced;
    expect(
      Number(server.run("display-message", "-p", "-t", "bar", "#{pid}").trim()),
    ).not.toBe(server.server);
  });
});
