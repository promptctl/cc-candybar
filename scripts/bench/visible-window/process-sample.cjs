// Loaded only by the benchmark's private host and its renderer. A pipe's
// actual byte counter includes every response, including non-frame turns.
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");
const output = process.env.CANDYBAR_BENCH_DIR;
const role = process.argv
  .slice(2)
  .find((arg) => arg === "daemon" || arg === "renderer");
if (role && output) {
  const file = join(output, role + "-" + process.pid + ".jsonl");
  const events = [];
  for (const channel of [
    "cc-candybar.renderer.turn",
    "cc-candybar.renderer.write",
  ]) {
    require("node:diagnostics_channel").subscribe(channel, (detail) => {
      events.push({
        ms: Number(process.hrtime.bigint()) / 1e6,
        channel,
        detail,
      });
    });
  }
  const record = () =>
    appendFileSync(
      file,
      JSON.stringify({
        ms: Number(process.hrtime.bigint()) / 1e6,
        cpu: process.cpuUsage(),
        rss: process.memoryUsage.rss(),
        events: events.splice(0),
        bytesWritten: process.stdout.bytesWritten,
      }) + "\n",
    );
  process.once("exit", record);
  record();
  setInterval(record, 500).unref();
}
