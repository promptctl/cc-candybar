import fs from "node:fs";
import path from "node:path";
import type { Host } from "../../src/host";
import { hostBundleRecordText } from "../../src/daemon/host-bundle";
import { hostBundlePath } from "../../src/daemon/paths";

// A record a test starts from, as the install's recorder writes it.
export function seedHostBundle(host: Host, bundle: string): void {
  const record = hostBundlePath(host);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, hostBundleRecordText(bundle));
}
