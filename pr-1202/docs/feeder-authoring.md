# Feeder authoring: bring a coding agent to the bar

You are writing a **feeder**: a program that watches one coding agent — Codex,
pi, opencode, a desktop app, your own — and reports its sessions to candybar,
so a person running that agent in a tmux pane gets the candybar bar over it.
Two feeders ship with candybar and are the examples this document stands on:
the Claude Code statusline client, which has fed the daemon since before
feeders had a name, and `cc-candybar muse-feed`, which watches Muse's session
logs. Everything below is behavior one of those two exhibits; the contract
type itself is `SessionSighting` (`src/daemon/foundations/session-sighting.ts`)
and its design record is "SessionSighting" in `docs/design/contracts.md`.

## The shape of the job

A feeder does three things, in a loop:

1. **Watch the agent.** However the agent records its sessions — log files,
   a socket, a session list command — the feeder reads them as they change.
   Muse writes one JSONL log per session; the feeder polls those files.
2. **Build a sighting.** For each live session, one complete sighting (see
   below). A sighting is a whole replacement every time, never a patch: if a
   delivery is lost, the next one heals it.
3. **Deliver it.** Run the candybar client with the agent-shaped payload on
   stdin and the session's tmux pane in the environment (`TMUX`,
   `TMUX_PANE`), exactly as a statusline invocation does. The payload names
   your feeder in a top-level `feeder: { name, pid }`: `name` is your
   agent's, `pid` its own process when you can name it. Don't use `agent`,
   which is Claude Code's own field for the persona a session runs as. A
   `name` that is already a built-in agent's (`claude-code`, `antigravity`) is
   refused. The daemon checks
   the payload at its one checkpoint, translates it into a sighting, and
   everything after that — rendering, menus, the bar pane, clicks — is the
   same machinery every agent gets.

Deliver on every change you can see, plus a heartbeat at least every 30
seconds, and run each delivery's client in the directory the session works
in: the daemon reads the session's directory, and its git state, from the
client's working directory, as it does for Claude Code's own client. When the
session ends, stop delivering; the daemon retires the
session and its bar by silence, within its sweep. If your agent tells you
the session ended, stopping early is the whole retirement protocol, and it
matters most when the agent's process runs on into another session: deliver
only the session each process is in now. An agent
started with `cc-candybar launch` needs none of this to end: its session
retires the moment its process exits.

## What a sighting says

Only the facts with a named consumer are in the shape. Yours must carry:

- **sessionId** — stable for the session's whole life, in the daemon's
  session id spelling (not a bare array index; see `parseSessionId`).
- **agent** — your agent's name, as the user would say it. It appears in
  diagnostics and in refusals ("muse sessions do not take typed input…").
- **workspace** — `currentDir` where the agent works, `projectDir` where
  its project settings live, `addedDirs` when it reads further roots.
- **model** — `id` and `displayName`.
- **pane** — the tmux pane the agent lives in, as socket path, server pid
  and pane id, when it has one. Without it the session is sighted but no bar
  pane can be confirmed for it.
- **pid** — the agent's own process, when you can name it. The daemon
  confirms the pane by this process standing in its foreground; a Claude
  Code session is confirmed by its process record instead, with the same
  result. **This is the field that gets your bar its pane**: if your agent's
  process is not the pane's foreground process, name the process that is.
- **transcript** — a log the daemon's folds can read, when you can supply
  one. Muse cannot (its log is its own shape), so the Muse feeder writes a
  *translated transcript* — one assistant line per completed model, holding
  only usage and time — and names that. Token, context and cache segments
  then come from the daemon's folds, unchanged.
- **fields** — your agent's own fields, carried unread, for templates that
  read them (`.model`, `.workspace`, …) as payload data.

What a sighting never carries: git state, tmux's view of panes, host or user
names, file facts. The daemon gathers those once per workspace, for every
agent. Reporting them makes your copy a second source that will disagree.

## Capabilities: declare, never invent

An absent fact means "this agent cannot say", and the segments that would
read it hide or degrade. Two rules follow:

- **Never invent a number.** No zero cost, no guessed context window, no
  estimated percentage. Muse has no cost in its records, so Muse bars show
  no cost; its context shows token counts from the translated transcript,
  with no window size claimed and therefore no percentage invented.
