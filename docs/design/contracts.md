# Contracts

Status: design, except the Frame, which is built. These are the shapes that cross between parts. Until a shape is built it's defined here, and an area that needs to change one changes it here. Once built, the code defines it.

The daemon and renderers ship together as one release. Change both ends of their private protocol in the same change. Backward compatibility across releases is an explicit non-goal.

## Frame

Built. `Frame`, `Row`, `Run` and `WireFrame` are in `src/render/frame.ts`.

A render request names the encoding it wants. `ansi` is the default, so the Rust client sends nothing new and reads `output` as it does today.

## SessionFacts

Gather to renderer, one plain JSON document per session, pushed when it changes.

```ts
interface SessionFacts {
  hook: ClaudeHookData;          // the latest forwarded request's
  builtins: BuiltinFacts;        // total: session, metrics, activity, context, git, …
  sources: Record<SourceId, SourceReading>;
  todaySums: DaySums | Pending;  // the renderer picks the day at its instant
  diagnostics: FactsDiagnostic[];// file events, lifeline
}
interface SourceReading {
  reading: Reading;              // ok | pending | failed
  failedAt?: "read" | "parse";
  at: Instant;
  fault?: string;                // a watch the OS refused
  newKeyOut: boolean;            // a run for a moved key is in flight
}
interface FactsDiagnostic { about: string; level: Level; text: string; copy: string }
```

The payload a template reads is composed in the renderer by `payloadOf`, from these facts and the renderer's own state. Settings, picks, history depth and config facts are the renderer's and never cross.

`PENDING` is compared by identity, so a JSON copy stops meaning pending. The parse at the receiving edge restores it.

## SessionSighting

Status: design (brandon-agent-feed-45t9.nqw). The normalized session one agent
feeder reports to the daemon, whatever agent it speaks for. Today the daemon's
front door is `ClaudeHookData` (`src/utils/claude.ts`): the Claude Code
statusLine command pipes it in and the daemon builds a session from it. The
sighting is that door rebuilt agent-blind. A feeder is a process outside the
daemon that watches one agent and reports sightings; Claude Code's statusline
client becomes the first feeder, Muse's log watcher the second.

```ts
interface SessionSighting {
  v: 1;                              // contract version, below
  sessionId: SessionId;              // stable for the session's whole life
  agent: string;                     // who runs it: "claude-code", "muse", …
  workspace: {
    currentDir: string;              // where the agent works
    projectDir: string;              // where its project settings live
    addedDirs?: string[];            // further roots the session reads
  };
  model: { id: string; displayName: string };
  pane?: { socket: string; server: number; paneId: string };  // its tmux pane
  pid?: number;                      // the agent's own process, if nameable
  transcript?: { path: string };     // a log the daemon's folds can read
  facts?: SightingFacts;             // what the feeder measured itself
  factsFailed?: SightingFactsFailed; // what it could not parse, and why
  fields?: Readonly<Record<string, JsonValue>>;  // the agent's own, unread
  capabilities: {
    facts: readonly SightingFactKind[];   // which facts this feeder can supply
    actions: "none" | "menu" | "pane";    // what clicks may ask of the agent
  };
}

type SightingFactKind =
  | "cost" | "context" | "rateLimits" | "activity" | "effort" | "sessionName";

// The parse failure of each fact a feeder read and could not use, by the
// section it came from: the reason, in the feeder's words.
interface SightingFactsFailed {
  cost?: string; costMetrics?: string; context?: string;
  fiveHour?: string; sevenDay?: string;
}

interface SightingFacts {
  costUsd?: number;
  durationMs?: number;
  apiDurationMs?: number;
  linesAdded?: number;
  linesRemoved?: number;
  context?: {
    windowSize: number;
    usedPercentage?: number | null;
    currentUsage?: { inputTokens: number; cacheCreationInputTokens: number; cacheReadInputTokens: number } | null;
  };
  rateLimits?: {
    fiveHour?: { usedPercentage: number; resetsAt: number } | null;
    sevenDay?: { usedPercentage: number; resetsAt: number } | null;
  };
  activity?: "busy" | "idle";
  effortLevel?: string;
  sessionName?: string;
}
```

### Why each field exists

Every field names its consumer; a field no daemon or renderer code reads is
not in the shape, however freely an agent offers it.

