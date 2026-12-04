// Stage a private copy so each prototype uses the checkout's matching B launcher.
const fs = require("node:fs");
const path = require("node:path");
const dest = path.join(__dirname, ".stage");
const dist = path.join(__dirname, "../../dist");
fs.mkdirSync(dest, { recursive: true });
fs.cpSync(path.join(dist, "cc-extra"), path.join(dest, "cc-extra"), {
  recursive: true,
});
fs.copyFileSync(
  path.join(dist, "attach-preload.cjs"),
  path.join(dest, "attach-preload.cjs"),
);
fs.appendFileSync(
  path.join(dest, "cc-extra/src/statusline-push.js"),
  "\n" + fs.readFileSync(path.join(__dirname, "mark-frame.cjs"), "utf8"),
);
if (process.platform === "darwin") {
  const helper = path.join(
    __dirname,
    "node_modules/node-pty/prebuilds",
    process.platform + "-" + process.arch,
    "spawn-helper",
  );
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
}
