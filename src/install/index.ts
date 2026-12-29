import {
  rendererAssetOf,
  rendererAssetName,
  RUNTIME_MANIFEST,
  manifestOf,
  obsoleteRendererFiles,
  type RendererAsset,
} from "./renderer-asset.js";
import { OWNER_CONTEXT, whyFailed } from "../proc/launcher.js";
import {
  ATTACH_DIR,
  ATTACH_PRELOAD,
  attachPreloadOf,
  attachLauncherOf,
  bunSupervisorOf,
} from "../attach-launcher.js";
import { canonical, regularFileWith } from "../path-search.js";
import { attachBundleOf, sourceCheckoutOf } from "../daemon/build-currency.js";
import { candybarCommandIn, packageRootOf } from "../package-layout.js";
import { stageShellCommands } from "./shell-commands.js";
import fs from "node:fs";
import path from "node:path";
import { stageWindow } from "./window-runtime.js";
import {
  checkOwnedPrivateDir,
  hostBundlePath,
  locations,
  remoteSocketDir,
} from "../daemon/paths";
import { hostBundleRecordText } from "../daemon/host-bundle.js";
import type { Host, World } from "../host";
import { tryClickViaDaemon } from "../daemon/client";
import type { BusyPhase, FailureOutcome } from "../daemon/client-transport";
import type { PermanentOutcome } from "../daemon/foundations/protocol";
import { APP_NAME, URL_SCHEME } from "../click/wire";
import { PACKAGE_VERSION } from "../version";
import { readClaudeSettingsText } from "../claude-settings-read";
import {
  feederInstallsFor,
  installTargetsFor,
  planSettings,
  absentFrom,
  type FeederInstall,
  type InstallTarget,
} from "./targets";
import {
  assessCurrency,
  currencyReport,
  fetchLatestVersion,
  PACKAGE_NAME,
  REGISTRY_URL,
} from "./currency";
import {
  checkoutPackageClient,
  platformPackageFile,
  machinePlatform,
} from "./platforms";
import {
  checkStatusLines,
  statusLineReport,
  verificationFailed,
  verifyStagedClient,
  type ConfiguredTarget,
  type TargetCheck,
} from "./record";
import { readTextIfPresent } from "../utils/regular-text";
import {
  changeInstallation,
  type Finish,
  type InstallChanges,
} from "./changes";
import type { InstallWorld, RecordWorld } from "./world";

export type { InstallWorld } from "./world";

const BUNDLE_ID = "com.cccandybar.url-handler";
// The forwarder binary's name in a darwin platform package's `bin/`, as
// .github/workflows/release.yml stages it.
const FORWARDER_BIN = "cc-candybar-url-handler";

function appBundlePath(host: Host): string {
  return path.join(host.home, "Applications", `${APP_NAME}.app`);
}

function ensureMacOS(platform: NodeJS.Platform): void {
  if (platform !== "darwin") {
    throw new Error(
      `URL handler installation requires macOS (found platform: ${platform}).`,
    );
  }
}

// [LAW:one-source-of-truth] Package managers can prune their stores and a
// checkout can switch branches. Neither owns the runtime serving a user.
function supportDir(host: Host, platform: NodeJS.Platform): string {
  return platform === "darwin"
    ? path.join(host.home, "Library", "Application Support", "CCCandybar")
    : path.join(locations(host).dataHome, "cc-candybar");
}

const stagedDistPath = (dir: string): string =>
  path.join(dir, "dist", "index.mjs");

// [LAW:one-source-of-truth] Saved commands follow upgrades. A development
// socket or named renderer can still use its checkout's preload.
export function stableAttachPreload(
  runningBundle: string,
  host: Host,
  platform: NodeJS.Platform,
): string {
  const installed = stagedDistPath(supportDir(host, platform));
  return attachPreloadOf(
    host.env.CC_CANDYBAR_SOCKET || host.env.CC_CANDYBAR_NAME
      ? attachBundleOf(runningBundle, installed)
      : installed,
  );
}

