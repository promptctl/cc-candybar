import fs from "node:fs";
import path from "node:path";
import type net from "node:net";
import { once } from "node:events";
import { OWNER_CONTEXT, whyFailed, type DetachedPeer } from "../proc/launcher";
import type { Host } from "../host";
import { rendererNameOf } from "./foundations/renderer-name";
import { daemonArgs } from "./acquire";
import type { PreparedDaemon, ServedDaemon, WarmSession } from "./daemon";
import { readSessionConfig } from "../renderer-interface/wire-parse.generated";
import * as wire from "../renderer-interface/wire-read";
import { readHostBundle } from "./host-bundle";
import { leasePathFor } from "./paths";
import { readLease, writeLease, type LeaseRecord } from "./socket-lease";
import {
  checkOwnership,
  readSocketIdentity,
  type SocketIdentity,
} from "./socket-ownership";

// [LAW:one-source-of-truth] Use the same snapshot and reader as a renderer
// restart. The successor never replays a poll, a click or a pending act.
function sessionsFrom(message: unknown): WarmSession[] {
  return wire.list(message, (item) => {
    const entry = wire.openFields(item);
    return {
      bundle: rendererNameOf(wire.field(entry, "bundle", wire.string)),
      reported: wire.field(entry, "reported", wire.string),
      engine: wire.field(entry, "engine", wire.oneOf("node", "webkit")),
      live: wire.field(entry, "live", readSessionConfig),
    };
  });
}

export const UPGRADE = "--upgrade";
const READY = "listener ready";
const UPGRADE_WAIT_MS = 15_000;
const nextPath = (socket: string, pid: number) =>
  path.join(path.dirname(socket), `.next-${pid}`);

// [LAW:no-ambient-temporal-coupling] Both the lease and the private
// listener exist before publication. A failed lease write can't displace
// the old listener. A failed socket rename restores the still-live lease.
export function publishPrepared(
  socket: string,
  pid: number,
  own: LeaseRecord,
  bound: SocketIdentity,
): void {
  const next = nextPath(socket, pid);
  const staged = readLease(leasePathFor(next));
  if (staged.kind !== "owned" || staged.pid !== pid)
    throw new Error("replacement lease missing");
  const lease = leasePathFor(socket);
  const owner = checkOwnership(
    bound,
    readSocketIdentity(socket),
    own,
    readLease(lease),
  );
  if (owner.kind !== "owned") throw new Error(owner.reason);
  fs.renameSync(leasePathFor(next), lease);
  try {
    fs.renameSync(next, socket);
  } catch (error) {
    const problem = writeLease(lease, own);
    if (problem)
      throw new Error(`restoring lease: ${problem}`, { cause: error });
    throw error;
  }
}

export async function prepareUpgrade(
  owner: ServedDaemon,
  active: readonly WarmSession[],
  host: Host,
  node: string,
  entry: string,
  publish: (pid: number) => void,
): Promise<() => void> {
  const started = fs.statSync(entry);
  const peer = await new Promise<DetachedPeer>((resolve, reject) => {
    const connected = (peer: DetachedPeer) => {
      // A stalled or incompatible candidate never takes the path. Its next
      // chance is an ordinary binary-watch sample, not a spawn loop.
      const cancel = owner.clock.after("upgrade ready", UPGRADE_WAIT_MS, () =>
        fail(new Error("replacement timed out")),
      );
      function fail(error: unknown) {
        cancel();
        if (peer.connected) peer.disconnect();
        reject(error);
      }
      peer.once("disconnect", () =>
        fail(new Error("replacement disconnected before takeover")),
      );
      peer.once("message", (message: unknown) => {
        cancel();
        if (message === READY) resolve(peer);
        else fail(new Error("unexpected replacement reply"));
      });
      peer.send(active, (error) => {
        if (error) fail(error);
      });
    };
    const launched = owner.launcher.launchDetachedSync(
      {
        ...OWNER_CONTEXT,
        bin: node,
        args: [...daemonArgs(entry, host.env), UPGRADE],
        category: "daemon-spawn",
      },
      connected,
    );
    if (!launched.ok) reject(new Error(whyFailed(launched)));
  });
  const release = () => {
    if (peer.connected) peer.disconnect();
  };
  try {
    // Leave the old listener serving until a gap between batches. The
    // final check and rename run in one turn, before the next admission.
    await owner.drainForUpgrade(active, UPGRADE_WAIT_MS);
    if (!peer.connected || peer.pid === undefined)
      throw new Error("replacement disconnected before takeover");
    const installed = readHostBundle(host);
    // The installer can publish or roll back at the same recorded path
    // while Node and the renderers are starting.
    const current = fs.statSync(entry);
    if (
      installed.kind !== "ok" ||
      installed.value !== entry ||
      current.dev !== started.dev ||
      current.ino !== started.ino ||
      current.mtimeMs !== started.mtimeMs
    )
      throw new Error("installation changed during upgrade");
    publish(peer.pid);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

// [LAW:single-enforcer] The predecessor alone publishes the new listener.
// It releases the IPC channel after flushing the stores. Connections
// that crossed the rename wait here with their original client deadlines.
export async function takeOver(
  parent: {
    message: Promise<unknown>;
    disconnected: Promise<void>;
    connected: () => boolean;
    send: (ready: string) => void;
  },
  daemon: PreparedDaemon,
  server: net.Server,
  socket: string,
  me: LeaseRecord,
  activate: (waiting: readonly net.Socket[]) => void,
): Promise<void> {
  const { disconnected } = parent;
  const message = await Promise.race([parent.message, disconnected]);
  await Promise.race([daemon.warm(sessionsFrom(message)), disconnected]);
  if (!parent.connected()) throw new Error("upgrade cancelled");
  const next = nextPath(socket, me.pid);
  const waiting: net.Socket[] = [];
  const dropped = (error: Error) =>
    daemon.log("warn", `connection during takeover: ${error.message}`);
  const hold = (sock: net.Socket) => {
    sock.on("error", dropped);
    waiting.push(sock);
  };
  server.on("connection", hold);
  server.listen(next);
  await once(server, "listening");
  try {
    fs.chmodSync(next, 0o600);
    const failure = writeLease(leasePathFor(next), me);
    if (failure) throw new Error(`staging lease: ${failure}`);
    const staged = readSocketIdentity(next);
    if (staged.kind !== "present" || !parent.connected())
      throw new Error("upgrade cancelled");
    parent.send(READY);
    await disconnected;
    const decision = checkOwnership(
      staged.identity,
      readSocketIdentity(socket),
      me,
      readLease(leasePathFor(socket)),
    );
    if (decision.kind !== "owned")
      throw new Error("predecessor declined the upgrade");
    server.off("connection", hold);
    for (const sock of waiting) sock.off("error", dropped);
    activate(waiting.filter((sock) => !sock.destroyed));
  } catch (error) {
    server.close();
    fs.rmSync(leasePathFor(next), { force: true });
    throw error;
  }
}
