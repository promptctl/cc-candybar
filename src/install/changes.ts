import fs from "node:fs";
import path from "node:path";
import {
  asError,
  filePermissions,
  resolvedTarget,
  stagedName,
} from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { InstallWorld } from "./world.js";
import { withInstallClaim } from "./claim.js";
import { InstallJournal, contentsOf, fileIdentity } from "./journal.js";

// [LAW:single-enforcer] Every change an install makes to the user's files,
// made so that a failed install puts it back. A replaced file or directory
// keeps its old self aside, under a name of its own beside it, until the
// install finishes; a text file is written only over the bytes the install
// planned from; a directory the install created is removed. Every name this
// makes is unique to the call, so nothing a failed run leaves can stand in
// the next run's way, and each one left is named.
export class InstallChanges {
  constructor(
    private readonly journal: InstallJournal,
    // When a change lands: with the publish while the install plans, at once
    // after it has published.
    private readonly land: (publish: () => void) => void,
    private readonly reports: Array<() => void>,
  ) {}

  report(message: string, stream: "stdout" | "stderr" = "stdout"): void {
    this.reports.push(() => process[stream].write(message));
  }

  mkdir(dir: string, mode?: number): void {
    const missing: string[] = [];
    for (
      let target = path.resolve(dir);
      fileIdentity(target) === null;
      target = path.dirname(target)
    )
      missing.unshift(target);
    for (const file of missing) {
      this.journal.record({ op: "mkdir", file, installed: null });
      const made = fs.mkdirSync(file, { mode, recursive: true });
      if (made !== undefined)
        this.journal.record({
          op: "mkdir",
          file,
          installed: fileIdentity(file),
        });
    }
  }

  // Prepare artifacts beside their targets. Signing and copying finish before
  // any existing runtime or app path changes. Only the final renames and
  // Launch Services registration can require restoring a published version.
  replaceFile(dest: string, bytes: string | Uint8Array, mode?: number): void {
    const staging = this.stage(dest);
    fs.writeFileSync(staging, bytes, { flag: "wx", mode });
    if (mode !== undefined) fs.chmodSync(staging, mode);
    // The old file is linked aside, so its path never stands empty. A link
    // refuses a directory, so a file never replaces one.
    this.publish(dest, staging, fs.linkSync);
  }

  // [LAW:no-ambient-temporal-coupling] A command created since planning
  // belongs to someone else. Publish by rename: link(2) on Darwin follows
  // a symlink and would leave the command pinned to yesterday's executable.
  addCommand(file: string, target: string): void {
    const stage = this.stage(file);
    fs.symlinkSync(target, stage);
    this.publish(file, stage, () => {
      throw new Error(`Command appeared during install: ${file}`);
    });
  }

  async replaceDir(
    dest: string,
    build: (staging: string) => Promise<void>,
  ): Promise<void> {
    const staging = this.stage(dest);
    await build(staging);
    // A directory cannot be linked, so whatever stands at its path is moved
    // aside.
    this.publish(dest, staging, fs.renameSync);
  }

  private stage(dest: string): string {
    const staging = stagedName(dest);
    this.journal.record({ op: "stage", file: staging });
    return staging;
  }

  // [LAW:dataflow-not-control-flow] How the old path is set aside is the
  // caller's, handed in as the operation itself.
  private publish(
    dest: string,
    staging: string,
    setAside: (from: string, to: string) => void,
  ): void {
    const contents = contentsOf(staging);
    const installed = fileIdentity(staging)!;
    this.land(() => {
      const original = fileIdentity(dest);
      const old = original === null ? null : stagedName(dest);
      this.journal.record({
        op: "replace",
        file: dest,
        stage: staging,
        old,
        original,
        installed,
        contents,
      });
      if (old !== null) setAside(dest, old);
      fs.renameSync(staging, dest);
    });
  }

  remove(file: string): void {
    this.land(() => {
      if (fileIdentity(file) === null) return;
      const old = stagedName(file);
      this.journal.record({ op: "remove", file, old });
      fs.renameSync(file, old);
    });
  }

  // Check the settings and the record immediately before publication. Other
  // writers may still change either after this observation.
  expectText(
    file: string,
    was: string | null,
    target = resolvedTarget(file),
  ): void {
    this.land(() => {
      if (resolvedTarget(file) !== target || readTextIfPresent(target) !== was)
        throw new Error(
          `${file} changed while the install ran, so the install did not write it`,
        );
    });
  }

  writeText(file: string, was: string | null, will: string): void {
    const target = resolvedTarget(file);
    this.expectText(file, was, target);
    if (was === will) return;
    this.mkdir(path.dirname(target));
    this.replaceFile(target, will, filePermissions(target));
  }
}

// What an install does once its planned changes are published: the work only a
// published install can do (register the app in its place, ask the
// statusline's client which bundle it runs), and its result.
export type Finish<T> = () => Promise<T>;

// [LAW:no-silent-failure] An install whose step throws puts back every
// change it made, and its error says so, naming each it could not put back.
// One that stands removes the old copies, and names each that would not go.
export function changeInstallation<T>(
  world: { host: { home: string }; probe: InstallWorld["probe"] },
  install: (changes: InstallChanges) => Promise<Finish<T>>,
): Promise<T> {
  const { home } = world.host;
  return withInstallClaim(home, world.probe, async () => {
    const journal = InstallJournal.start(home);
    const publications: Array<() => void> = [];
    const reports: Array<() => void> = [];
    // [LAW:no-ambient-temporal-coupling] One set of changes for the whole
    // install, and this the one owner of when they land, so no change can
    // wait on a publish that has already run: once it has, a change lands as
    // it is made, and is put back with the rest.
    let land = (publish: () => void): void => void publications.push(publish);
    let done: T;
    try {
      const finish = await install(
        new InstallChanges(journal, (publish) => land(publish), reports),
      );
      for (const publish of publications) publish();
      land = (publish) => publish();
      done = await finish();
      journal.record({ op: "commit" });
    } catch (e) {
      const error = asError(e);
      let unrestored: string[];
      try {
        unrestored = journal.settle();
      } catch (recovery) {
        unrestored = [asError(recovery).message];
      }
      throw new Error(
        unrestored.length === 0
          ? `${error.message}\nInstallation failed. All file changes were rolled back.`
          : `${error.message}\nInstallation failed. These files could not be restored:\n${unrestored.join("\n")}`,
        { cause: error },
      );
    }
    for (const note of journal.settle())
      process.stderr.write(`install: ${note}\n`);
    for (const say of reports) say();
    return done;
  });
}