// [LAW:one-source-of-truth] Where the forwarder's executable sits inside the
// app bundle install assembles, kept beside the writer.
export function forwarderExecutable(app: string): string {
  return path.join(app, "Contents", "MacOS", APP_NAME);
}

// The forwarder binary: a checkout's own build (`just install-url-handler`),
// or the one the darwin platform package ships, by the running bundle's
// provenance (sourceCheckoutOf). [LAW:no-silent-failure] Neither present is an error
// naming the path and how to make it exist; no applet is built in its place.
function resolveForwarder(
  sourceDist: string,
  platform: NodeJS.Platform,
  host: Host,
): string {
  const checkout = sourceCheckoutOf(sourceDist);
  if (checkout !== null) {
    const built = path.join(checkout, "bin", "cc-candybar-url-handler-native");
    if (!fs.existsSync(built)) {
      throw new Error(
        `install: the URL handler app is not built at ${built}. Run \`just install-url-handler\` in the checkout.`,
      );
    }
    return built;
  }
  // A re-install from the fixed runtime has no package tree beside it.
  // Its matching forwarder is the binary previously staged in the app.
  const staged = stagedDistPath(supportDir(host, platform));
  if (
    fs.existsSync(staged) &&
    fs.realpathSync(sourceDist) === fs.realpathSync(staged)
  ) {
    const executable = forwarderExecutable(appBundlePath(host));
    if (fs.existsSync(executable)) return executable;
    throw new Error(
      `install: no installed forwarder at ${executable}. Reinstall from the package.`,
    );
  }
  const shipped = platformPackageFile(
    sourceDist,
    `bin/${FORWARDER_BIN}`,
    machinePlatform(platform),
  );
  switch (shipped.kind) {
    case "found":
      return shipped.path;
    case "no-package":
      throw new Error(
        `install: no URL handler app ships for ${shipped.platform}; the scheme is macOS-only.`,
      );
    case "missing":
      throw new Error(
        `install: the URL handler app was not found in ${shipped.pkgName} (bin/${FORWARDER_BIN}). The optional platform package is missing or older than this release: reinstall the package.`,
      );
  }
}

interface RenderEntry {
  readonly bytes: Buffer;
  readonly description: string;
}

// [LAW:one-source-of-truth] Identify the captured bytes that will be staged.
// A concurrent checkout build can replace the source path after this read.
function readRenderEntry(
  file: string,
  detail: string,
  expected?: "Native" | "Node.js",
): RenderEntry {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile())
      throw new Error(`install: expected a regular client file at ${file}`);
    const bytes = fs.readFileSync(fd);
    if (bytes.length < 2)
      throw new Error(`install: truncated statusline client at ${file}`);
    const kind = bytes.toString("latin1", 0, 2) === "#!" ? "Node.js" : "Native";
    if (expected !== undefined && expected !== kind)
      throw new Error(`install: expected the ${expected} client at ${file}`);
    if (kind === "Native") fs.accessSync(file, fs.constants.X_OK);
    return { bytes, description: `${kind} ${detail}` };
  } finally {
    fs.closeSync(fd);
  }
}

function resolveRenderEntry(
  sourceDist: string,
  platform: string,
  stagingDir: string,
): RenderEntry {
  const bundle = fs.realpathSync(sourceDist);
  const root = packageRootOf(bundle);
  const adjacent = candybarCommandIn(root);
  // A reinstall inherits the client beside this exact runtime, even if npm
  // can resolve an unrelated platform package higher in its directory tree.
  if (root === canonical(stagingDir))
    return readRenderEntry(adjacent, "(existing staged runtime)");

  const checkout = sourceCheckoutOf(bundle);
  if (checkout !== null) {
    const built = path.join(checkout, "bin", "cc-candybar-native");
    // Only absence permits the fallback. A broken link or a filesystem error
    // at the checkout's build path must retain its own diagnostic.
    if (fs.lstatSync(built, { throwIfNoEntry: false }) !== undefined)
      return readRenderEntry(built, "(source checkout)", "Native");
    const packaged = checkoutPackageClient(checkout, platform, PACKAGE_VERSION);
    if (packaged !== undefined)
      return readRenderEntry(
        packaged,
        `(platform package for ${platform})`,
        "Native",
      );
    return readRenderEntry(
      adjacent,
      "(no native build in this checkout). Run just install-rust to build it.",
      "Node.js",
    );
  }
  const shipped = platformPackageFile(bundle, "bin/cc-candybar", platform);
  if (shipped.kind === "found")
    return readRenderEntry(
      shipped.path,
      `(platform package for ${platform})`,
      "Native",
    );
  const reason =
    shipped.kind === "missing"
      ? `(native client unavailable from optional package ${shipped.pkgName})`
      : `(no prebuilt client published for ${platform})`;
  return readRenderEntry(adjacent, reason, "Node.js");
}

