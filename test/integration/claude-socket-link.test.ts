// [LAW:behavior-not-structure] The link a Claude Code session's cc-candybar
// plugin reaches the daemon by: placed under the HOME the session reported,
// pointing at the daemon's socket, and a connection through it reaches the
// daemon.

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { socketOf } from "../../plugin/hooks/observation";
import { socketLink } from "../../src/daemon/claude-socket-link";

describe("the plugin's socket link", () => {
  let dir: string;
  let home: string;
  let socket: string;
  let lines: string[];
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "csl-")));
    home = path.join(dir, "home");
    socket = path.join(dir, "s");
    fs.mkdirSync(home);
    lines = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const link = (): SocketLinkOf => socketLink(socket, (_l, m) => lines.push(m));
  type SocketLinkOf = ReturnType<typeof socketLink>;
  const linked = () => socketOf({ socket: undefined, home })!;

  it("points the session's HOME at the daemon's socket, and a connection through it arrives", async () => {
    const server = net.createServer((c) => c.end("here"));
    await new Promise<void>((r) => server.listen(socket, r));
    try {
      link().place({ HOME: home });
      expect(fs.readlinkSync(linked())).toBe(socket);
      const answer = await new Promise<string>((resolve, reject) => {
        let text = "";
        net
          .connect(linked())
          .on("data", (d) => (text += d))
          .on("end", () => resolve(text))
          .on("error", reject);
      });
      expect(answer).toBe("here");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("replaces a link that points elsewhere, and leaves a right one alone", () => {
    fs.mkdirSync(path.dirname(linked()));
    fs.symlinkSync("/elsewhere", linked());
    link().place({ HOME: home });
    expect(fs.readlinkSync(linked())).toBe(socket);
    expect(lines).toEqual([`claude socket link ${linked()} -> ${socket}`]);
    link().place({ HOME: home });
    expect(lines).toHaveLength(1);
  });

  it("places nothing for a session that names its daemon's socket, or has no absolute HOME", () => {
    const placing = link();
    placing.place({ HOME: home, CC_CANDYBAR_SOCKET: "/some/socket" });
    placing.place({ HOME: "relative/home" });
    placing.place({});
    expect(fs.existsSync(path.dirname(linked()))).toBe(false);
  });

  it("says why it placed no link where a socket path cannot reach", () => {
    const deep = path.join(home, "d".repeat(120));
    link().place({ HOME: deep });
    expect(lines).toEqual([
      expect.stringContaining("past 103 bytes"),
    ]);
  });

  it("says once why the link's place holds something else, and places it once that is gone", () => {
    fs.mkdirSync(path.dirname(linked()));
    fs.writeFileSync(linked(), "a file");
    const placing = link();
    placing.place({ HOME: home });
    placing.place({ HOME: home });
    expect(lines).toEqual([expect.stringContaining("not placed")]);
    expect(fs.readFileSync(linked(), "utf8")).toBe("a file");
    fs.rmSync(linked());
    placing.place({ HOME: home });
    expect(fs.readlinkSync(linked())).toBe(socket);
    expect(fs.readdirSync(path.dirname(linked()))).toEqual(["socket"]);
  });
});
