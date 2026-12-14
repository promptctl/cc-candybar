import type { Host } from "../host";
import type { ClaudeSettingsFiles } from "../claude-settings";
import type { Launcher } from "../proc/launcher";
import type { ProcessProbe } from "../proc/process-fingerprint";

// What an install acts on: the machine's facts, the commands it runs to their
// end (codesign, killall, lsregister, the statusline it asks), and the process
// table its claim asks whether another installer still runs.
export interface InstallWorld {
  readonly host: Host;
  readonly launcher: Pick<Launcher, "launch">;
  readonly probe: ProcessProbe;
}

// An install that records the host's bundle also reads the settings files
// each agent takes its statusline from, located from the installer's own
// environment, which is the person's shell.
export interface RecordWorld extends InstallWorld {
  readonly claudeSettings: ClaudeSettingsFiles;
  readonly antigravitySettings: string;
}