// A file staged by a copy of its bytes and mode. The bytes are read before
// anything is replaced, so staging from the staged runtime itself copies each
// file onto a fresh one.
function stageFile(
  changes: InstallChanges,
  source: string,
  dest: string,
  mode = fs.statSync(source).mode & 0o777,
): void {
  changes.replaceFile(dest, fs.readFileSync(source), mode);
}

export interface StagedRuntime {
  binPath: string;
  distPath: string;
}

// The package's runtime files, found before anything is staged, so a package
// missing one fails with nothing changed.
interface RuntimeSources {
  readonly renderer: RendererAsset;
  readonly dist: string;
  readonly entry: RenderEntry;
  readonly attach: string;
  readonly preload: string;
}

function runtimeSources(
  sourceDist: string,
  platform: NodeJS.Platform,
  stagingDir: string,
): RuntimeSources {
  if (!fs.existsSync(sourceDist)) {
    throw new Error(
      `install: bundled dist not found at ${sourceDist}. Reinstall the package.`,
    );
  }

  const entry = resolveRenderEntry(
    sourceDist,
    machinePlatform(platform),
    stagingDir,
  );

  const attach = path.join(path.dirname(sourceDist), ATTACH_DIR);
  const launcher = attachLauncherOf(sourceDist);
  if (!regularFileWith(launcher, fs.constants.R_OK)) {
    throw new Error(
      `install: the attach launcher was not found at ${launcher}. Reinstall the package.`,
    );
  }

  const supervisor = bunSupervisorOf(sourceDist);
  if (!regularFileWith(supervisor, fs.constants.R_OK)) {
    throw new Error(
      `install: could not read the Bun supervisor at ${supervisor}. Reinstall the package.`,
    );
  }
  const preload = path.join(path.dirname(sourceDist), ATTACH_PRELOAD);
  if (!fs.existsSync(preload)) {
    throw new Error(
      `install: the attach preload was not found at ${preload}. Reinstall the package.`,
    );
  }
  return {
    dist: sourceDist,
    renderer: rendererAssetOf(path.dirname(sourceDist), sourceDist),
    entry,
    attach,
    preload,
  };
}

function stageRenderer(
  changes: InstallChanges,
  dist: string,
  asset: RendererAsset,
): void {
  const name = rendererAssetName(asset.digest);
  const manifest = path.join(dist, RUNTIME_MANIFEST);
  const previous = manifestOf(readTextIfPresent(manifest) ?? "")?.renderer;
  changes.replaceFile(path.join(dist, name), asset.bytes, 0o644);
  changes.replaceFile(manifest, asset.manifest, 0o644);
  for (const file of obsoleteRendererFiles(
    fs.readdirSync(dist),
    previous,
    asset.digest,
  ))
    changes.remove(path.join(dist, file));
}