- **Say what clicks may ask in the agent's definition.** The agent your
  sighting names has one definition (`src/agents/`), and its actions are one
  of `none` (display only), `menu` (bar-owned menus work; nothing is typed
  into the agent), or `pane` (actions may type into the agent's pane, like
  Claude Code's slash commands). Typing assumes the agent's input box
  understands what is typed — Muse's does not, so Muse's definition says
  `menu`, and a click that would type is **refused with the reason on the
  bar**, never silently dropped. Give it the highest level you have actually
  watched work, not the one you hope for.

## Make the agent launchable

candybar can start an agent, not only watch one. What starts it is part of
the agent's one definition in `src/agents/`, beside its hook profile, its
transcripts and its actions, never a table of its own. An agent that only
names itself in its payload's `feeder` has no definition there, so it cannot
be launched until it has one.

The definition's `displayName` is the name a person picks it by. Its `launch`
states how to start it, as values:

- `program`: its name on PATH, or a path.
- `env`: the variables it always starts with, as `[name, value]` pairs.
- `startArgs`: the arguments that start it afresh.
- `resumeArgs`: the arguments that come before a conversation's id to
  continue that conversation, or `null` when the agent cannot continue one.
- `addDirFlag`: the flag that passes it one added directory, or `null` when
  it takes none. Such an agent then starts without its added directories.
- `birth`: how a session candybar starts is named before the agent first
  reports, so the bar that sees it start names the session the agent's own
  reports will. `{ by: "candybar", idArgs, idPattern, relaunch }` is for an
  agent that takes an id to start under: candybar chooses one and passes it
  after `idArgs`, and `idPattern` is the ids the agent takes, as a regular
  expression's source. `relaunch` says how a running session restarts in
  place under the attach launcher, or is `null`; only such an agent can
  restart a session, since a restart that finds nothing saved starts the same
  session again under its id.
  `{ by: "process", prefix }` is for an agent that names a session with no
  conversation yet by its own process: `prefix` then the process id, exactly
  as its hook names it.
  `{ by: "agent" }` is for an agent that chooses its session's id itself and
  takes none: the bar sees its launch stand from the start, and holds the
  session its first report names.

`launch` is `null` for an agent candybar cannot start.

candybar applies the rest the same way for every agent. The command runs in
the session's project directory, and passes each added directory again with
`addDirFlag`. It also sets the variable the definition's
`sessionVariables.dataDir` names to the session's data directory. For the
agent's default it unsets the variable when candybar starts the agent
itself, so the agent never inherits another directory from the daemon. The
shell line the bar copies leaves it to the person's shell instead, because
an unset that every shell reads would skip their `claude` alias or
function. You state that variable once, and the launch
and the session's environment both read it.

The capability rule holds here too: state what the agent has, and nothing
else. There are no flags to set. An agent that cannot resume says
`resumeArgs: null`. The bar's `⎘ resume` then offers nothing for a
conversation it started, rather than a fresh start that claims to be a resume.
A launched agent reports to the bar exactly as one started by hand does,
through its statusline hook or its feeder, into the same sighting. Launching
adds no reporting path. candybar names the launch in the agent's environment
(`CC_CANDYBAR_LAUNCH_ID`), and a report that carries the agent's environment,
as a hook or statusline command the agent runs does, says which launch its
session belongs to, as long as the process it names is the one candybar
started or runs under it. A feeder's report doesn't carry the agent's
environment, since the feeder runs in its own, but one that names the process
candybar started as its `pid` belongs to that launch too. That is how the bar
ends the session the moment the agent exits. A report that does neither still
lands, and its session ends by silence like any other.

Here are the launch facts of `tern`, an imaginary agent that starts with
`tern chat`, keeps its data under the directory `TERN_HOME` names, cannot
resume, and starts under an id passed with `--session`:

```json5 launch
{
  sessionVariables: { sessionId: null, projectDir: null, dataDir: "TERN_HOME" },
  launch: {
    program: "tern",
    env: [],
    startArgs: ["chat"],
    resumeArgs: null,
    addDirFlag: "--include",
    birth: {
      by: "candybar",
      idArgs: ["--session"],
      idPattern: "^[a-z0-9-]+$",
      relaunch: null,
    },
  },
}
```

A tern session in `/p`, with the added directory `/lib`, under the data
directory `/h`, resumes before its first conversation as:

```sh launch:start
cd /p && TERN_HOME=/h tern chat --include /lib
```

Claude Code's definition (`src/agents/claude-code.ts`) is the real one to
read.

## The pane, end to end

For the bar to appear over the agent's pane, four facts must line up, and
each has exactly one owner:

1. Your deliveries carry the pane in their environment, so the daemon
   sights the session *in* that pane.
2. The session's config selects the `tmux` renderer (the pane lane). A
   feeder you run yourself can deliver with its own `--config` naming one,
   so the user's window-lane preference for their other agent is
   untouched. The feeder candybar ships delivers each session under the
   config its start named (below). Hand each client its config by an
   absolute path, in `--config` and in `CC_CANDYBAR_CONFIG` alike: each
   delivery runs in its session's directory, which a relative path would
   be read against.
3. Your sighting names the pane and the agent's pid, so the daemon can
   confirm that pane is really your session's (it will not split a bar over
   a stranger's pane on a feeder's say-so).
