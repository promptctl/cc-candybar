import { loadBarFonts } from "../../src/window-app/fonts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { three, type Device } from "@promptctl/motion";
import { frameGraph } from "../../packages/motion/example/frame-graph";
import { intervalMs } from "../../packages/motion/example/frame-samples";
import { PACKAGE_VERSION } from "../../src/version";
import type { HostKind } from "./motion-hosts";
import {
  createScenes,
  parseHash,
  sceneIds,
  type BenchSnapshot,
  type ForecastTraces,
  type SceneId,
  type SceneRuntime,
} from "./motion-scenes";

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function ForecastChart({
  hostId,
  forecast,
}: {
  hostId: HostKind;
  forecast: ForecastTraces;
}) {
  const { active, baseline, caption, activeLabel, baselineLabel } = forecast;
  const high = Math.max(1, ...active, ...baseline);
  const pathOf = (trace: ReadonlyArray<number>) =>
    "M" +
    trace
      .map(
        (v, i) =>
          `${((320 * i) / Math.max(1, trace.length - 1)).toFixed(1)},${(69 - (64 * v) / high).toFixed(1)}`,
      )
      .join(" L");
  const peak = Math.max(0, ...active).toFixed(1) + " px";
  const rest = Math.max(0, ...baseline).toFixed(1) + " px";
  const gridId = `${hostId}-forecast-grid`;

  return (
    <div className="forecast" data-forecast={hostId}>
      <div className="caption">
        <span>{caption}</span>
      </div>
      <svg viewBox="0 0 320 74" aria-hidden="true" preserveAspectRatio="none">
        <defs>
          <pattern
            id={gridId}
            width="40"
            height="18"
            patternUnits="userSpaceOnUse"
          >
            <path d="M 40 0 H 0 V 18" stroke="#34334a" fill="none" />
          </pattern>
        </defs>
        <rect width="320" height="74" fill={`url(#${gridId})`} />
        <path className="hit" d={pathOf(active)} />
        <path className="wait" d={pathOf(baseline)} />
      </svg>
      <div className="legend">
        <span>
          {activeLabel} <b className="peak">{peak}</b>
        </span>
        <span>
          {baselineLabel} <b className="baseline">{rest}</b>
        </span>
      </div>
    </div>
  );
}