// Stage the full runtime at the stable path: dist/index.mjs (daemon + CLI
// bundle), dist/cc-extra (the attach launcher), dist/attach-preload.cjs (its
// one-variable start) and bin/cc-candybar (render
// entry) as adjacent files. Adjacency IS
// the contract — every entry flavor locates the bundle via ../dist/index.mjs.
// `dir` is where it is staged — the user's stable path (`supportDir`), or a
// test's own.
async function stageRuntime(
  sources: RuntimeSources,
  dir: string,
  platform: NodeJS.Platform,
  changes: InstallChanges,
  launcher: InstallWorld["launcher"],
  home: string,
): Promise<Finish<StagedRuntime>> {
  const distPath = stagedDistPath(dir);
  const binPath = candybarCommandIn(dir);
  changes.mkdir(path.dirname(distPath));
  changes.mkdir(path.dirname(binPath));
  stageRenderer(changes, path.dirname(distPath), sources.renderer);
  changes.replaceFile(
    distPath,
    sources.renderer.cli,
    fs.statSync(sources.dist).mode & 0o777,
  );
  if (platform === "darwin")
    await stageWindow(sources.dist, dir, changes, launcher);
  // A directory staged whole, so no file of an older launcher outlives it.
  await changes.replaceDir(
    path.join(path.dirname(distPath), ATTACH_DIR),
    async (staging) => fs.cpSync(sources.attach, staging, { recursive: true }),
  );
  stageFile(
    changes,
    sources.preload,
    path.join(path.dirname(distPath), ATTACH_PRELOAD),
  );
  // A fresh inode in one rename, as the deploy script's stageExecutable
  // publishes it too: Darwin can keep the old inode's signature while an
  // earlier exec still has it mapped.
  changes.replaceFile(binPath, sources.entry.bytes, 0o755);

  // The pre-1.21 layout kept a second copy of the bundle as url-handler.mjs;
  // dist/index.mjs is the one staged bundle now. Remove the stale copy so it
  // can't drift. [LAW:one-source-of-truth]
  changes.remove(path.join(dir, "url-handler.mjs"));

  changes.report(
    `Installed runtime  ${dir}\n` +
      `Statusline client  ${sources.entry.description}\n`,
  );
  return async () => {
    await verifyStagedClient(binPath, distPath, home, launcher);
    return { binPath, distPath };
  };
}

// The runtime staged on its own, as one change that stands or is put back.
async function runStageRuntime(
  sourceDist: string,
  dir: string,
  platform: NodeJS.Platform,
  { launcher, probe }: Pick<InstallWorld, "launcher" | "probe">,
): Promise<StagedRuntime> {
  const sources = runtimeSources(sourceDist, platform, dir);
  const home = path.dirname(dir);
  return changeInstallation({ host: { home }, probe }, (changes) =>
    stageRuntime(sources, dir, platform, changes, launcher, home),
  );
}

// The app's Info.plist, whole: a background-only app that claims the scheme.
// Background-only, not an agent (LSUIElement): Launch Services activates an
// agent to deliver a link, and a resident app keeps the focus it was given, so
// every click took keyboard focus from the user's terminal. Nothing ever
// activates a background-only app. [LAW:one-source-of-truth] The scheme and
// the bundle id are spelled here, from the constants the rest of the code
// reads; the Swift source spells neither.
function infoPlist(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>CFBundleIdentifier</key>",
    `  <string>${BUNDLE_ID}</string>`,
    "  <key>CFBundleName</key>",
    `  <string>${APP_NAME}</string>`,
    // The name macOS puts on the notification-authorization prompt the app
    // raises on its first lost click; the user knows the product, not the
    // bundle.
    "  <key>CFBundleDisplayName</key>",
    "  <string>cc-candybar</string>",
    "  <key>CFBundleExecutable</key>",
    `  <string>${APP_NAME}</string>`,
    "  <key>CFBundlePackageType</key>",
    "  <string>APPL</string>",
    "  <key>CFBundleVersion</key>",
    `  <string>${PACKAGE_VERSION}</string>`,
    "  <key>CFBundleShortVersionString</key>",
    `  <string>${PACKAGE_VERSION}</string>`,
    "  <key>LSMinimumSystemVersion</key>",
    "  <string>12.0</string>",
    "  <key>LSBackgroundOnly</key>",
    "  <true/>",
    "  <key>CFBundleURLTypes</key>",
    "  <array>",
    "    <dict>",
    "      <key>CFBundleURLName</key>",
    "      <string>cc-candybar click</string>",
    "      <key>CFBundleURLSchemes</key>",
    "      <array>",
    `        <string>${URL_SCHEME}</string>`,
    "      </array>",
    "    </dict>",
    "  </array>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function prepareForwardDirectory(host: Host, changes: InstallChanges): void {
  // [LAW:single-enforcer] A refused forwarding directory must leave the
  // installed app untouched. The daemon and installer share the trust check.
  const socketDir = remoteSocketDir(host.home);
  changes.mkdir(socketDir, 0o700);
  checkOwnedPrivateDir(socketDir);
}

