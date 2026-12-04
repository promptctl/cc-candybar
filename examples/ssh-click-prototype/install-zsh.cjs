// Install only when explicitly invoked. ZDOTDIR allows an isolated test profile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const rc = path.join(process.env.ZDOTDIR || os.homedir(), ".zshrc");
const bin = path.join(__dirname, "host-bin").replaceAll("'", "'\\''");
const marker = "# >>> Candybar SSH clicks (prototype) >>>";
const block = [
  marker,
  'if [[ -n "$SSH_TTY" && -z "$TMUX" ]]; then',
  "  [[ $path[1] == '" + bin + "' ]] || path=('" + bin + '\' "\${path[@]}")',
  "fi",
  "# <<< Candybar SSH clicks (prototype) <<<",
  "",
].join("\n");
const old = fs.existsSync(rc) ? fs.readFileSync(rc, "utf8") : "";
const action = process.argv[2];
if (!["install", "remove"].includes(action))
  throw Error("usage: node install-zsh.cjs install|remove");
if (old.includes(marker) && !old.includes(block))
  throw Error("Found a modified Candybar entry in " + rc);
if (action === "install") {
  fs.accessSync(
    path.join(__dirname, ".stage/attach-preload.cjs"),
    fs.constants.R_OK,
  );
  if (!old.includes(block))
    fs.appendFileSync(rc, (old && !old.endsWith("\n") ? "\n" : "") + block, {
      mode: 0o600,
    });
} else if (old.includes(block)) fs.writeFileSync(rc, old.replace(block, ""));
console.log(rc);
