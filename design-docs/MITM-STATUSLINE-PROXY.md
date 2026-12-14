# MITM statusline proxy: what the wire actually gives us

Exploration, 2026-12-09. Evidence: live Proxyman 6.16.0 capture on this
machine (proxy 127.0.0.1:9090, CA installed and trusted, SSL Proxying on),
this repo's current data sources, and the launch wrappers already on this
machine. Claims are marked **observed** (seen in a captured flow or in code)
or **expected** (Anthropic API shape, not yet captured here). Do not treat
expected rows as verified until a `/v1/messages` flow is captured below.

## The idea in one line

The candybar launcher starts the agent (`claude`, later `muse`) as its
child, points the child's proxy environment at a small proxy the daemon
owns, and feeds what the proxy sees into the same sighting/fold machinery
the bar already uses. The win is not totals — transcripts already give
totals. The win is *timing and liveness*: the bar learns a turn started,
streamed, called a tool, or failed at the moment it happens, not when a
transcript line lands.

## What was observed on the wire

### Claude Code (`claude`, Bun, `User-Agent: claude-code/2.1.330`)

SSL Proxying already decrypts this client (`api.anthropic.com` and the
`claude` app are on Proxyman's include list; flows show
`isIntercepted: true`). Captured at one startup:

| Flow (observed) | What it carries | Bar value |
| --- | --- | --- |
| `GET api.anthropic.com/api/oauth/profile` | Account and organisation: plan (`plan_display_name`, `organization_type: claude_max`), `rate_limit_tier`, subscription status, scopes, account/org ids | Plan and account shown without reading any local file; confirms which identity a session runs as |
| `POST api.anthropic.com/api/event_logging/v2/batch` | Telemetry batch: `session_id`, served `model`, `betas`, env block (platform, terminal, shell, runtimes, version, arch, `head_sha`, subscription type), process metrics | Mostly duplicates local facts; high volume, low marginal value |
| `POST http-intake.logs.us5.datadoghq.com/api/v2/logs` | The same telemetry events a second time | None; block or ignore |
| Response headers on the above | `anthropic-organization-id`, `anthropic-workspace-id`, `request-id`, `server-timing`, `CF-RAY` | Request correlation; upstream latency split |

Not captured in this sample, and the actual prize (**expected**, standard
Messages API shape — verify before designing against it):

| Flow (expected) | What it should carry | Bar value |
| --- | --- | --- |
| `POST api.anthropic.com/v1/messages` (streaming SSE) | Request: `model`, `max_tokens`, system, tools, full message history. Response stream: `message_start` (usage: input / cache-creation / cache-read tokens, served model), `content_block_start` (`tool_use` names as they start), `message_delta` (cumulative output usage, `stop_reason`), rate-limit response headers | Live turn phase (sent, first token, streaming, tool running, done), time-to-first-token, live tokens/sec, context size *before* the transcript is written, cache hit split at once, exact error state (429 / 401 / overloaded) with reset times |
| `POST …/v1/messages/count_tokens` if used | Pre-flight token count | Context gauge before a turn runs |

Two cautions from the capture itself:

- Telemetry shows `tengu_feature_sad … feature_name: ca_certs_load,
  error_code: expired_dropped`. Claude loads CA material and drops what it
  dislikes. A home-grown CA must be a clean, unexpired chain or the client
  may refuse or silently distrust it — test with a spawned `claude`, never
  assume.
- Bodies contain the full conversation, system prompt, and tool results,
  and requests carry `Authorization: Bearer …`. The proxy must extract
  usage, headers, and event kinds only, and never persist bodies or the
  authorization value. One redaction point, at the parser, not per reader.

### Muse Code (`muse-bin-1.4.28`, Rust, 463 MB Mach-O)

Observed: repeated `CONNECT api.meta.ai:443` only, `isIntercepted: false`,
`User-Agent: muse-build/1.4.28 (interactive; macos-aarch64; …)`, 20–130 ms
tunnels. `api.meta.ai` is not on the SSL include list (the `*` entry is
disabled), so today the proxy sees *that* Muse talked, when, how often,
and how long — never what.

