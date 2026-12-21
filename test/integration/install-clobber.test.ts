import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { __test__ } from "../../src/install";
import { PLATFORM_PACKAGES } from "../../src/install/platforms";
import type { StatusLineCheck } from "../../src/install/record";
import { shellWord } from "../../src/shell-word";
import {
  antigravityInstallTarget,
  claudeInstallTarget,
} from "../../src/install/targets";

const { planSettings, resolveRenderEntry, installMessage } = __test__;

// Every temp dir is registered here and removed once after the whole file, so
// tests stay free to create as many as they need without leaking into /tmp.
const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function mkTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

// A realistic staged path — the space in "Application Support" exercises the
// quoting the real darwin path needs.
const BIN = "/Users/x/Library/Application Support/CCCandybar/bin/cc-candybar";

// The plan is pure over the text it is handed: the file is only named.
const FILE = "/Users/u/.claude/settings.json";

const CLAUDE = claudeInstallTarget({ userFile: FILE, managedDir: "/no/managed" });

// What the install would write over `text`, or what it keeps.
function plan(text: string | null, force = false, bin = BIN, target = CLAUDE) {
  return planSettings(target, text, bin, force).change;
}

function written(text: string | null, force = false, bin = BIN, target = CLAUDE): string {
  const change = plan(text, force, bin, target);
  if (change.kind !== "set") throw new Error(`kept ${change.setting}`);
  return change.text;
}

const settingsWith = (command: string, rest: object = {}) =>
  JSON.stringify({ ...rest, statusLine: { type: "command", command } });

describe("the statusLine command install writes", () => {
  test("is the staged entry alone, quoted where its path needs it", () => {
    expect(plan(null)).toMatchObject({ kind: "set", command: shellWord(BIN) });
    expect(shellWord(BIN)).toContain("'");
    expect(JSON.parse(written(null))).toEqual({
      statusLine: { type: "command", command: shellWord(BIN) },
    });
  });

  test.each([
    ["no file", null],
    ["an empty object", "{}"],
    ["settings with no statusLine", JSON.stringify({ someOtherKey: true })],
    ["a statusLine with no command", JSON.stringify({ statusLine: {} })],
    ["a blank command", settingsWith(" ")],
  ])("%s gets the statusLine written", (_, text) => {
    expect(JSON.parse(written(text)).statusLine).toEqual({
      type: "command",
      command: shellWord(BIN),
    });
  });

  test.each(["\u2028", "\u2029"])(
    "keeps a literal separator inside a JSON string when publishing a new key",
    (separator) => {
      const note = `hello${separator}world`;
      const text = `{"note":${JSON.stringify(note)},\n"statusLine":{}\n}`;
      expect(JSON.parse(written(text))).toEqual({
        note,
        statusLine: { type: "command", command: shellWord(BIN) },
      });
    },
  );

  test("a re-install over the command it wrote changes nothing", () => {
    const text = settingsWith(shellWord(BIN));
    expect(written(text)).toBe(text);
  });

  test("the legacy pnpm-dlx command is recognized as ours and upgraded", () => {
    expect(
      JSON.parse(
        written(settingsWith("pnpm dlx @promptctl/cc-candybar@1.17.5")),
      ).statusLine.command,
    ).toBe(shellWord(BIN));
  });

  test("a single-quoted path an older quoter wrote is recognized as ours", () => {
    const bin = "/opt/c++@x/cc-candybar";
    expect(
      JSON.parse(written(settingsWith(`'${bin}'`), false, bin)).statusLine
        .command,
    ).toBe(bin);
  });

  // A command the install did not write is the user's, even one that runs the
  // staged entry with flags of their own after it.
  test.each([
    [
      "the legacy command with arguments",
      "pnpm dlx @promptctl/cc-candybar@1.17.5 --style=x",
    ],
    [
      "a legacy command with a shell suffix",
      "pnpm dlx @promptctl/cc-candybar@1.17.5|custom",
    ],
    ["another program", "/usr/local/bin/my-custom-renderer --theme=nord"],
    ["the entry with words after it", `${shellWord(BIN)} --style=minimal`],
    ["a path that only begins with the entry's", `${BIN}-backup --mine`],
  ])("%s is kept, and replaced only with --force", (_, command) => {
    expect(plan(settingsWith(command))).toEqual({
      kind: "kept",
      setting: "the custom statusline command",
    });
    expect(JSON.parse(written(settingsWith(command), true)).statusLine).toEqual(
      { type: "command", command: shellWord(BIN) },
    );
  });

  test("a re-install keeps every other statusLine key and every other byte", () => {
    const legacy = "pnpm dlx @promptctl/cc-candybar@1.17.5";
    const before = `{
    "env": { "A": "1" },
    "statusLine": {
        "type": "command",
        "command": ${JSON.stringify(legacy)},
        "refreshInterval": 1,
        "padding": 2
    }
}
`;
    expect(written(before)).toBe(
      before.replace(JSON.stringify(legacy), JSON.stringify(shellWord(BIN))),
    );
  });
});