| Field | Consumer |
|---|---|
| `sessionId` | The daemon's session key everywhere: stores, feeds, pane declarations (`SessionId`, `src/daemon/foundations/session-id.ts`) |
| `agent` | Stats and diagnostics, which name the agent a session runs (`RenderSighting`, `src/daemon/foundations/sightings.ts`); the word a user reads when two agents share a daemon |
| `workspace` | Config discovery and project settings, git gathering, payload workspace normalization (`composePayload`, `src/renderer/render-payload.ts`) |
| `model` | Payload model fields and the context controls capped to the model's window (`composePayload`) |
| `pane` | The session-to-pane binding the declared bar pane and click hit-testing follow (`src/daemon/declared-bar-panes.ts`). Claude feeders take it from the client's tmux environment; Muse feeders from the log's `route_facts` record. Same field, two sources |
| `pid` | Source-pane confirmation (`src/daemon/tmux-source-edge.ts`): the pane is confirmed by this process standing in its foreground, as Claude's is confirmed by its process record. A feeder that cannot name its agent's process omits it and its pane is not confirmed |
| `transcript` | The daemon's folds, which derive usage, activity, cache and speed from the session's log (`foldAppended`, `src/utils/claude.ts`). Claimed only when the daemon's fold reads that log's format |
| `facts` | The payload overlays the hook carries today — cost, context window, rate limits (`hookSectionsOf`, `src/daemon/foundations/hook-sections.ts`; laid over the folds in `composePayload`). A feeder with no readable transcript supplies these itself; one with a transcript may omit what the fold derives |
| `factsFailed` | The bar's naming of a section the feeder could not parse (`hookSectionsError` today). A failed fact is a different fact from an absent one, so it carries its reason, never a zero |
| `fields` | The template surface: templates read the agent's own fields (`.model`, `.workspace`, and whatever else the agent sends) as payload data. The daemon carries this bag unread — it is data for templates, never a fact the daemon reasons from |
| `capabilities.facts` | Which of the above a feeder can ever supply, so absent data means "this agent cannot say", never "measured zero" |
| `capabilities.actions` | Click routing: `pane` for actions typed into the agent's pane, `menu` for bar-owned menu state only, `none` for a display-only feed. A click beyond the declared level is refused visibly, never silently dropped |

What a sighting never carries: git state, tmux's view of panes, host name and
user, file facts. The daemon gathers those itself from the workspace and the
pane, once, for every agent (`SessionFacts.builtins`). A feeder that reported
them would be a second source for the same fact.

### Absence

One representation per fact: an omitted optional. There is no zero, empty
string or null spelling of "not measured" in a sighting — `null` survives only
inside `facts.context` and `facts.rateLimits`, where it already means "the
agent answered and the answer is: not yet" (a session before its first
response), a different fact from "this feeder cannot measure it", which is
the field's absence plus its kind missing from `capabilities.facts`. A feeder
never invents a number for a fact it cannot see.

### Lifecycle

Three moves, all feeder-initiated, all on the daemon connection the feeder
already holds:

- **Sight.** The first sighting for a `sessionId` opens the session. A
  sighting is a whole replacement, never a patch: the feeder sends the
  newest complete sighting it can build, so a lost message costs one
  heartbeat, not a corrupt merge.
- **Heartbeat.** The feeder re-sights on change and at least once per its
  declared cadence while the session lives. The daemon's record of a session
  is only ever as old as its last sighting, which the stats reply already
  reports (`RenderSighting.ago`).
- **Retire.** A feeder that sees its session end says so and the daemon
  retires the session and its surfaces. A feeder that dies without retiring
  is found by silence: past a bound the daemon names, an unheartbeated
  session retires the same way. Explicit retire and expiry are one code path
  with two triggers.

Feeder identity is its connection, not a credential: one feeder speaks for
the sessions of the one agent it watches, and a second connection claiming a
live `sessionId` is refused loudly, as a second renderer `attach` under a
live name already is.

### Pluggable Agent Interface (`AgentDefinition`)

Every coding agent that integrates directly with candybar — Claude Code, Muse,
and Antigravity CLI — is an equal consumer of one pluggable contract, with zero
agent-name conditionals in core daemon, renderer, prompt input, transcript, or
installer code:

- **Shared agent definition** (`src/agents/types.ts`, registered in
  `src/agents/registry.ts`): hook matching, schema fields, private PII fields,
  section & fact extraction, capabilities, `statuslineReserve`, `sessionEnvVar`,
  `resumeCommand`, `usesParentPid`, `usesClaudeProcessRecord`,
  `supportsAttachRelaunch`, and an optional `PromptDriver` (for `actions: "pane"`
  agents: tmux capture flags, optional stash key, prompt-state detection,
  refusals, and pre-flight guards). Unregistered external feeders receive the
  same safe external-feeder profile (`actions: "menu"`, `usesParentPid: false`).