What Muse already gives locally makes MITM less necessary here: the Muse
feeder (`src/muse-feed/`) reads `~/.local/share/muse/sessions/**/session.jsonl`
and already recovers session id, name, workspace, cwd, pid, tmux pane,
model, busy (run started vs terminal), and per-completion usage
(input / output / cache-write / cache-read tokens). MITM would add only:
request latency and time-to-first-token, HTTP error states, and whatever
subscription-usage response headers Meta sends — all unverified until
decryption works.

Open question, in order: does the Rust client (a) honour
`HTTPS_PROXY` for its API calls (the observed CONNECTs say the *launcher's*
proxy env is honoured at tunnel level in this session, where
`HTTPS_PROXY=127.0.0.1:54277` chains onward), and (b) trust a local CA —
via `SSL_CERT_FILE` (rustls-native-certs / openssl-probe builds do) or
only via the macOS keychain (webpki-roots builds do, once installed
there)? This needs one isolated experiment: enable SSL Proxying for
`api.meta.ai` in Proxyman, launch a throwaway `muse` from a terminal,
and see whether flows turn `isIntercepted: true` or the client errors.
Do not run it against a live working session; a failed trust check
strands the session.

## Environment the launcher must set

Minimum viable set for the child (values are the proxy's own address and
CA file; Proxyman's generated script at
`~/Library/Application Support/com.proxyman.NSProxy/app-data/proxyman_env_automatic_setup.sh`
is the reference list this machine already uses):