// Antigravity CLI reads a boolean statusLine as its own statusline switched on
// or off.
describe("the statusLine install writes for Antigravity CLI", () => {
  const AGY_FILE = "/Users/u/.gemini/antigravity-cli/settings.json";
  const AGY = antigravityInstallTarget(AGY_FILE);

  test("a statusline switched on with true gets the command", () => {
    expect(JSON.parse(written(`{ "statusLine": true }`, false, BIN, AGY))).toEqual({
      statusLine: { type: "command", command: shellWord(BIN) },
    });
  });

  test("a statusline switched off with false is the person's: kept, and replaced only with --force", () => {
    expect(plan(`{ "statusLine": false }`, false, BIN, AGY)).toEqual({
      kind: "kept",
      setting: "the statusline switched off (statusLine: false)",
    });
    expect(JSON.parse(written(`{ "statusLine": false }`, true, BIN, AGY))).toEqual({
      statusLine: { type: "command", command: shellWord(BIN) },
    });
  });

  test("Claude Code reads no boolean statusLine, so it is refused there", () => {
    expect(() => plan(`{ "statusLine": false }`)).toThrow(
      "statusLine is false, not an object",
    );
  });
});

// [LAW:no-silent-failure] A settings file the install cannot read as Claude
// Code's is refused naming the file and what is wrong, with --force or not.
describe("a settings file that is not the shape install reads", () => {
  test.each([
    [
      "a statusLine of null",
      `{ "statusLine": null }`,
      "statusLine is null, not an object",
    ],
    [
      "a statusLine that is a string",
      `{ "statusLine": "cc-candybar" }`,
      `statusLine is "cc-candybar", not an object`,
    ],
    [
      "a statusLine that is a list",
      `{ "statusLine": [] }`,
      "statusLine is [], not an object",
    ],
    [
      "a command that is not a string",
      `{ "statusLine": { "command": 7 } }`,
      "statusLine.command is 7, not a string",
    ],
    ["a document that is not an object", "[1]", "not a JSON object"],
    ["an existing blank document", "  \n", "cannot read"],
    ["text that is not JSON", "{ statusLine: 1 }", "cannot read"],
  ])("%s is refused", (_, text, why) => {
    for (const force of [false, true]) {
      expect(() => plan(text, force)).toThrow(`cannot read ${FILE}`);
      expect(() => plan(text, force)).toThrow(why);
    }
  });

  test("a key written twice, which JSON reads as its last, is refused naming the file", () => {
    expect(() =>
      plan(
        `{ "statusLine": { "command": "a" }, "statusLine": { "command": "b" } }`,
      ),
    ).toThrow(new RegExp(`cannot edit ${FILE}: .*statusLine`));
  });
});

