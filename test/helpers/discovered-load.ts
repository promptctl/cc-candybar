// A load from files, as the daemon makes one: discovery reads each text and
// the definitions it lists, and the loader is handed what it read. The loader
// opens no file of its own.

import { locs as testLocs } from "./host";
import { diskFiles } from "../../src/daemon/config-discovery/discovery-files";
import {
  loadConfigSource,
  loadSnapshot,
  type ChainTrace,
  type ConfigLayer,
  type LoadContext,
  type LoadedChain,
  ConfigError,
} from "../../src/config/dsl-loader";
import {
  installedRoots,
  layerOf,
  readLayer,
  sessionPlugins,
  snapshotOf,
} from "../../src/daemon/config-discovery/discover";
import type { Layer } from "../../src/config/config-snapshot";
import type { DslConfig } from "../../src/config/dsl-types";
import type { Locations } from "../../src/config/loader/chain-places";

// One file as the user layer, over `ctx`'s beneath.
export function loadFile(
  file: string,
  dflt: DslConfig,
  ctx: LoadContext,
  allowedPalettes?: ReadonlySet<string>,
) {
  const layer = layerOf("user", file, readLayer(file), ctx.home);
  if (layer.content.kind !== "text") throw new Error(layer.content.kind);
  return loadConfigSource(
    file,
    layer.role,
    layer.content.text,
    dflt,
    { ...ctx, listed: layer.listed },
    allowedPalettes,
  );
}

// A chain whose texts are in hand (`texts`), or read from disk where none is
// given, over the installed plugins of `locs` and no project.
export function loadChain(
  chain: readonly ConfigLayer[],
  dflt: DslConfig,
  trace: ChainTrace,
  {
    locs = testLocs(),
    cwd,
    texts,
  }: {
    readonly locs?: Locations;
    readonly cwd?: string;
    readonly texts?: (path: string) => string;
  } = {},
): LoadedChain {
  const content = (path: string): Layer["content"] =>
    texts === undefined ? readLayer(path) : { kind: "text", text: texts(path) };
  const snapshot = snapshotOf(
    sessionPlugins(installedRoots(locs), diskFiles.checkout(cwd ?? locs.home)),
    chain.map((l) => layerOf(l.role, l.path, content(l.path), locs.home)),
  );
  return loadSnapshot(snapshot, locs.home, dflt, trace);
}

// The error that left `path` out of the chain (the only file it left out,
// when no path is named). Fails the test when the load left no such file out.
export function brokenError(chain: LoadedChain, path?: string): ConfigError {
  const broken =
    path === undefined
      ? chain.broken
      : chain.broken.filter((b) => b.path === path);
  if (broken.length !== 1)
    throw new Error(
      `expected one broken file${path === undefined ? "" : ` at ${path}`}, got ${JSON.stringify(chain.broken.map((b) => b.path))}`,
    );
  return broken[0]!.error;
}

// What a state's bar names of the files its load left out.
export const brokenOf = (state: {
  readonly broken: readonly { readonly error: ConfigError }[];
}): string => state.broken.map(({ error }) => error.message).join("\n");
