// [LAW:one-source-of-truth] Every out-of-process engine starts from the same
// boot and serves the same numbered requests. Platform capabilities enter
// here so a recording means the same thing in Node and WebKit.
import { rendererFailureOf } from "../daemon/foundations/verb-error.js";
import {
  timed,
  type RendererBoot,
  type RendererConstruction,
} from "./interface.js";
import { hostLineOf, serveRenderer } from "./wire.js";

type Service = Parameters<typeof serveRenderer>[0];
export interface LinePeer {
  build(boot: RendererBoot): RendererConstruction;
  monotonic(): number;
  threadCpuMs?(): number | null;
  warn(text: string): void;
  send: Service["send"];
  memory: Service["memory"];
  heapSnapshot: Service["heapSnapshot"];
  ended(reason: string): void;
}

export function rendererPeer(peer: LinePeer): (text: string) => void {
  let receive: (text: string) => void = (text) => {
    let result: RendererConstruction;
    let settingsReels: true | undefined;
    let settingsTransactions: true | undefined;
    let juicedStartup: true | undefined;
    try {
      const line = hostLineOf(text);
      if (line.kind !== "boot")
        throw new Error(`expected the boot line first; received ${line.kind}`);
      settingsReels = line.boot.settingsReels;
      settingsTransactions = line.boot.settingsTransactions;
      juicedStartup = line.boot.juicedStartup;
      result = peer.build(line.boot);
    } catch (error) {
      result = { kind: "refused", failure: rendererFailureOf(error) };
    }
    if (result.kind === "refused") {
      peer.send(result);
      peer.ended(result.failure.message);
      return;
    }
    receive = serveRenderer({
      renderer: timed(
        result.renderer,
        peer.monotonic,
        peer.warn,
        peer.threadCpuMs,
      ),
      send: peer.send,
      memory: peer.memory,
      heapSnapshot: peer.heapSnapshot,
      unreadable: (failure) => peer.ended(failure.message),
    });
    peer.send({
      kind: "started",
      ...(settingsReels && { settingsReels }),
      ...(settingsTransactions && { settingsTransactions }),
      ...(juicedStartup && { juicedStartup }),
    });
  };
  return (line) => receive(line);
}