function BenchCard({
  kind,
  device,
  scene,
  mountKey,
  onError,
}: {
  kind: HostKind;
  device: Device;
  scene: SceneRuntime;
  mountKey: string;
  onError: (error: unknown) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<HTMLSpanElement>(null);
  const [runNumber, setRunNumber] = useState(0);
  const [activity, setActivity] = useState("Starting");
  const [snapshot, setSnapshot] = useState<BenchSnapshot>({
    status: "Mounting…",
    actions: [],
    metrics: [],
  });

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !graphRef.current) return;
    let nextReading = 0;
    const refresh = () => {
      setSnapshot(mounted.snapshot());
      nextReading = 0;
    };
    const mounted = scene.mountBench(kind, stage, device, refresh, onError);
    const graph = frameGraph(graphRef.current);
    refresh();

    const unsubscribe = mounted.world.presentation.subscribe(() => {
      const view = mounted.world.presentation.get();
      graph.present(view);
      if (view.state === "current") {
        setActivity(view.activity === "idle" ? "At rest" : "Moving");
        mounted.onFrame(view.frame);
        // Consume every sample. Rebuild the controls and text readings at
        // graph cadence, plus the first frame after an action and at rest.
        const now = performance.now();
        if (view.activity === "idle" || now >= nextReading) {
          setSnapshot(mounted.snapshot());
          nextReading = view.activity === "idle" ? 0 : now + intervalMs;
        }
      } else if (view.state === "failed" || view.state === "stale") {
        setActivity("Native controls");
        onError(view.error);
      }
    });

    return () => {
      unsubscribe();
      graph.dispose();
      mounted.dispose();
    };
  }, [kind, device, scene, mountKey, runNumber, onError]);

  const emptyForecast: ForecastTraces = {
    caption: "Target travel · Next 250 ms",
    activeLabel: "Launch",
    baselineLabel: "Hold",
    active: [0, 0],
    baseline: [0, 0],
  };

  const isStrip = kind === "strip";
  return (
    <section
      className={`bench ${scene.hasForecast ? "with-forecast" : ""}`}
      id={kind}
      data-host={kind}
    >
      <div className="bench-main">
        <div className="bench-header">
          <span className="bench-number">{isStrip ? "01" : "02"}</span>
          <h2>{isStrip ? "RichJS terminal" : "React controls"}</h2>
          <span className="activity" data-activity={activity}>
            {activity}
          </span>
          <span className="frame-graph" ref={graphRef} />
        </div>
        <div
          className={`stage ${kind}`}
          ref={stageRef}
          role="region"
          aria-label={
            isStrip
              ? "RichJS terminal motion stage"
              : "React controls motion stage"
          }
        />
        <div className="bench-tools">
          {snapshot.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              data-action={action.id}
              className={action.tone === "accent" ? "accent" : undefined}
              disabled={action.disabled}
              aria-pressed={action.pressed}
              onClick={action.run}
            >
              {action.label}
            </button>
          ))}
          <button
            type="button"
            data-action="restart"
            className="restart"
            onClick={() => setRunNumber((n) => n + 1)}
          >
            New run
          </button>
        </div>
        <div className="bench-readings">
          <output className="status-line" aria-live="polite">
            {snapshot.status}
          </output>
          <dl className="metrics">
            {snapshot.metrics.map((metric) => (
              <div key={metric.label}>
                <dt>{metric.label}</dt>
                <dd>{metric.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      {scene.hasForecast && (
        <ForecastChart
          hostId={kind}
          forecast={snapshot.forecast ?? emptyForecast}
        />
      )}
    </section>
  );
}

function Playground({
  device,
  initialFault,
  subscribeFaults,
}: {
  device: Device | null;
  initialFault: string;
  subscribeFaults: (listener: (msg: string) => void) => () => void;
}) {
  const scenes = useMemo(() => createScenes(), []);
  const initialHash = useMemo(() => parseHash(location.hash), []);
  const [sceneId, setSceneId] = useState<SceneId>(() =>
    initialHash.kind === "scene" ? initialHash.scene : "elastic",
  );
  const [hashNotice, setHashNotice] = useState<string>(() =>
    initialHash.kind === "invalid"
      ? `Unrecognized playground fragment "${initialHash.raw}" — showing Elastic beam & persistent load.`
      : "",
  );
  const [fault, setFault] = useState(initialFault);
  const [, bumpKnobTick] = useState(0);

  const scene = scenes[sceneId];

  useEffect(() => {
    return subscribeFaults(setFault);
  }, [subscribeFaults]);

  useEffect(() => {
    return scene.subscribeKnobs(() => bumpKnobTick((n) => n + 1));
  }, [scene]);

  useEffect(() => {
    function onHashChange() {
      const parsed = parseHash(location.hash);
      switch (parsed.kind) {
        case "default":
          setSceneId("elastic");
          setHashNotice("");
          return;
        case "anchor":
          // [LAW:no-silent-failure] Preserve the active bench when visitors use
          // layout.html's #demo skip link or #top footer link.
          return;
        case "scene":
          setSceneId(parsed.scene);
          setHashNotice("");
          return;
        case "invalid":
          setHashNotice(
            `Unrecognized playground fragment "${parsed.raw}" — keeping ${scenes[sceneId].title}.`,
          );
          return;
      }
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [sceneId, scenes]);

  function selectScene(next: SceneId) {
    setSceneId(next);
    setHashNotice("");
    setFault("");
    const target = `#scene=${next}`;
    if (location.hash !== target) history.replaceState(null, "", target);
  }

  const reportError = useMemo(
    () => (error: unknown) => setFault(errorText(error)),
    [],
  );

  const mountKey = scene.mountRevision();

  return (
    <>
      <div className="motion-heading">
        <div>
          <div className="eyebrow">
            @promptctl/motion · Candybar v{PACKAGE_VERSION}
          </div>
          <h1>Motion playground</h1>
          <p className="lede">
            Interactive physical benches running the same rules across a{" "}
            <b>RichJS terminal strip</b> and <b>React controls</b>. Drag moving
            material, click controls in flight, and inspect live solver work.
          </p>
        </div>
        <nav className="companion-links" aria-label="Motion studies">
          <a className="under" href="./studies.html">
            All studies →
          </a>
          <a className="under" href="./release.html">
            Release rehearsal →
          </a>
          <a className="under" href="./shatter.html">
            Shatter study →
          </a>
        </nav>
      </div>

      <div className="scene-tabs" role="tablist" aria-label="Motion benches">
        {sceneIds.map((id, index) => {
          const entry = scenes[id];
          const active = id === sceneId;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              data-scene={id}
              aria-selected={active}
              className={active ? "active" : undefined}
              onClick={() => selectScene(id)}
            >
              <span className="tab-index">0{index + 1}</span>
              <span>{entry.title}</span>
            </button>
          );
        })}
      </div>

      {hashNotice && (
        <p role="status" data-hash-notice>
          {hashNotice}
        </p>
      )}
      {fault && (
        <p role="alert" id="error">
          {fault}
        </p>
      )}

      <section className="scene-brief" aria-label="Active scene controls">
        <div className="brief-copy">
          <span className="eyebrow">{scene.eyebrow}</span>
          <h2>{scene.title}</h2>
          <p>{scene.summary}</p>
        </div>
        <div className="scene-knobs">
          {scene.knobs.map((knob) =>
            knob.kind === "slider" ? (
              <label key={knob.id} htmlFor={knob.id}>
                <span>
                  {knob.label}{" "}
                  <output htmlFor={knob.id}>{knob.format(knob.read())}</output>
                </span>
                <input
                  id={knob.id}
                  type="range"
                  min={knob.min}
                  max={knob.max}
                  step={knob.step}
                  value={knob.read()}
                  onChange={(e) => {
                    knob.write(e.currentTarget.valueAsNumber);
                    bumpKnobTick((n) => n + 1);
                  }}
                />
              </label>
            ) : (
              <label key={knob.id} htmlFor={knob.id}>
                <span>{knob.label}</span>
                <select
                  id={knob.id}
                  value={knob.read()}
                  onChange={(e) => {
                    knob.write(e.currentTarget.value);
                    bumpKnobTick((n) => n + 1);
                  }}
                >
                  {knob.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            ),
          )}
        </div>
      </section>

      {device ? (
        <div className="benches">
          <BenchCard
            key={`strip:${scene.id}:${mountKey}`}
            kind="strip"
            device={device}
            scene={scene}
            mountKey={mountKey}
            onError={reportError}
          />
          <BenchCard
            key={`panel:${scene.id}:${mountKey}`}
            kind="panel"
            device={device}
            scene={scene}
            mountKey={mountKey}
            onError={reportError}
          />
        </div>
      ) : (
        <p role="alert">WebGL rendering could not start in this browser.</p>
      )}

      <div className="scene-notes">
        {scene.notes.map((note) => (
          <article key={note.title}>
            <strong>{note.title}</strong>
            <p>{note.body}</p>
          </article>
        ))}
      </div>
    </>
  );
}

export async function boot(host: HTMLElement) {
  let device: Device | null = null;
  let initialFault = "";
  const faultListeners = new Set<(message: string) => void>();
  try {
    await loadBarFonts(document);
    device = await three((event) => {
      if (event.kind === "fault") {
        const msg = errorText(event.error);
        for (const listener of faultListeners) listener(msg);
      }
    });
  } catch (error) {
    initialFault = errorText(error);
  }
  const subscribeFaults = (listener: (message: string) => void) => {
    faultListeners.add(listener);
    return () => {
      faultListeners.delete(listener);
    };
  };
  const root = createRoot(host);
  root.render(
    <Playground
      device={device}
      initialFault={initialFault}
      subscribeFaults={subscribeFaults}
    />,
  );
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    root.unmount();
    device?.dispose();
  });
}