describe("installMessage", () => {
  const claude = (check: StatusLineCheck) => ({
    checks: [{ target: CLAUDE, check }],
    feederFailures: [],
  });
  const statusLine = {
    kind: "command",
    command: shellWord(BIN),
    from: FILE,
    env: {},
  } as const;
  const verified = { kind: "verified", bundle: "/b", statusLine } as const;

  test("names the selected runtime and the settings file", () => {
    expect(installMessage(claude(verified))).toContain(verified.bundle + "\n");
    expect(installMessage(claude(verified))).toContain(FILE);
    expect(installMessage(claude(verified))).toMatch(
      /Installation complete\.\n$/,
    );
  });

  test("identifies a command that bypasses the installed runtime", () => {
    const message = installMessage(claude({
      kind: "mismatch",
      installed: "/installed",
      statusLine,
      runs: "/other",
    }));
    expect(message).toContain(statusLine.command);
    expect(message).toContain(FILE);
    expect(message).toContain("/other");
    expect(message).toContain("/installed");
    expect(message).not.toContain("Installation complete.");
  });

  test("reports an inconclusive probe with the reason and a recovery step", () => {
    const message = installMessage(claude({
      kind: "unanswered",
      statusLine,
      why: "timed out",
    }));
    expect(message).toContain("timed out");
    expect(message).toContain("run install again");
    expect(message).not.toContain("Installation complete.");
  });
});

describe("resolveRenderEntry", () => {
  const shim = Buffer.from("#!/usr/bin/env node\n");
  const native = Buffer.from([0xcf, 0xfa, 0xed, 0xfe]);
  function fixture() {
    const root = mkTmpDir("ccb-render-entry-");
    const bundle = path.join(root, "dist", "index.mjs");
    const built = path.join(root, "bin", "cc-candybar-native");
    fs.mkdirSync(path.dirname(bundle));
    fs.mkdirSync(path.dirname(built));
    fs.writeFileSync(bundle, "// fixture");
    fs.writeFileSync(path.join(root, "bin", "cc-candybar"), shim);
    return {
      root,
      built,
      resolve: (platform: string) =>
        resolveRenderEntry(bundle, platform, path.join(root, "staged")),
    };
  }

  test.each(Object.entries(PLATFORM_PACKAGES))(
    "%s uses the client shipped in %s",
    (platform, pkgName) => {
      const { root, resolve } = fixture();
      const bin = path.join(root, "node_modules", pkgName, "bin");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, "cc-candybar"), native, { mode: 0o755 });
      expect(resolve(platform).bytes).toEqual(native);
    },
  );

  test.each([
    [
      "darwin-arm64",
      "native client unavailable from optional package @promptctl/cc-candybar-darwin-arm64",
    ],
    ["freebsd-x64", "no prebuilt client published for freebsd-x64"],
  ])("%s explains its Node.js fallback", (platform, reason) => {
    const { resolve } = fixture();
    expect(resolve(platform)).toEqual({
      bytes: shim,
      description: `Node.js (${reason})`,
    });
  });

  test.each([
    [
      "a directory",
      (file: string) => fs.mkdirSync(file),
      /regular client file/,
    ],
    [
      "a non-executable file",
      (file: string) => fs.writeFileSync(file, native, { mode: 0o644 }),
      /executable|EACCES/,
    ],
    [
      "a broken link",
      (file: string) => fs.symlinkSync(file + ".missing", file),
      /ENOENT/,
    ],
    ["a link loop", (file: string) => fs.symlinkSync(file, file), /ELOOP/],
    [
      "a truncated file",
      (file: string) => fs.writeFileSync(file, "#", { mode: 0o755 }),
      /truncated/,
    ],
  ] as const)("reports %s at the checkout client path", (_, arrange, why) => {
    const { root, built, resolve } = fixture();
    fs.mkdirSync(path.join(root, "src"));
    arrange(built);
    expect(() => resolve("darwin-arm64")).toThrow(why);
    expect(() => resolve("darwin-arm64")).toThrow(built);
  });

  test("an error looking up the checkout build is reported at that path", () => {
    const { root, built, resolve } = fixture();
    fs.mkdirSync(path.join(root, "src"));
    const bin = path.dirname(built);
    fs.renameSync(bin, bin + ".original");
    fs.symlinkSync(bin, bin);
    expect(() => resolve("darwin-arm64")).toThrow(/ELOOP/);
    expect(() => resolve("darwin-arm64")).toThrow(built);
  });

  test("a missing Node.js client names the file needed for fallback", () => {
    const { root, resolve } = fixture();
    const client = path.join(root, "bin", "cc-candybar");
    fs.unlinkSync(client);
    expect(() => resolve("darwin-arm64")).toThrow(client);
  });
});
