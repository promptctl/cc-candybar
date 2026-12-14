// [LAW:locality-or-seam][LAW:dataflow-not-control-flow] Host-side pluggable
// agent capabilities (filesystem transcript resolution, auto-compact settings
// path, and `today` transcript discovery). Core daemon modules
// (`render-checkpoint.ts`, `readings.ts`, `session-usage-store.ts`) consume
// `AgentHostAdapter` and `TodayTarget` without branching on agent names.

import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import { claudeConfigDir, claudeSettingsPath } from "../claude-settings.js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import {
  ANTIGRAVITY_AGENT,
  antigravityAppDataDir,
  detectAntigravityAppDataDir,
  resolveAntigravityTranscriptPath,
} from "../agents/antigravity.js";
import { MUSE_AGENT_ID } from "../agents/muse.js";
import {
  findProjectPaths,
  getClaudePaths,
  unlessGone,
} from "../utils/claude.js";
import {
  readdir as gatedReaddir,
  stat as gatedStat,
  transcriptVersion,
} from "../utils/transcript-fs.js";
import type { ClientHints } from "./foundations/protocol.js";
import type {
  Environment,
  SessionEnvironment,
} from "./foundations/session-env.js";

export interface DiscoveredTranscript {
  readonly rawSessionId: string;
  readonly path: string;
  readonly stamp: string;
}

// [LAW:types-are-the-program] Everything `SessionUsageStore` needs to scan one
// agent's transcript tree for `today` totals, completely independent of the
// agent's directory layout.
export interface TodayTarget {
  readonly key: string;
  readonly label: string;
  readonly roots: readonly string[];
  discover(cutoffMs: number): Promise<readonly DiscoveredTranscript[]>;
}

export interface AgentHostAdapter {
  readonly id: string;
  // Normalize a reported transcript path to the real file on disk. `home` is
  // lazy so adapters that do not need the account home never acquire it.
  resolveTranscriptPath(
    rawPath: string,
    env: Environment,
    cwd: string,
    home: () => string,
  ): string;
  // Settings file holding auto-compact config for this agent, or null.
  autoCompactSettingsPath(hints: ClientHints, home: string): string | null;
  // Transcript tree scanned for the `today` aggregate.
  todayTarget(
    facts: {
      readonly environment: SessionEnvironment;
      readonly hints: ClientHints;
      readonly cwd: string;
    },
    home: string,
  ): TodayTarget;
}

// The `today` scan over Claude Code directories already resolved (the
// client's config directory, or the defaults under the account home).
export function claudeTodayTarget(paths: readonly string[]): TodayTarget {
  return {
    key: `claude\0${paths.join("\0")}`,
    label: paths.join(","),
    roots: paths.map((dir) => join(dir, "projects") + sep),
    discover: async (cutoffMs) => {
      const found: DiscoveredTranscript[] = [];
      const projectPaths = await findProjectPaths(paths);
      for (const dir of projectPaths) {
        const files = await unlessGone(gatedReaddir(dir));
        for (const file of files ?? []) {
          if (!file.endsWith(".jsonl")) continue;
          const filePath = join(dir, file);
          const st = await unlessGone(gatedStat(filePath, { bigint: true }));
          if (st === undefined || Number(st.mtimeMs) < cutoffMs) continue;
          found.push({
            rawSessionId: file.slice(0, -".jsonl".length),
            path: filePath,
            stamp: transcriptVersion(st),
          });
        }
      }
      return found;
    },
  };
}

export function antigravityTodayTarget(appDataDir: string): TodayTarget {
  const brainDir = join(appDataDir, "brain");
  return {
    key: `antigravity\0${appDataDir}`,
    label: appDataDir,
    roots: [brainDir + sep],
    discover: async (cutoffMs) => {
      const found: DiscoveredTranscript[] = [];
      const dirs = await unlessGone(
        gatedReaddir(brainDir, { withFileTypes: true }),
      );
      for (const entry of dirs ?? []) {
        if (!entry.isDirectory()) continue;
        const filePath = join(
          brainDir,
          entry.name,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const st = await unlessGone(gatedStat(filePath, { bigint: true }));
        if (st === undefined || Number(st.mtimeMs) < cutoffMs) continue;
        found.push({
          rawSessionId: entry.name,
          path: filePath,
          stamp: transcriptVersion(st),
        });
      }
      return found;
    },
  };
}

export function emptyTodayTarget(id: string): TodayTarget {
  return {
    key: `empty\0${id}`,
    label: `${id}:none`,
    roots: [],
    discover: async () => [],
  };
}

const CLAUDE_CODE_HOST_ADAPTER: AgentHostAdapter = {
  id: CLAUDE_CODE_AGENT_ID,
  resolveTranscriptPath: (rawPath) => rawPath,
  autoCompactSettingsPath: (hints, home) =>
    claudeSettingsPath(claudeConfigDir(hints.claudeConfigDir, home)),
  todayTarget: (facts, home) =>
    claudeTodayTarget(getClaudePaths(facts.hints.claudeConfigDir, home)),
};

const ANTIGRAVITY_HOST_ADAPTER: AgentHostAdapter = {
  id: ANTIGRAVITY_AGENT,
  resolveTranscriptPath: (rawPath, env, cwd, home) =>
    resolveAntigravityTranscriptPath(
      rawPath,
      antigravityAppDataDir(detectAntigravityAppDataDir(env, cwd), home()),
      existsSync,
    ),
  autoCompactSettingsPath: () => null,
  todayTarget: (facts, home) => {
    const detected =
      facts.environment.kind === "ok"
        ? detectAntigravityAppDataDir(facts.environment.value, facts.cwd)
        : undefined;
    return antigravityTodayTarget(antigravityAppDataDir(detected, home));
  },
};

const externalHostAdapter = (id: string): AgentHostAdapter => ({
  id,
  resolveTranscriptPath: (rawPath) => rawPath,
  autoCompactSettingsPath: () => null,
  todayTarget: () => emptyTodayTarget(id),
});

const MUSE_HOST_ADAPTER: AgentHostAdapter = externalHostAdapter(MUSE_AGENT_ID);

const HOST_ADAPTERS: ReadonlyMap<string, AgentHostAdapter> = new Map(
  [CLAUDE_CODE_HOST_ADAPTER, ANTIGRAVITY_HOST_ADAPTER, MUSE_HOST_ADAPTER].map(
    (adapter) => [adapter.id, adapter],
  ),
);

// [LAW:single-enforcer] Look up the host adapter for any agent id. Unregistered
// external feeders get the safe external adapter (no Claude settings watch,
// no transcript path rewrite, empty today scan).
export function hostAdapterFor(agentId: string): AgentHostAdapter {
  return HOST_ADAPTERS.get(agentId) ?? externalHostAdapter(agentId);
}
