// Run on the SSH target itself. Optionally traverse a separate SSH client host.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { Terminal } = require("@xterm/headless");
const pty = require("node-pty");

const host = process.argv[2];
const push = process.argv[3] === "on";
if (!host || !["on", "off"].includes(process.argv[3]))
  throw Error("usage: node smoke.cjs <this-host> on|off [SSH-relay]");
const relay = process.argv[4];
const work = fs.mkdtempSync(path.join(os.tmpdir(), "candy-smoke-"));
const config = path.join(work, "config.json5");
fs.writeFileSync(
  config,
  JSON.stringify({
    globals: {
      experimentalStatusline: push,
      experimentalWindow: false,
      experimentalPane: false,
    },
  }),
);
const profile = path.join(work, ".zshrc");
fs.writeFileSync(profile, "# disposable SSH profile\n");
const install = (action) =>
  execFileSync(
    process.execPath,
    [path.join(__dirname, "install-zsh.cjs"), action],
    { env: { ...process.env, ZDOTDIR: work } },
  );
const original = fs.readFileSync(profile, "utf8");
install("install");
const configured = fs.readFileSync(profile, "utf8");
install("install");
assert.equal(fs.readFileSync(profile, "utf8"), configured);
const q = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const flags = [
  "-tt",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "ControlPath=none",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "BatchMode=yes",
];
// The real login shell gets the normal host PATH, with no prototype launcher on it.
const cleanPath = process.env.PATH.split(":")
  .filter((dir) => path.resolve(dir) !== path.join(__dirname, "host-bin"))
  .join(":");
const env = {
  PATH: cleanPath,
  TERM: "xterm-256color",
  TMPDIR: work,
  ZDOTDIR: work,
  CC_CANDYBAR_CONFIG: config,
};
const assignments = Object.entries(env)
  .map(([k, v]) => k + "=" + q(v))
  .join(" ");
const command =
  "cd " +
  q(process.cwd()) +
  " && exec env -u TMUX " +
  assignments +
  " /bin/zsh -ic 'exec claude'";
const remote = relay
  ? ["ssh", ...flags, host, command].map(q).join(" ")
  : command;
const log =
  process.env.CANDY_TEST_LOG ||
  path.join(os.homedir(), ".local/state/cc-candybar/daemon.log");
const start = fs.statSync(log).size;
const ssh = pty.spawn("ssh", [...flags, relay || host, remote], {
  cols: 100,
  rows: 32,
  name: "xterm-256color",
  env: { ...process.env, TERM: "xterm-256color" },
});
const term = new Terminal({ cols: 100, rows: 32, allowProposedApi: true });
term.loadAddon(new (require("@xterm/addon-unicode11").Unicode11Addon)());
term.unicode.activeVersion = "11";
let ended = false;
ssh.onData((d) => term.write(d));
ssh.onExit(() => (ended = true));
term.onData((d) => {
  if (!ended) ssh.write(d);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(read, description, limit = 15000) {
  for (let elapsed = 0; elapsed < limit; elapsed += 100) {
    const v = read();
    if (v) return v;
    await sleep(100);
  }
  throw Error(
    "Timed out waiting for " +
      description +
      "\n" +
      screen().split("\n").filter(Boolean).slice(-10).join("\n"),
  );
}
const line = (y) => term.buffer.active.getLine(term.buffer.active.baseY + y);
const screen = () =>
  Array.from(
    { length: term.rows },
    (_, y) => line(y)?.translateToString(true) || "",
  ).join("\n");
function candy() {
  for (let y = 0; y < term.rows; y++)
    for (let x = 0; x < term.cols; x++) {
      const c = line(y)?.getCell(x);
      if (c?.getChars() === "🍫" && c.isItalic() && c.isFgPalette())
        return { x: x + 1, y: y + 1 };
    }
}
const mouse = (b, x, y, end = false) =>
  ssh.write("\x1b[<" + b + ";" + x + ";" + y + (end ? "m" : "M"));
function click(x, y) {
  mouse(0, x, y);
  mouse(0, x, y, true);
}
function sessionId() {
  const folder = fs.readdirSync(work).find((n) => n.startsWith("candy-click-"));
  if (!folder) return;
  const entry = path.join(work, folder, "menu");
  if (!fs.existsSync(entry)) return;
  return decodeURIComponent(fs.readFileSync(entry, "utf8")).match(
    /ring-state\/([0-9a-f-]{36})\//,
  )?.[1];
}
function clicks(id) {
  const fd = fs.openSync(log, "r");
  try {
    const chunk = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - start));
    fs.readSync(fd, chunk, 0, chunk.length, start);
    return chunk
      .toString()
      .split("\n")
      .filter(
        (l) =>
          l.includes("click req=") &&
          l.includes("candybar.menu.toggle") &&
          l.includes("sid=" + id) &&
          l.includes("outcome=ok"),
      ).length;
  } finally {
    fs.closeSync(fd);
  }
}
(async () => {
  try {
    const before = await until(candy, "the tagged native 🍫");
    const id = await until(sessionId, "the real session ID");
    assert.notEqual(term.modes.mouseTrackingMode, "none");
    ssh.write("candy-input-check");
    await until(
      () => screen().includes("candy-input-check"),
      "typed text in Claude",
    );
    ssh.write("\x15");
    term.resize(48, 32);
    ssh.resize(48, 32);
    const after = await until(() => {
      const c = candy();
      return c && c.y !== before.y && c;
    }, "the wrapped statusline to move");
    click(after.x + 2, after.y);
    mouse(0, after.x, after.y);
    mouse(32, after.x + 3, after.y);
    mouse(0, after.x + 3, after.y, true);
    await sleep(550);
    assert.equal(clicks(id), 0);
    const current = candy();
    assert.ok(current);
    click(current.x + 1, current.y);
    await until(
      () =>
        screen().includes("saves & presets") && screen().includes("arrange"),
      "the real Candybar menu",
    );
    await sleep(650);
    assert.equal(clicks(id), 1);
    console.log(
      JSON.stringify({
        push,
        command: "claude",
        session: id,
        initial: before,
        resized: after,
        neighborAndDrag: 0,
        menuClicks: 1,
        menuVisible: true,
      }),
    );
  } finally {
    if (!ended) {
      ssh.write("\x15");
      ssh.write("/exit");
      await sleep(250);
      ssh.write("\r");
      for (let i = 0; i < 35 && !ended; i++) await sleep(100);
      if (!ended) ssh.kill();
    }
    install("remove");
    assert.equal(fs.readFileSync(profile, "utf8"), original);
    fs.rmSync(work, { recursive: true, force: true });
    term.dispose();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