async function buildUrlHandler(
  forwarder: string,
  { host, launcher }: InstallWorld,
  changes: InstallChanges,
): Promise<void> {
  const bundle = appBundlePath(host);
  changes.mkdir(path.dirname(bundle));
  await changes.replaceDir(bundle, async (staging) => {
    const executable = forwarderExecutable(staging);
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.copyFileSync(forwarder, executable);
    fs.chmodSync(executable, 0o755);
    fs.writeFileSync(path.join(staging, "Contents", "Info.plist"), infoPlist());

    const signed = await launcher.launch({
      ...OWNER_CONTEXT,
      bin: "/usr/bin/codesign",
      args: ["--force", "--sign", "-", staging],
      category: "install.codesign",
    });
    if (!signed.ok) {
      process.stderr.write(signed.stderr);
      throw new Error(`codesign failed (${whyFailed(signed)})`);
    }
  });
}

// The app in its place made the one that answers the scheme. These are the
// install's effects outside the user's files, so they run after every file
// is written: a failure here still puts the files back, and no file step
// fails after them.
async function registerUrlHandler({
  host,
  launcher,
}: InstallWorld): Promise<void> {
  const bundle = appBundlePath(host);
  // [LAW:no-ambient-temporal-coupling] Launch Services reuses a running app,
  // so upgrading must quit the resident forwarder before registering its replacement.
  // killall exits 1 when no process matches, which is the other legal state
  // here: the app is only ever ours, in our own home, so no other exit 1 cause
  // (another user's process) applies.
  const quit = await launcher.launch({
    ...OWNER_CONTEXT,
    bin: "/usr/bin/killall",
    args: [APP_NAME],
    category: "install.killall",
  });
  if (!quit.ok && quit.exitCode !== 1) {
    process.stderr.write(quit.stderr);
    throw new Error(`killall ${APP_NAME} failed (${whyFailed(quit)})`);
  }
  const lsr = await launcher.launch({
    ...OWNER_CONTEXT,
    bin: "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    args: ["-f", bundle],
    category: "install.lsregister",
  });
  if (!lsr.ok) {
    process.stderr.write(lsr.stderr);
    throw new Error(`lsregister failed (${whyFailed(lsr)})`);
  }
}

// [LAW:single-enforcer] Every installation publishes the same runtime, cold
// start record and (on macOS) handler. Only a full install configures agents.
async function prepareInstallation(
  bundle: string,
  world: InstallWorld,
  platform: NodeJS.Platform,
  changes: InstallChanges,
  targets: readonly ConfiguredTarget[],
): Promise<Finish<readonly TargetCheck[]>> {
  const record = hostBundlePath(world.host);
  const was = readTextIfPresent(record);
  const forwarder =
    platform === "darwin"
      ? resolveForwarder(bundle, platform, world.host)
      : null;
  const dir = supportDir(world.host, platform);
  const sources = runtimeSources(bundle, platform, dir);
  if (forwarder !== null) prepareForwardDirectory(world.host, changes);
  const verify = await stageRuntime(
    sources,
    dir,
    platform,
    changes,
    world.launcher,
    world.host.home,
  );
  stageShellCommands(world.host, dir, changes);
  if (forwarder !== null) await buildUrlHandler(forwarder, world, changes);
  return async () => {
    const { distPath } = await verify();
    const installed = fs.realpathSync(distPath);
    // [LAW:no-ambient-temporal-coupling] A managed command may name the
    // original checkout's native entry. Upgrade it with the verified client
    // in this same transaction, leaving the checkout's old dist untouched.
    const checkout = world.host.env.CC_CANDYBAR_DEPLOY_CHECKOUT;
    if (checkout && sourceCheckoutOf(bundle) !== null) {
      changes.replaceFile(
        path.join(checkout, "bin", "cc-candybar-native"),
        sources.entry.bytes,
        0o755,
      );
    }
    // [LAW:no-ambient-temporal-coupling] Only the verified entry selects the
    // host. Existing launchers read the record, so publish it before asking
    // which bundle they run. Rollback restores it with the runtime.
    changes.writeText(record, was, hostBundleRecordText(installed));
    const checks = await checkStatusLines(installed, targets, world);
    if (forwarder !== null) {
      await registerUrlHandler(world);
      changes.report(`Registered ${URL_SCHEME}:// links with macOS.\n`);
    }
    return checks;
  };
}