4. The daemon's tmux observer registers the pane's server. That is the
   daemon's business; if the bar does not split, the daemon log says which
   of confirmation, declaration and observation refused, by name.

## A feeder candybar ships starts itself

A feeder that ships with candybar runs as a `cc-candybar` subcommand,
`muse-feed` for Muse. Nobody starts it by hand.

- `cc-candybar launch <agent>` starts it for the process it spawned, as the
  agent starts, so a launched session is fed from birth.
- For a session started outside candybar, install gives the agent a hook
  that runs when a session starts and calls `cc-candybar feed <agent> --for
  <pid> --data-dir <dir>` with the agent's own process and the directory it
  keeps its data in. Muse's hook is the `cc-candybar` plugin, which install
  writes, installs and approves; Muse runs it at a session's first prompt,
  after `/new` and on `muse resume`. Muse runs its hooks with neither the
  XDG locations nor candybar's variables, so the hook takes Muse's data
  directory from Muse's own plugin variables.

Each start records its process's facts, the agent's data directory and the
config its sessions draw under, then runs the feeder detached from the
installed bundle. The first start for a process keeps its facts, so a
launch's are not replaced by the hook that process runs later. One feeder
relays every process it was started for, each by its own start's facts.
Each feeder takes the lease as it starts, and one ends before its next pass
once the lease names another, so one feeder delivers. A feeder ends itself
once no process it was started for runs; when the bundle it runs from
changes, it starts the installed one and ends. It keeps its lease, its
starts and its log, `feeder.log`, in `feeders/<command>/` beside the
daemon's socket (`/tmp/cc-candybar-<uid>/` unless `CC_CANDYBAR_SOCKET`
moves it).

A feeder of your own, one that names itself in its payload's `feeder`, is
yours to run: candybar never starts it.

## Versioning

Every sighting carries `v: 1`. The daemon refuses a version it does not
speak, loudly, with the version named — feeders and daemon that ship with
candybar move together in one release, and a third-party feeder gets a
refusal it can read, never a silent reinterpretation. Adding an optional
field does not move the version; changing a meaning, removing a field, or
requiring a new one does.

## A minimal feeder, in outline

`cc-candybar muse-feed` is roughly 200 lines and is the shape to copy:

- poll the agent's session store (1s), re-parse each changed log in full;
- keep per-session state: last delivered payload, last delivery time,
  the translated transcript's written count;
- write the translated transcript before delivering, when usage grew;
- deliver by running the candybar binary with the payload on stdin and
  `TMUX`/`TMUX_PANE` set from the session's recorded pane (asking tmux for
  the server pid and session id at delivery time);
- forget sessions whose agent process has died; log sightings and endings
  where the user can read them.

What it deliberately does not do: no daemon protocol of its own, no config
inside the agent, no retries beyond the next change or heartbeat. If your
feeder needs more than this, the need is probably a missing sighting field —
which is a contract change, discussed in the contract's design record, not
a feeder-local workaround.