- **Transcript format plugin** (`src/utils/transcript-types.ts`, registered in
  `src/utils/transcript-line.ts`): `TranscriptFormat` (`matches`, `parse`,
  `cacheHitPattern`) kept dependency-minimal for the transcript parse worker.
- **Host-side adapter** (`src/daemon/agent-host.ts`): `AgentHostAdapter`
  (`resolveTranscriptPath`, `autoCompactSettingsPath`, `todayTarget` returning a
  self-contained `TodayTarget` with `discover()`).
- **Installer target** (`src/install/targets.ts`): `InstallTarget` so `install`
  and `record-host-bundle` operate uniformly over registered CLI hosts.

### Versioning

`v` is the contract's version, carried on every sighting and refused loudly
when the daemon does not speak it — the `PROTOCOL_VERSION` pattern
(`src/daemon/foundations/protocol.ts`), whose rule this contract adopts:
daemon and feeders that ship with candybar move together in one release, and
a third-party feeder names the `v` it speaks and gets a refusal it can read,
never a silent reinterpretation. New optional fields do not move `v`; a
changed meaning, a removed field or a new required field does.

## Renderer to Gather

One connection, dialled by the renderer and held. Its close is the fact that the renderer has gone.

```ts
type RendererMessage =
  | { kind: "attach"; name: string; v: number }
  | { kind: "follow"; session: SessionId }
  | { kind: "hook"; hook: ClaudeHookData; hints: ClientHints }
  | { kind: "declare"; session: SessionId; layers: ConfigLayer[]; sources: SourceSpec[] }
  | { kind: "key"; source: SourceId; keyValueHash: string }
  | { kind: "supersede"; folder: string; session: SessionId };
```

A second `attach` under a live name is refused loudly.

## Gather to renderer

```ts
type GatherMessage =
  | { kind: "attached"; attachId: string }
  | { kind: "facts"; session: SessionId; facts: SessionFacts }
  | { kind: "tmux"; socket: string; view: TmuxView }
  | { kind: "click"; verb: string; value: string; arrival: ClickArrival };

type TmuxView =
  | { kind: "known"; shown: PaneId[]; sessionOf: Record<PaneId, TmuxSessionId>; shownBy: Record<TmuxSessionId, PaneId> }
  | { kind: "unknown"; reason: string };     // every pane counts as shown
```

One view per tmux server, not per session, because it comes from one connection. See [areas/tmux-events.md](areas/tmux-events.md).

Sent in order on one connection, so a click is in sequence with the facts around it.

## Links

Every drawn `cc-candybar://` link has one form, and one minter in the renderer builds it:

```
cc-candybar://to/<renderer-name>/<verb>/<value>
```

The name is stable across that renderer's restarts and never varies per frame, because feeds dedupe on bytes and kept template parts would go stale. It isn't signed: `SignedFields` covers session, action, declaration and evaluation, so a changed name can't alter what runs.

## tmux status ranges

A tmux status line can't hold a minted link, so each linked run carries a range id of at most 15 bytes:

```
ccb <attach id: 5> <link id: 7>
```

Both ids come from counters and are never reused. A digest can collide, and a collision would run the wrong link silently. The attach id is new on every `attach`, including a restarted renderer's, so a line left by an old process can't match new links. The renderer holds the id-to-link table, and one URL keeps its id while it stays drawn. A renderer out of link ids attaches again. Gather out of attach ids refuses the `attach`.

## Events

The queue's entries are plain data. Every source of change produces one, and Apply is their only consumer.

```ts
type Event =
  | { kind: "click"; verb: string; value: string; arrival: ClickArrival }
  | { kind: "idle-close"; session: SessionId }
  | { kind: "config-changed"; path: RelativePath }
  | { kind: "surface-requested"; session: SessionId; surface: Surface; on: boolean };
```

The list grows with what [areas/events.md](areas/events.md) finds. A click's verbs stay data inside the event.

## Renderer values

Everything that distinguishes one renderer from another:

| Value | Set by |
|---|---|
| `name` | Derived from its socket, or stated at start |
| `socket` | `CC_CANDYBAR_SOCKET`, else the default |
| `stateRoot` | `XDG_STATE_HOME` |
| `configHome` | `XDG_CONFIG_HOME` |
| Bundle | The statusline command's path |
| Gather's address | One fixed per-user socket, beside the default socket |

Clients keep reaching the default socket, which belongs to the main renderer. Gather takes a new path.
