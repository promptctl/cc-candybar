const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const [, , flag, initial] = process.argv;
assert.equal(flag, "--session-id");
assert.ok(initial);
assert.match(initial, /^[0-9a-f-]{36}$/);
assert.equal(process.env.CLAUDECODE, undefined);
assert.equal(process.env.CLAUDE_CODE_CHILD_SESSION, undefined);
assert.equal(process.env.CC_CANDYBAR_LAUNCH_ID, undefined);
assert.equal(process.env.COLUMNS, undefined);
assert.equal(process.env.LINES, undefined);
assert.ok(process.stdin.isTTY && process.stdout.isTTY);

const config = process.env.CLAUDE_CONFIG_DIR;
assert.ok(config);
const project = path.join(config, "projects", "fixture-project");
fs.mkdirSync(project, { recursive: true });
const records = path.join(config, "sessions");
fs.mkdirSync(records, { recursive: true });
const record = path.join(records, process.pid + ".json");
let id = initial;
function reportConversation() {
  fs.writeFileSync(record + ".new", JSON.stringify({
    pid: process.pid, procStart: "fixture lifetime", sessionId: id, kind: "interactive", entrypoint: "cli",
  }));
  fs.renameSync(record + ".new", record);
}
reportConversation();
const say = (text) => process.stdout.write(text + "\n");
const size = () => say(`Terminal size ${process.stdout.columns}x${process.stdout.rows}`);
process.on("SIGHUP", () => {
  const stopped = path.join(process.cwd(), "claude-stopped");
  fs.writeFileSync(stopped, String(process.pid));
  process.exit(0);
});
process.stdout.on("resize", size);
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
let line = "";
process.stdin.on("data", (data) => {
  for (const char of String(data)) {
    if (char === "\t" || char === "\x1b" || char === "\x03") {
      say("Key " + char.charCodeAt(0));
    } else if (char === "\r") {
      if (line === "exit fixture") process.exit(17);
      if (line === "/clear") {
        id = randomUUID();
        reportConversation();
        say("Conversation cleared");
        line = "";
        continue;
      }
      say("Claude received " + line);
      const timestamp = new Date().toISOString();
      const entry = (type, content, model) => JSON.stringify({
        type, timestamp, message: { content, model },
      }) + "\n";
      fs.appendFileSync(path.join(project, id + ".jsonl"), entry("user", line) +
        entry("assistant", [{ type: "tool_use", id: "read", name: id === initial ? "Read" : "Glob" }], "claude-sonnet-4-6") +
        entry("user", [{ type: "tool_result", tool_use_id: "read", content: "done" }]));
      line = "";
    } else {
      line += char;
    }
  }
});
say(`Claude fixture ${id} in ${process.cwd()}`);
size();
say("Type a prompt");
