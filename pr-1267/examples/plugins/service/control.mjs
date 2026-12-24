// Candybar runs this file in the plugin directory. Evidence appears in the
// terminal running serve.mjs, even if the HTTP listener failed to start.
import { readFileSync } from "node:fs";
import { connect } from "node:net";

const { socket } = JSON.parse(readFileSync(new URL("service.json", import.meta.url), "utf8"));
if (!socket) throw new Error("Run node plugins/service/serve.mjs first.");
const name = process.argv[2];
if (!name) throw new Error("Expected an Afterglow action name.");
const client = connect(socket);
client.setEncoding("utf8");
client.on("error", (error) => {
  console.error("Could not reach Afterglow. Start serve.mjs.", error.message);
  process.exitCode = 1;
});
client.on("data", (error) => {
  console.error(error);
  process.exitCode = 1;
});
client.end(name);
