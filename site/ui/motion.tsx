import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AUTOMATIC,
  ENTRANCES,
  STARTUP_CHOICES,
  SWITCH_CHOICES,
  type StartupAnimation,
  type SwitchAnimation,
} from "../../src/config/animation-settings";
import { keyedBy } from "../../src/config/keyed-by";
import { PREVIEW_RATES } from "../../src/render/animation-examples";
import { Cues, Flight, ms } from "./motion-timing";
import type { Particle } from "../../src/render/metal";
import { PACKAGE_VERSION } from "../../src/version";
import type { Display, Examples, Guide } from "../guide-api";
import { Bar } from "./bar";
import { download } from "./download";
import { fit, type Fit, scenario, settings } from "./motion-fit";
import { EVENTS, type EventName, mount, playhead } from "./motion-player";
import { openMoment, momentLink, widths, type Choices, type Moment } from "./motion-link";
import { Player } from "./player";
import { keys, recipes } from "./recipes";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Live({ guide, source, columns }: { guide: Guide; source: string; columns: number }) {
  const [display, show] = useState<Display>();
  const [note, tell] = useState("");
  const [player] = useState(() => new Player(guide, (screen) => show(screen.display), tell));
  useLayoutEffect(() => {
    player.resize(columns);
    try {
      const notes = player.apply(source, scenario);
      tell(notes.join(" "));
      return player.listen();
    } catch (e) {
      tell(errorText(e));
      return;
    }
  }, [player, source, columns]);
  useLayoutEffect(() => {
    display?.commit();
  }, [display]);
  return (
    <div className="live-motion web-bar">
      {display && <Bar display={display} player={player} />}
      <small role="status">{note}</small>
    </div>
  );
}