| Variable | For | Notes |
| --- | --- | --- |
| `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy` | Both clients, curl, most runtimes | Upper and lower case: different stacks read different cases |
| `NO_PROXY` / `no_proxy` = `localhost,127.0.0.1,::1` | Everything | Keeps the candybar daemon socket, local MCP servers, and dev servers out of the proxy |
| `NODE_EXTRA_CA_CERTS=<ca.pem>` | Claude (Bun/Node) | The one Claude is observed to consult; its telemetry tracks CA loading |
| `SSL_CERT_FILE=<ca.pem>` | Go, OpenSSL, Rust native-certs | Pair with `SSL_CERT_DIR` only if the CA is dropped in a hashed dir |
| `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, `GIT_SSL_CAINFO`, `CARGO_HTTP_CAINFO` | Children the agent spawns (curl, python, git, cargo) | Only if those children's traffic is in scope; see blast radius below |

Deliberately **not** copied from Proxyman's script: `NODE_TLS_REJECT_UNAUTHORIZED=0`,
`SSL_VERIFY_NONE`, `GOFLAGS=-insecure`. Those disable verification against
*every* certificate, not just ours. A statusline proxy ships its CA
instead; that is the whole trust story, and it is auditable.

The route is CONNECT MITM (Proxyman-shaped) for both clients: it sees
every host and needs the CA trusted per runtime as tabled above. The
proxy must be invisible to the application — same hosts, same TLS
endpoints, same requests — apart from the hop through 127.0.0.1.

Note: --base-url changes application behavior in such a way to rule it out.

Chaining is not optional. This session's own environment has
`HTTPS_PROXY=127.0.0.1:54277` in front of Proxyman's 9090, and the hands
shim saves/restores outer proxy values (`FRITTER_OUTER_HTTPS_PROXY`, …)
around its tap. The launcher must do the same: save the outer proxy env,
hand the child ours, and have our proxy dial out through the outer one.
Stomping an existing proxy breaks corporate/VPN users silently.

## Keeping subprocesses out of the proxy

Children inherit the env, so `git`, `gh`, node MCP servers, and test
runners the agent spawns route through the proxy too. Can a shell shim
simply hand them a clean env back? Partly — and the boundary matters.

**A shell scrub covers the shell tree only.** Mechanisms, strongest
first:

- Startup-file scrub: point `BASH_ENV` (non-interactive bash), and a
  `ZDOTDIR` whose `.zshenv` scrubs (zsh), at a file that restores the
  outer proxy env and unsets ours. Every shell reads it on startup,
  however it was invoked — absolute path included — before it runs any
  command. Setting `SHELL=<shim>` and/or fronting `PATH` with shim
  `bash`/`sh`/`zsh` that `exec` the real shell at its absolute path adds
  coverage for PATH- and `$SHELL`-resolved launches, and misses absolute
  `/bin/bash` launches on its own, so it is the belt, not the braces.
- The scrub must *restore*, not just unset: save the user's outer proxy
  values under candybar-named variables at launch (the `hands` shim's
  `FRITTER_OUTER_*` pattern) and have the scrub put those back. Unsetting
  alone strands subprocesses that legitimately needed the corporate or
  VPN proxy the user already had.
- A shim must be invisible: exec the real shell by absolute path,
  forward arguments, stdin, signals, and exit status exactly, and never
  resolve the real shell through the shimmed `PATH` (recursion).

**What it cannot reach:** children the agent spawns directly, not
through a shell — stdio MCP servers above all, plus any direct-exec hook
or tool process. Those keep the proxy env from the moment of `exec`, and
no shell ever runs to scrub it. A scrub is therefore a reduction, never
the guarantee.

**The guarantee has to live at the proxy, not in the env.** Make the
proxy itself the enforcer: decrypt only `api.anthropic.com` (and
`api.meta.ai` if Muse decryption ever works), tunnel everything else
untouched, and never log bodies off the allowlist. A direct-spawned
subprocess's traffic may still *route* through the proxy, but it is
neither decrypted nor stored, and the shell scrub above keeps the
shell-spawned majority from routing at all.

Recommended shape, for both clients: CONNECT MITM plus shell scrub plus
proxy allowlist, with the allowlist treated as the real enforcer —
because it holds even when a spawn path nobody predicted leaks the env.

## Blast radius and failure shape

- **Children inherit the env.** See above: shell scrub reduces it and
  the proxy allowlist bounds what remains.
- **The proxy is on the agent's critical path.** If it dies, the agent
  dies. It must forward SSE byte-by-byte without buffering (a buffered
  stream shows as a hung turn), add no measurable latency, and the
  launcher needs a bypass: on proxy failure, relaunch or fall back to a
  direct connection and say so on the bar (a ⚠, per this repo's
  loud-errors rule) rather than failing silently.
- **Statusline latency budget.** Nothing the proxy learns may slow a
  render. It publishes facts to the daemon like any other source; renders
  read stored values only, as every other source already works.

## What this buys the bar, mapped to today's gaps

Today (hook JSON plus transcript folds) the bar knows model, cost,
context window, and rate-limit percentages, but only *after* a response,
and session usage only after transcript lines land. The Muse feeder adds
the same shape for Muse from its logs, again after the fact.

The proxy uniquely adds, in rough value order:

1. **Live turn phase and timing** — request sent, first-token latency,
   streaming rate, tool-call in flight, turn end. No current source can
   say "working, 12s, first token took 3s" while it is true.
2. **Errors as they happen** — 429/401/overloaded with the server's own
   reset and request-id, instead of a transcript that simply stops.
3. **Pre-write context** — input/cache token counts at `message_start`,
   one transcript flush earlier than today.
4. **Served vs requested model** and `stop_reason` (`max_tokens`,
   refusal, tool use) per turn.
5. **Plan and identity** from `oauth/profile`, once per launch, for
   account-aware segments — the weakest item, since it is nearly static.

Everything else the wire carries (telemetry batches, full bodies) is
duplicated locally, sensitive, or both. Build the parser to keep the
five rows above and drop the rest at the boundary.

## Suggested next steps

1. Capture one real `POST /v1/messages` SSE flow in Proxyman from a
   throwaway `claude` run and verify the "expected" table above,
   especially which rate-limit headers are actually sent.
2. Run the isolated Muse trust experiment (`api.meta.ai` SSL Proxying on,
   throwaway launch) and record whether interception works and by which
   CA route (`SSL_CERT_FILE` vs keychain).
3. Spike the smallest proxy: CONNECT tunnel, decrypt allowlisted hosts,
   parse SSE for usage and phase only, forward everything else raw.
   Measure its added latency on a streaming response before any bar work.
4. Only then design the sighting fields: this is a new source feeding the
   existing fold/sighting contract (`docs/feeder-authoring.md`), not a
   second path into the payload.
