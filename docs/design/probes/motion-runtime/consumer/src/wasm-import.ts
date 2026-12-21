// The non-compat Rapier package imports its binary as an ES module. run.sh
// bundles this file with plain esbuild to show what that takes.
import * as RAPIER from "@dimforge/rapier2d";

export const version = RAPIER.version();
