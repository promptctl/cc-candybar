import { packagedRuntime } from "../../helpers/packaged-runtime";
// Two Node processes contend for the same user's install. SIGKILL prevents
// the first one's finally block from running, as a crashed installer would.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withInstallClaim } from "../../../src/install/claim";
import { processProbe } from "../../helpers/host";

test("a live install excludes a second process, and its exit releases the claim", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-claim-"));
  const held = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import fs from "node:fs";
       import {processWorld} from "./src/host.ts";
       import {withInstallClaim} from "./src/install/claim.ts";
       withInstallClaim(process.argv[1], processWorld().probe, async () => {
         fs.writeSync(1, "holding");
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
       });`,
      dir,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = once(held, "close");
  const stderr: Buffer[] = [];
  held.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  try {
    const ready = await Promise.race([
      once(held.stdout, "data").then(([chunk]) => String(chunk)),
      exited.then(([code]) => {
        throw new Error(`holder exited ${code}: ${Buffer.concat(stderr)}`);
      }),
    ]);
    expect(ready).toBe("holding");
    const retry = () =>
      withInstallClaim(dir, processProbe, async () => "installed");
    await expect(retry()).rejects.toThrow(/Another install holds/);
    held.kill("SIGKILL");
    await exited;
    expect(await retry()).toBe("installed");
    expect(fs.readdirSync(dir)).toEqual([]);
  } finally {
    held.kill("SIGKILL");
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

// The child uses the public installer in a real temporary home. Only the
// platform commands are simulated; publication, settings reads, replacement
// directories, journal writes and SIGKILL all go through the OS.
test.each([
  ["old directory moved aside", "custom command"],
  ["registration", "custom command"],
  ["registration then external edit", "another program"],
  ["committed", "staged"],
])("a retry reconciles an installer killed at %s", (when, expected) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-retry-"));
  const home = path.join(root, "home");
  const checkout = path.join(root, "checkout");
  const entry = path.join(checkout, "dist", "index.mjs");
  const settings = path.join(home, ".claude", "settings.json");
  const child = `
    import fs from "node:fs";
    import path from "node:path";
    import { install } from "./src/install/index.ts";
    import { stagedClientOutput } from "./test/helpers/installer-probe.ts";
    import { processWorld } from "./src/host.ts";
    const [home,entry,when,force]=process.argv.slice(1);
    const die = () => process.kill(process.pid,"SIGKILL");
    const rename = fs.renameSync;
    fs.renameSync = (source,dest) => {
      rename(source,dest);
      if(when==="old directory moved aside" && path.basename(source)==="cc-extra" && dest.endsWith(".tmp")) die();
    };
    const append = fs.appendFileSync;
    fs.appendFileSync = (file,bytes,...rest) => {
      append(file,bytes,...rest);
      if(when==="committed" && JSON.parse(bytes).op==="commit") die();
    };
    const real = processWorld();
    await install(force === "force"? ["--force"]:[],entry,{
      host:{home,tmp:home,env:{}},
      claudeSettings:{managedDir:path.join(home,"managed"),userFile:path.join(home,".claude","settings.json")},
      antigravitySettings:path.join(home,".gemini","antigravity-cli","settings.json"),
      probe:real.probe,
      launcher:{async launch(opts){
        if(when.startsWith("registration") && opts.category==="install.lsregister") die();
        return {ok:true,exitCode:0,stdout:stagedClientOutput(opts),stderr:""};
      }}
    },"darwin");
  `;
  const invoke = (stop: string, force = "") =>
    spawnSync(
      process.execPath,
      [
        "--require",
        "./scripts/lib/version-stamp.cjs",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        child,
        home,
        entry,
        stop,
        force,
      ],
      { encoding: "utf8" },
    );
  try {
    for (const dir of ["src", "dist/cc-extra/src", "bin"])
      fs.mkdirSync(path.join(checkout, dir), { recursive: true });
    fs.mkdirSync(home);
    for (const [file, bytes] of Object.entries({
      "dist/index.mjs": "// initial release",
      "dist/cc-extra/src/bun-attach.js": "// launcher",
      "dist/cc-extra/bun-supervisor.cjs": "// supervisor",
      "dist/attach-preload.cjs": "// preload",
      "bin/cc-candybar": "#!/bin/sh",
      "bin/cc-candybar-url-handler-native": "forwarder",
    }))
      fs.writeFileSync(path.join(checkout, file), bytes);
    packagedRuntime(checkout);
    expect(invoke("initial").status).toBe(0);
    fs.writeFileSync(
      settings,
      JSON.stringify({
        statusLine: { type: "command", command: "custom command" },
      }),
    );
    fs.writeFileSync(entry, "// replacement release");
    packagedRuntime(checkout);
    expect(invoke(when, "force").signal).toBe("SIGKILL");
    const externallyEdited = when === "registration then external edit";
    if (externallyEdited)
      fs.writeFileSync(
        settings,
        JSON.stringify({ statusLine: { type: "command", command: expected } }),
      );
    const retried = invoke("retry");
    expect({ status: retried.status, error: retried.error?.message }).toEqual({
      status: 0,
      error: undefined,
    });
    expect(retried.stderr).toContain("recovered interrupted installation");
    const actual = JSON.parse(fs.readFileSync(settings, "utf8")).statusLine
      .command;
    if (expected === "staged")
      expect(actual).toContain("CCCandybar/bin/cc-candybar");
    else expect(actual).toBe(expected);
    const staged = path.join(
      home,
      "Library/Application Support/CCCandybar",
      "dist",
    );
    expect(fs.readFileSync(path.join(staged, "index.mjs"), "utf8")).toBe(
      "// replacement release",
    );
    expect(
      fs.readFileSync(path.join(staged, "cc-extra", "src", "bun-attach.js"), "utf8"),
    ).toBe("// launcher");
    const entries = fs.readdirSync(home, { recursive: true, encoding: "utf8" });
    const leftovers = entries.filter((name) =>
      /\.tmp$|\.cc-candybar-install/.test(name),
    );
    if (externallyEdited) {
      expect(leftovers).toHaveLength(1);
      const backup = path.join(home, leftovers[0]!);
      expect(retried.stderr).toContain(`previous contents kept at ${backup}`);
      expect(
        JSON.parse(fs.readFileSync(backup, "utf8")).statusLine.command,
      ).toBe("custom command");
    } else expect(leftovers).toEqual([]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test.each(["file", "link", "directory"] as const)(
  "recovery preserves an installer-created directory replaced by a %s",
  (replacement) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "install-directory-"));
    const dir = path.join(home, "parent");
    const keep = path.join(home, "other");
    const run = (script: string) =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
      import fs from "node:fs";
      import path from "node:path";
      import {changeInstallation} from "./src/install/changes.ts";
      import {processWorld} from "./src/host.ts";
      const [home,dir]=process.argv.slice(1);
      await changeInstallation({host:{home},probe:processWorld().probe},async changes=>{ ${script}; return async () => {}; });
    `,
          home,
          dir,
        ],
        { encoding: "utf8" },
      );
    try {
      expect(
        run(
          `changes.mkdir(path.join(dir,"child")); process.kill(process.pid,"SIGKILL");`,
        ).signal,
      ).toBe("SIGKILL");
      fs.renameSync(dir, path.join(home, "moved-by-user"));
      fs.mkdirSync(keep);
      switch (replacement) {
        case "file":
          fs.writeFileSync(dir, "the user's file");
          break;
        case "link":
          fs.symlinkSync(keep, dir);
          break;
        case "directory":
          fs.mkdirSync(dir);
          break;
      }
      const external = fs.lstatSync(dir, { bigint: true });
      const first = run("");
      expect(first.stderr).toContain(`${dir}: kept the current path`);
      expect(first.status).toBe(0);
      expect(run("").status).toBe(0);
      expect(fs.lstatSync(dir, { bigint: true }).ino).toBe(external.ino);
      expect(fs.existsSync(path.join(home, "moved-by-user", "child"))).toBe(
        true,
      );
      expect(
        fs.readdirSync(home).filter((name) => name.includes("install-v1")),
      ).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  },
);
