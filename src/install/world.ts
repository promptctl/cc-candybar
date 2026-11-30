import type { Host } from "../host";
import type { ClaudeSettingsFiles } from "../claude-settings";
import type { Launcher } from "../proc/launcher";

// What an install acts on: the machine's facts, and the commands it runs to
// their end (codesign, killall, lsregister, the statusline it asks).
export interface InstallWorld {
  readonly host: Host;
  readonly launcher: Pick<Launcher, "launch">;
}

// An install that records the host's bundle also reads the settings files
// Claude Code takes the statusline from.
export interface RecordWorld extends InstallWorld {
  readonly claudeSettings: ClaudeSettingsFiles;
}
