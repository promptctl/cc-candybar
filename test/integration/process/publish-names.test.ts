// [LAW:verifiable-goals] The release script as CI runs it, against a copy of
// the packages it publishes and an npm whose registry the case holds
// (test/fixtures/fake-npm/npm), so what each publish would ship is read from
// the manifest npm saw at that moment.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

jest.setTimeout(30_000);

const VERSION = "9.9.9";
const MAIN = "@promptctl/cc-candybar";
const PLATFORMS = Object.keys(
  JSON.parse(fs.readFileSync("npm/platforms.json", "utf8")) as Record<
    string,
    string
  >,
);
const platformName = (p: string) => `@promptctl/cc-candybar-${p}`;

interface NpmCall {
  command: string;
  args: string[];
  manifest?: {
    name: string;
    version: string;
    bin: Record<string, string>;
    optionalDependencies: Record<string, string>;
  };
}

interface Release {
  root: string;
  statePath: string;
  logPath: string;
}

// The tree publish.mjs reads, as the tagged checkout holds it after
// stage-native.ts: the main manifest, and each platform package around its
// binary.
function releaseTree(bin: Record<string, string>, served: string[]): Release {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-publish-"));
  fs.mkdirSync(path.join(root, "scripts"));
  for (const f of ["publish.mjs", "npm-registry.mjs"]) {
    fs.copyFileSync(path.join("scripts", f), path.join(root, "scripts", f));
  }
  fs.mkdirSync(path.join(root, "npm"));
  fs.copyFileSync("npm/platforms.json", path.join(root, "npm/platforms.json"));
  for (const p of PLATFORMS) {
    const dir = path.join(root, "npm", `cc-candybar-${p}`);
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin", "cc-candybar"), "");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: platformName(p), version: "0.0.0-PLACEHOLDER" }),
    );
  }
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: MAIN, version: VERSION, type: "module", bin }),
  );
  const statePath = path.join(root, "registry.json");
  fs.writeFileSync(statePath, JSON.stringify(served));
  return { root, statePath, logPath: path.join(root, "npm-calls.jsonl") };
}

async function publish(release: Release): Promise<{ calls: NpmCall[] }> {
  const npmDir = path.resolve("test/fixtures/fake-npm");
  await promisify(execFile)(
    process.execPath,
    [path.join(release.root, "scripts/publish.mjs"), `v${VERSION}`],
    {
      cwd: release.root,
      env: {
        ...process.env,
        PATH: npmDir + path.delimiter + process.env.PATH,
        FAKE_NPM_STATE: release.statePath,
        FAKE_NPM_LOG: release.logPath,
      },
      timeout: 20_000,
    },
  );
  return { calls: callsOf(release) };
}

const callsOf = (release: Release): NpmCall[] =>
  fs.existsSync(release.logPath)
    ? fs
        .readFileSync(release.logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as NpmCall)
    : [];

const published = (calls: NpmCall[]) =>
  calls.filter((c) => c.command === "publish").map((c) => c.manifest!.name);

const releases: Release[] = [];
afterEach(() => {
  for (const r of releases.splice(0)) {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});
const made = (r: Release) => (releases.push(r), r);

const BOTH = { "cc-candybar": "./bin/cc-candybar", cndy: "./bin/cc-candybar" };

test("a release publishes the main package and then the same build as cndy", async () => {
  const { calls } = await publish(made(releaseTree(BOTH, [])));

  expect(published(calls)).toEqual([
    ...PLATFORMS.map(platformName),
    MAIN,
    "cndy",
  ]);
  const manifests = calls.filter((c) => c.command === "publish");
  const main = manifests.find((c) => c.manifest!.name === MAIN)!.manifest!;
  const short = manifests.find((c) => c.manifest!.name === "cndy")!.manifest!;
  expect(short).toEqual({ ...main, name: "cndy" });
  expect(main.optionalDependencies).toEqual(
    Object.fromEntries(PLATFORMS.map((p) => [platformName(p), VERSION])),
  );
  // The checks run once, before anything goes out, and no publish reruns them.
  expect(calls[0]).toEqual({ command: "run", args: ["prepublishOnly"] });
  expect(calls.filter((c) => c.command === "run")).toHaveLength(1);
  for (const c of manifests) expect(c.args).toContain("--ignore-scripts");
});

test("a rerun after the short name failed publishes only the short name", async () => {
  const served = [
    ...PLATFORMS.map((p) => `${platformName(p)}@${VERSION}`),
    `${MAIN}@${VERSION}`,
  ];
  const { calls } = await publish(made(releaseTree(BOTH, served)));

  expect(published(calls)).toEqual(["cndy"]);
});

test("a manifest whose bin cannot run as cndy publishes nothing", async () => {
  const release = made(releaseTree({ "cc-candybar": "./bin/cc-candybar" }, []));

  await expect(publish(release)).rejects.toMatchObject({
    stderr: expect.stringContaining('"cndy"'),
  });
  expect(published(callsOf(release))).toEqual([]);
});