export async function runInstallUrlHandler(
  bundle: string,
  world: InstallWorld,
  platform: NodeJS.Platform,
): Promise<void> {
  // Preconditions before any side effect: on a non-mac this fails with zero
  // files written, not after staging the runtime.
  ensureMacOS(platform);
  await changeInstallation(world, (changes) =>
    prepareInstallation(bundle, world, platform, changes, []),
  );
}

// [LAW:single-enforcer] The URL handler sends the raw link to the host and
// reports its outcome. Automatic startup belongs to the statusline client.
export async function runUrlHandle(
  rawUrl: string | undefined,
  world: World,
): Promise<void> {
  if (!rawUrl) {
    process.stderr.write("url-handle: missing URL argument.\n");
    process.exit(1);
  }

  // [LAW:single-enforcer] Sent as it was clicked: the host reads every link,
  // and refuses one it cannot open with the reason this prints.
  const outcome = await tryClickViaDaemon(world, rawUrl);
  if (outcome.kind === "ok") {
    process.exit(0);
  }

  const plan = urlHandlePlan(outcome);
  process.stderr.write(plan.stderr);
  process.exit(plan.code);
}

// [LAW:effects-at-boundaries] What a failed click does, as data: the stderr
// line and the exit code. runUrlHandle performs it.
export interface UrlHandlePlan {
  readonly stderr: string;
  readonly code: 0 | 1;
}

// [LAW:dataflow-not-control-flow] What a busy daemon's answer tells the reader of
// the click, by whose clock ended the wait (`BusyPhase`). A non-zero exit
// reports a failure, so it follows whether the click can have run. Two phases
// know it did not, so they exit 1 and say to click again. The third cannot say:
// our own clock ends while a click may be queued, running, done or refused, and
// a second click on one that ran can revert it. It exits 0, as the click may
// well have landed, and the text claims neither result.
// `backstop` reads a TIMEOUT as a refusal, which holds only against a daemon
// that answers a click it has read with its own outcome. A new url-handle
// against an older daemon is told wrongly for a window: that daemon's TIMEOUT
// could mean the click ran. The window is short, since the daemon restarts when
// the binary changes, and the cure, a protocol version bump, would push every
// running statusline client through VERSION_MISMATCH.
const BUSY: {
  readonly [P in BusyPhase]: { readonly why: string; readonly code: 0 | 1 };
} = {
  connect: {
    why: "the click was not sent. Select the control again.",
    code: 1,
  },
  backstop: {
    why: "the daemon did not process the click within the deadline and rejected it. Select the control again.",
    code: 1,
  },
  deadline: {
    why: "the click may or may not have been processed. Verify the bar state before selecting the control again.",
    code: 0,
  },
};

export function urlHandlePlan(outcome: FailureOutcome): UrlHandlePlan {
  switch (outcome.kind) {
    // A daemon holds the socket, so kicking would respawn a live daemon
    // mid-click.
    case "busy":
      return {
        stderr: `url-handle: daemon busy (${outcome.message}): ${BUSY[outcome.phase].why}\n`,
        code: BUSY[outcome.phase].code,
      };
    case "transient":
      return {
        stderr: `url-handle: daemon unavailable (${outcome.cause}: ${outcome.message})\n`,
        code: 1,
      };
    // [LAW:dataflow-not-control-flow] Format each permanent cause from its
    // own typed payload, not by probing for "message" on a generic outcome.
    // The PermanentOutcome union already discriminates by `cause`; the switch
    // mirrors that discriminator one-to-one and pulls the right fields.
    case "permanent":
      return { stderr: formatPermanent(outcome) + "\n", code: 1 };
  }
}

