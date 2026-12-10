// Candybar stages this entry beside cc-extra's src directory. The upstream
// hosted and inspected launchers retain their own separate entry points.
import { createRequire } from "node:module";
import {
  ATTACH_BUN,
  CHILD_BUN_ENV,
  MIN_ATTACH_BUN_VERSION,
} from "./attach-launcher.js";

declare const Bun: {
  version: string;
  semver: { satisfies(version: string, range: string): boolean };
};

async function main(): Promise<number> {
  if (
    typeof Bun === "undefined" ||
    !Bun.semver?.satisfies(Bun.version, `>=${MIN_ATTACH_BUN_VERSION}`)
  ) {
    throw new Error(
      `${ATTACH_BUN} requires standalone Bun ${MIN_ATTACH_BUN_VERSION} or newer (running ${process.versions.bun ?? process.release.name})`,
    );
  }
  const [binary, ...args] = process.argv.slice(2);
  const startup = process.env[CHILD_BUN_ENV];
  if (!binary || startup === undefined)
    throw new Error(
      "start the Bun supervisor through Candybar's attach preload",
    );
  delete process.env[CHILD_BUN_ENV];
  Object.assign(process.env, JSON.parse(startup));
  const { attachAndRun } = createRequire(__filename)("./src/bun-attach.js") as {
    attachAndRun(binary: string, args: string[]): Promise<number>;
  };
  return attachAndRun(binary, args);
}

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error: Error) => {
    process.stderr.write(`cc-candybar: Bun supervisor: ${error.message}\n`);
    process.exitCode = 1;
  },
);
