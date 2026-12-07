// A registry and an npm CLI in one file, for the release script's test. The
// registry is FAKE_NPM_STATE, a JSON list of the `name@version`s it serves;
// every command npm was asked to run is appended to FAKE_NPM_LOG as one JSON
// line, with what a publish would have shipped read from the manifest in its
// working directory at that moment.
import fs from "node:fs";
import path from "node:path";

/** @param {string} message @returns {never} */
function refuse(message) {
  process.stderr.write(`fake npm: ${message}\n`);
  process.exit(2);
}

/** @param {string} name */
const env = (name) => process.env[name] ?? refuse(`${name} is not set`);

const statePath = env("FAKE_NPM_STATE");
const logPath = env("FAKE_NPM_LOG");
const [command, ...args] = process.argv.slice(2);
/** @returns {string[]} */
const served = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
/** @param {object} entry */
const record = (entry) =>
  fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);

if (command === "view") {
  const spec = args[0] ?? refuse("view names no package");
  if (served().includes(spec)) {
    process.stdout.write(`${spec.slice(spec.lastIndexOf("@") + 1)}\n`);
    process.exit(0);
  }
  process.stderr.write("npm error code E404\n");
  process.exit(1);
}
if (command === "run") {
  record({ command, args });
  process.exit(0);
}
if (command === "publish") {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
  );
  record({ command, args, manifest });
  fs.writeFileSync(
    statePath,
    JSON.stringify([...served(), `${manifest.name}@${manifest.version}`]),
  );
  process.exit(0);
}
refuse(`no such command ${command}`);