// [LAW:single-enforcer] One place that turns a PermanentOutcome into a
// human-readable diagnostic. Each cause carries its own payload (version
// mismatch carries the protocol numbers; everything else carries a
// message); the formatter consumes exactly the fields the cause defines.
function formatPermanent(outcome: PermanentOutcome): string {
  switch (outcome.cause) {
    case "version_mismatch":
      return `url-handle: daemon rejected click (version mismatch: client v${outcome.clientV} ≠ daemon v${outcome.daemonV})`;
    case "bad_request":
      return `url-handle: daemon rejected click (bad request: ${outcome.message})`;
    case "render_failed":
      return `url-handle: daemon rejected click (handler failed: ${outcome.message})`;
    case "switched_off":
      return `url-handle: daemon rejected click (switched off: ${outcome.message})`;
    case "malformed_response":
      return `url-handle: daemon rejected click (malformed response: ${outcome.message})`;
  }
}

function installMessage({ checks, feederFailures }: InstallResult): string {
  const result = verificationFailed(checks)
    ? "Runtime installed. Check the statusline command and run install again."
    : feederFailures.length > 0
      ? "Runtime installed. An agent's feeder plugin did not install; run install again once it can."
      : "Installation complete.";
  return (
    statusLineReport(checks) +
    feederFailures.map((failure) => `${failure}\n`).join("") +
    result +
    "\n"
  );
}

// [LAW:effects-at-boundaries] The install's arguments, read before anything
// changes: `--force`, and the flag of a target to configure alone. Everything
// a bar shows is authored in the cc-candybar config, so an argument meant for
// the bar has nowhere to go.
function installOptions(
  args: readonly string[],
  targets: ReadonlyArray<InstallTarget | FeederInstall>,
): {
  readonly force: boolean;
  readonly alone: InstallTarget | FeederInstall | null;
} {
  const flags = ["--force", ...targets.flatMap((t) => t.flag ?? [])];
  const unknown = args.filter((a) => !flags.includes(a));
  if (unknown.length > 0) {
    throw new Error(
      `install: ${unknown.join(" ")}: install takes only ${flags.join(" and ")}. The bar is configured in its config file, not by flags on the statusLine command.`,
    );
  }
  const alone = targets.filter((t) => t.flag !== null && args.includes(t.flag));
  if (alone.length > 1) {
    throw new Error(
      `install: pass at most one of ${alone.map((t) => t.flag).join(" and ")}.`,
    );
  }
  return { force: args.includes("--force"), alone: alone[0] ?? null };
}

// What an install came to: each configured command checked against the
// installed runtime, and why each feeder it installed failed, if one did.
export interface InstallResult {
  readonly checks: readonly TargetCheck[];
  readonly feederFailures: readonly string[];
}