const rates = PREVIEW_RATES.toReversed();
function Stage({
  fit: fitted,
  start,
  guide,
  notify,
  record,
}: {
  record: (choices: Choices) => void;
  fit: Fit;
  start: Moment;
  guide: Guide;
  notify: (s: string) => void;
}) {
  const { config } = fitted;
  const { startupAnimation: initialStartup = "auto", switchAnimation: initialSwitch = "letters" } = config.globals;
  const [startup, chooseStartup] = useState<StartupAnimation>(initialStartup);
  const [switching, chooseSwitch] = useState<SwitchAnimation>(initialSwitch);
  const [event, select] = useState(start.event);
  const [live, follow] = useState(false);
  const [seed, setSeed] = useState(start.seed);
  const [impulse, kick] = useState(start.impulse);
  const [state, update] = useState<{ time: number; particles: readonly Particle[]; playing: boolean }>({
    time: start.at,
    particles: [],
    playing: false,
  });
  const [problem, fail] = useState("");
  const [loop, repeat] = useState(false);
  const [speed, setSpeed] = useState(start.speed);
  const [copied, copy] = useState("");
  const [fallback, showText] = useState("");
  const [sequence, setSequence] = useState<ReturnType<typeof mount>>();
  const stage = useRef<HTMLDivElement>(null);
  const controls = useRef<ReturnType<typeof playhead> | null>(null);
  const position = useRef(start.at);
  const name = startup === "auto" ? AUTOMATIC.statusline : startup;
  const entrance = useMemo(
    () => (name === "off" ? undefined : fitted.terminal.entrance(name, seed)),
    [fitted, name, seed],
  );
  const edited = useMemo(() => {
    const changes: Record<string, string> = {};
    if (startup !== initialStartup) changes.startupAnimation = startup;
    if (switching !== initialSwitch) changes.switchAnimation = switching;
    return config.edit(changes);
  }, [config, startup, switching]);
  useLayoutEffect(() => {
    record({ source: edited, columns: start.columns, event, seed, speed });
    copy("");
    showText("");
  }, [edited, event, seed, speed, impulse]);
  useLayoutEffect(() => {
    if (live) return;
    fail("");
    try {
      const view = mount(stage.current!, fitted, event, entrance, switching, seed, impulse);
      setSequence(view);
      const handle = playhead(view, position.current, speed.rate, (time, particles, playing) => {
        position.current = time;
        update({ time, particles, playing });
      });
      handle.repeat(loop);
      controls.current = handle;
      return () => {
        controls.current = null;
        handle.dispose();
      };
    } catch (e) {
      fail(errorText(e));
      setSequence(undefined);
      return;
    }
  }, [fitted, event, entrance, switching, seed, impulse, live]);
  const { time, particles, playing } = state;
  const total = sequence?.duration ?? 0;
  const seek = (t: number) => controls.current?.seek(t);
  const flight = event !== "startup";
  function chooseEvent(next: EventName) {
    if (next !== event) {
      position.current = 0;
      kick(undefined);
      select(next);
    }
    follow(false);
  }
  function pair(part: "paint" | "order", value: string) {
    const next = keyedBy(ENTRANCES).names.find((key) => {
      const a = ENTRANCES[key],
        b = ENTRANCES[name === "off" ? AUTOMATIC.statusline : name];
      return part === "paint" ? a.paint === value && a.order === b.order : a.order === value && a.paint === b.paint;
    });
    if (next) chooseStartup(next);
  }
  async function clipboard(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copy(label);
      showText("");
      setTimeout(() => copy(""), 2200);
    } catch {
      showText(text);
    }
  }
  return (
    <>
      <section className="deck" aria-label="Animation playback">
        <div className="event-buttons">
          {keyedBy(EVENTS).names.map((k) => (
            <button key={k} aria-pressed={!live && event === k} onClick={() => chooseEvent(k)}>
              {EVENTS[k]}
            </button>
          ))}
          <button className="live-button" aria-pressed={live} onClick={() => follow(!live)}>
            ● Live bar
          </button>
        </div>
        <div className="viewport" tabIndex={0} role="region" aria-label={live ? "Working Candybar" : "Fitted preview"}>
          {live ? (
            <Live guide={guide} columns={start.columns} source={edited} />
          ) : (
            <div
              className="motion-fit grid-links web-bar stage"
              ref={stage}
              inert
              style={{ width: fitted.size.w, height: fitted.size.h }}
            />
          )}
        </div>
        {problem && <p role="alert">{problem}</p>}
        {live ? (
          <p className="live-note">Try a control on this bar. Choose an animation above to return to your recording.</p>
        ) : (
          <>
            <div className="transport">
              <button type="button" className="play" disabled={!total} onClick={() => controls.current?.toggle()}>
                {playing ? "Ⅱ Pause" : time >= total ? "↻ Replay" : "▶ Play"}
              </button>
              <input
                type="range"
                aria-label="Playhead"
                min={0}
                step={1}
                max={Math.ceil(total)}
                value={Math.round(time)}
                aria-valuetext={ms(time)}
                onChange={(e) => seek(e.currentTarget.valueAsNumber)}
              />
              <output aria-live="off">
                {ms(time)} <span>/ {ms(total)}</span>
              </output>
              <div className="rates" role="group" aria-label="Playback speed">
                {rates.map((r) => (
                  <button
                    key={r.id}
                    aria-pressed={speed === r}
                    onClick={() => {
                      controls.current?.speed(r.rate);
                      setSpeed(r);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <button
                aria-pressed={loop}
                onClick={() => {
                  controls.current?.repeat(!loop);
                  repeat(!loop);
                }}
              >
                ↻ Loop
              </button>
            </div>
            <div className="readings">
              <span>
                Seed <strong>{seed}</strong>
              </span>
              <button
                onClick={() => {
                  kick(undefined);
                  setSeed(crypto.getRandomValues(new Uint32Array(1))[0]!);
                }}
              >
                Shuffle
              </button>
              {flight && <Flight particles={particles} time={time} seek={seek} impulse={impulse} kick={kick} />}
            </div>
          </>
        )}
      </section>
      <div className="workbench">
        <section className="compose">
          <h2>Compose</h2>
          <label>
            Startup
            <select
              value={startup}
              onChange={(e) => {
                chooseStartup(e.target.value as StartupAnimation);
                chooseEvent("startup");
              }}
            >
              {keyedBy(STARTUP_CHOICES).names.map((k) => (
                <option key={k} value={k}>
                  {STARTUP_CHOICES[k].label}
                </option>
              ))}
            </select>
          </label>
          {name !== "off" && (
            <>
              <label>
                Label order
                <select
                  value={ENTRANCES[name].order}
                  onChange={(e) => {
                    pair("order", e.target.value);
                    chooseEvent("startup");
                  }}
                >
                  <option value="forward">Forward</option>
                  <option value="reverse">Reverse</option>
                </select>
              </label>
              <label>
                Glyphs
                <select
                  value={ENTRANCES[name].paint}
                  onChange={(e) => {
                    pair("paint", e.target.value);
                    chooseEvent("startup");
                  }}
                >
                  <option value="scramble">Scramble</option>
                  <option value="typeIn">Type In</option>
                </select>
              </label>
            </>
          )}
          <label>
            Switch
            <select
              value={switching}
              onChange={(e) => {
                kick(undefined);
                chooseSwitch(e.target.value as SwitchAnimation);
                chooseEvent(flight ? event : "juiced");
              }}
            >
              {keyedBy(SWITCH_CHOICES).names.map((k) => (
                <option key={k} value={k}>
                  {SWITCH_CHOICES[k].label}
                </option>
              ))}
            </select>
          </label>
          <div className="exports">
            <button className="primary" onClick={() => clipboard("config", edited)}>
              {copied === "config" ? "Copied" : "Copy config"}
            </button>
            <button
              disabled={!entrance}
              onClick={() => {
                if (entrance) notify("Downloaded " + download(entrance.recording(speed.rate)));
              }}
            >
              Juiced .cast ↓
            </button>
          </div>
          <button
            disabled={live || !sequence}
            onClick={() =>
              clipboard(
                "moment",
                momentLink({
                  source: edited,
                  columns: start.columns,
                  at: time,
                  event,
                  seed,
                  speed,
                  fit: fitted.id,
                  impulse,
                }),
              )
            }
          >
            {copied === "moment" ? "Copied" : "Copy moment link"}
          </button>
          {fallback && (
            <textarea aria-label="Select and copy" readOnly value={fallback} onFocus={(e) => e.target.select()} />
          )}
        </section>
        <section className="timing">
          <h2>{live ? "Live session" : "Section timing"}</h2>
          {live ? (
            <p>Playback is paused. This session has its own readings, controls and edits.</p>
          ) : !total ? (
            <p>Choose an animation to see its timing.</p>
          ) : (
            <>
              <p>
                Jump to an impact or a settled label. <b>↗</b> Exit &nbsp; <b>↘</b> Enter
              </p>
              {sequence && <Cues plan={sequence.plan} duration={total} time={time} seek={seek} />}
            </>
          )}
        </section>
      </div>
    </>
  );
}

function Playground({ guide, examples }: { guide: Guide; examples: Examples }) {
  const [start, set] = useState(() => openMoment(examples.recipes.builder));
  const [fitted, ready] = useState<Fit>();
  // Only a successful fit replaces the configuration Cancel can restore.
  const [current, remember] = useState<Choices>({ ...start, source: examples.recipes.builder });
  const [draft, write] = useState<string>();
  const [columns, size] = useState(String(start.columns));
  const [error, fail] = useState("");
  const [notice, notify] = useState("");
  const [recipe, pick] = useState(start.fit ? "" : "builder");
  const palette = fitted?.config.globals.palette;
  const theme = typeof palette === "string" ? palette : "";
  const expanded = draft !== undefined;
  useLayoutEffect(() => {
    const controller = new AbortController();
    fail("");
    notify("");
    fit(guide, start.source, start.columns, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        ready(result);
        if ((start.fit && result.id !== start.fit) || (start.version && start.version !== PACKAGE_VERSION))
          notify(
            "This moment used Candybar " +
              start.version +
              " and fit " +
              start.fit +
              ". The version, font or readings here differ.",
          );
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          fail(errorText(e));
          write(start.source);
        }
      });
    return () => controller.abort();
  }, [guide, start]);

  function load(text: string, width = start.columns) {
    ready(undefined);
    write(undefined);
    size(String(width));
    const { event, seed, speed } = current;
    const next = { source: text, columns: width, event, seed, speed, at: 0 };
    set(next);
  }

  return (
    <>
      <div className="motion-heading">
        <div>
          <div className="eyebrow">
            Candybar v{PACKAGE_VERSION}
            {fitted && "  /  fit " + fitted.id}
          </div>
          <h1>Motion playground</h1>
        </div>
        <button
          aria-expanded={expanded}
          onClick={() => write(expanded ? undefined : error ? start.source : current.source)}
        >
          {"{ }"} JSON5
        </button>
      </div>
      {expanded && (
        <div className="edit-source">
          <textarea
            aria-label="Configuration"
            value={draft}
            spellCheck={false}
            onChange={(e) => write(e.target.value)}
          />
          <button
            className="primary"
            onClick={() => {
              pick("");
              load(draft);
            }}
          >
            Apply configuration
          </button>
          <button
            onClick={() => {
              if (error) load(current.source, current.columns);
              else write(undefined);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      <div className="settings">
        <label>
          Layout
          <select
            value={recipe}
            onChange={(e) => {
              const key = keys.find((k) => k === e.target.value);
              if (key) {
                pick(key);
                load(examples.recipes[key]);
              }
            }}
          >
            {!recipe && <option value="">Custom bar</option>}
            {keys
              .filter((key) => key !== "qwen" && key !== "claude")
              .map((key) => (
                <option value={key} key={key}>
                  {recipes[key].label}
                </option>
              ))}
          </select>
        </label>
        <label>
          Theme
          <select
            disabled={!fitted}
            value={theme}
            onChange={(e) => {
              load(settings(current.source).edit({ palette: e.target.value }));
            }}
          >
            {!guide.themes.includes(theme) && <option value={theme}>From config</option>}
            {guide.themes.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label>
          Columns
          <input
            type="number"
            value={columns}
            min="20"
            max="180"
            onChange={(e) => size(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={() => {
              const n = widths(Number(columns));
              size(String(n));
              if (n !== start.columns) load(current.source, n);
            }}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {fitted ? (
        <Stage fit={fitted} guide={guide} start={start} notify={notify} record={remember} />
      ) : (
        !error && <p role="status">Fitting the bar…</p>
      )}
      <p className="motion-help">
        Use the arrow keys on the playhead to step by a millisecond. Kick a moving swarm, then drag back through the
        contact. <a href="./docs/live-sessions.html#replay-a-moment">Replay and export guide →</a>
      </p>
    </>
  );
}

export function boot(host: HTMLElement, guide: Guide, examples: Examples) {
  for (const name of keyedBy(examples.plugins).names) guide.installPlugin(name, examples.plugins[name]);
  const root = createRoot(host);
  function open() {
    root.render(<Playground key={location.hash} guide={guide} examples={examples} />);
  }
  window.addEventListener("hashchange", open);
  open();
}