// The install's files, whole or not at all: every precondition is read before
// the first change, and a step that fails puts back each change before it
// (src/install/changes.ts). It configures every agent on this machine, or the
// one its flag names, and checks each command against the installed runtime.
// An agent's own plugin commands run once that transaction has committed,
// since they name the runtime it publishes. They are no part of it: one that
// fails is said and fails the exit, and leaves the files in place.
export async function install(
  args: readonly string[],
  bundle: string,
  world: RecordWorld,
  platform: NodeJS.Platform,
): Promise<InstallResult> {
  const targets = installTargetsFor(world);
  const feeders = feederInstallsFor(world);
  const { force, alone } = installOptions(args, [...targets, ...feeders]);
  // An install configures every agent on this machine, or the one its flag
  // names wherever that agent is. [LAW:no-silent-failure] An agent an
  // install passes by for not being here is said, with what told it so.
  const skipped: string[] = [];
  const chosen = <T extends InstallTarget | FeederInstall>(
    all: readonly T[],
  ): readonly T[] =>
    all.filter((target) => {
      if (alone !== null) return target === alone;
      const absent = absentFrom(target);
      if (absent !== null)
        skipped.push(
          `Skipped ${target.agent.displayName}: ${absent} does not exist, so it is not on this machine.\n`,
        );
      return absent === null;
    });
  const landed = await changeInstallation(world, async (changes) => {
    const dir = supportDir(world.host, platform);
    const binPath = candybarCommandIn(dir);
    const feeding = chosen(feeders);
    for (const feeder of feeding)
      for (const { file, text } of feeder.files(binPath, dir))
        changes.writeText(file, readTextIfPresent(file), text);
    const planned = chosen(targets).map((target) => {
      const settings = planSettings(
        target,
        readClaudeSettingsText(target.settingsFile),
        binPath,
        force,
      );
      // [LAW:one-source-of-truth] The statusline every session of the agent
      // runs once this install lands: its settings file as the install
      // leaves it, under any file that outranks it.
      return {
        target,
        settings,
        statusLine: target.sessionStatusLine(settings.leaves),
      };
    });
    for (const line of skipped) changes.report(line);
    const finish = await prepareInstallation(
      bundle,
      world,
      platform,
      changes,
      planned,
    );

    for (const { target, settings, statusLine } of planned) {
      const file = target.settingsFile;
      const { change } = settings;
      if (statusLine.kind !== "unset" && statusLine.from !== file) {
        changes.expectText(file, settings.was);
      } else if (change.kind === "set") {
        changes.writeText(file, settings.was, change.text);
      } else {
        changes.expectText(file, settings.was);
        changes.report(
          `Kept ${change.setting} in ${file}. Use install --force to replace it.\n`,
        );
      }
    }
    return async () => ({ checks: await finish(), feeding, dir });
  });
  // [LAW:no-silent-failure] An agent that would not take its plugin is said
  // and fails the exit; the rest of the install stands. Its commands run
  // once the transaction has committed, since they name the runtime it
  // publishes, and nothing they do is the transaction's to put back. Each
  // takes the one before it as done (a plugin is approved once installed),
  // so an agent's commands stop at the first that fails.
  const feederFailures: string[] = [];
  for (const feeder of landed.feeding)
    for (const command of feeder.commands(landed.dir)) {
      const ran = await world.launcher.launch({
        ...OWNER_CONTEXT,
        bin: command.bin,
        args: command.args,
        category: "install.agent-plugin",
      });
      if (ran.ok) continue;
      feederFailures.push(
        `${feeder.agent.displayName}: \`${[command.bin, ...command.args].join(" ")}\` failed (${ran.reason}): ${ran.stderr.trim()}`,
      );
      break;
    }
  return { checks: landed.checks, feederFailures };
}

// A source checkout deploys exactly its build, including unpublished commits.
// Only a package install needs the warning about a stale registry version.
export async function runInstall(
  args: readonly string[],
  bundle: string,
  world: Pick<World, "clock"> & RecordWorld,
  platform: NodeJS.Platform,
): Promise<number> {
  process.stdout.write(`Installing cc-candybar ${PACKAGE_VERSION}…\n`);
  const installed = await install(args, bundle, world, platform);
  const fails =
    verificationFailed(installed.checks) || installed.feederFailures.length > 0;

  // [LAW:no-silent-failure] The staged runtime works either way; the verdict
  // is shown, and it never fails the install.
  if (sourceCheckoutOf(bundle) === null) {
    const report = currencyReport(
      PACKAGE_NAME,
      assessCurrency(
        PACKAGE_VERSION,
        await fetchLatestVersion(
          PACKAGE_NAME,
          fetch,
          REGISTRY_URL,
          world.clock,
        ),
      ),
    );
    process[report.stream].write(report.text);
  }
  process[fails ? "stderr" : "stdout"].write(installMessage(installed));
  return fails ? 1 : 0;
}

// Exports for testing
export const __test__ = {
  runStageRuntime,
  infoPlist,
  planSettings,
  resolveRenderEntry,
  installMessage,
};
