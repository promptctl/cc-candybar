import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { defaultProject, projects, starter, type Project as Chosen } from "../../examples/plugins/service/projects.mjs";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { defaultQwen, qwenModels, type QwenModel } from "../activity";
import type { Files, Guide } from "../guide-api";
import { Icon } from "./icons";
import { openSession, type View } from "./session";
import { Target } from "./inspect";
import { useHomepage, WindowBar } from "./homepage";
import { Address, Project } from "./project";
import { Pointer, useTour } from "./tour";
import type { WorkspaceOptions } from "./terminal";
import { ConsoleBar } from "./handoff";
import type { openConsole } from "./console";
import type { Player, Screen } from "./player";
import { Engine, modelRequirement } from "./engine";

interface Props extends WorkspaceOptions {
  player: Player;
  screen: Screen | null;
  guide: Guide;
  page: { config: string; apply(text: string): boolean; [key: string]: unknown };
  files: Files;
  reset: () => void;
}

export function Qwen({
  guide,
  page,
  settings,
  files,
  reset,
  player,
  screen,
  font,
  light,
  columns,
  inspectButton,
  map,
  viewport,
}: Props) {
  const site = useHomepage();
  const [speed, setSpeed] = useState(1);
  const shell = useRef<ReturnType<typeof openConsole> | null>(null);
  const [folded, fold] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const [model, selectModel] = useState<QwenModel>(defaultQwen);
  const [project, chooseProject] = useState<Chosen>(defaultProject);
  // [LAW:one-source-of-truth] The chosen project's starter files replace the
  // saved page, stylesheet and project.json. The session reads only these.
  const workspace = useMemo(() => ({ ...files, ...starter(project) }), [files, project]);
  const [launched, launch] = useState(false);
  const session = useRef<ReturnType<typeof openSession> | null>(null);
  const [view, show] = useState<View>();
  const [error, fail] = useState("");
  const [requirement, report] = useState<string>();
  const [ready, setReady] = useState(false);
  const tour = useTour({
    terminal: map ? "ready" : error ? "unavailable" : "loading",
    requirement: requirement ?? "",
    progress: view?.progress,
    loaded: view?.loaded,
    project,
  });
  // [LAW:no-ambient-temporal-coupling] Read the latest committed controls
  // without restarting the agent every time the statusline draws a frame.
  const controls = { ...settings, player, screen, viewport, map, font, light, columns, speed, setSpeed,
    site, tour, model, changeModel, project, fold, reset, page };
  const live = useRef(controls);
  useLayoutEffect(() => { live.current = controls; });

  useLayoutEffect(() => {
    let disposed = false;
    void modelRequirement().then((result) => {
      if (!disposed) report(result);
    });
    const app = openSession(guide, workspace, show,
      (progress, choice, lost) => new Engine(progress, choice, lost),
      () => ({ ...live.current, ...live.current.page }),
    );
    session.current = app;
    import("./console")
      .then(({ openConsole }) => {
        if (disposed) return;
        app.attach((agent) => {
          const console = openConsole(host.current!, agent, (cols) => player.resize(cols), viewport);
          shell.current = console;
          return console;
        });
        setReady(true);
      })
      .catch((error) => {
        if (!disposed) fail(diagnosticMessage(error));
      });
    return () => {
      disposed = true;
      app.close();
      session.current = null;
      shell.current = null;
    };
  }, [guide, workspace, player, viewport]);
  useLayoutEffect(() => {
    shell.current?.draw(screen, light, columns);
  }, [screen, ready, font, light, columns]);
  useLayoutEffect(() => {
    if (tour.map) shell.current?.showPrompt();
  }, [tour.map]);

  useLayoutEffect(() => {
    if (!launched) return;
    // Pages Qwen creates can keep talking to the same agent from a button.
    const tab = window as Window & { qwen?: typeof session.current };
    tab.qwen = session.current;
    return () => { delete tab.qwen; };
  }, [launched]);
  useLayoutEffect(() => {
    if (launched) {
      site.dialog.ref.current!.scrollIntoView({ block: "start" });
      shell.current!.focus();
    }
  }, [launched, site.dialog.ref]);

  // [LAW:single-enforcer] Only an explicit launch starts the worker.
  // Reset remounts the session and reopens the picker.
  function start() {
    launch(true);
    if (!requirement) void session.current!.load(model);
  }
  function changeModel(id: string) {
    const next = qwenModels.find((choice) => choice.id === id);
    if (!next || next === model || view?.progress) return;
    selectModel(next);
    void session.current!.load(next);
  }
  const title = (launched && !requirement ? model.name : "Qwen") + " · " + project.title;
  const status = error
    ? "Terminal unavailable"
    : requirement || view?.progress || (view?.loaded ? "Qwen ready" : "Qwen idle");
  const available = ready && requirement !== undefined;
  useLayoutEffect(() => {
    if (!site.home) fold(false);
  }, [site.home]);
  const yellow = site.home ? (site.hint ? "Hide hint" : "Show hint") : tour.control.label;
  const green = site.home ? "Exit full screen preview" : "Maximize preview";
  const playback = (
    <label className="switch-speed">
      <span>Switch</span>
      <select
        aria-label="Renderer switch speed"
        title="Renderer switch speed"
        value={speed}
        onChange={(event) => setSpeed(Number(event.target.value))}
      >
        <option value={1}>1×</option>
        <option value={0.5}>½×</option>
        <option value={0.25}>¼×</option>
      </select>
    </label>
  );
  const modelPicker = !requirement && (
    <label className="model-switch">
      <select
        aria-label="Qwen model"
        value={model.id}
        disabled={!!view?.progress}
        onChange={(event) => changeModel(event.currentTarget.value)}
      >
        {qwenModels.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
      </select>
    </label>
  );
  const navigate = (path: string) => session.current!.navigate(path);
  return (
    <dialog
      {...site.dialog}
      className="lab"
      aria-label={"Qwen and " + project.title}
      data-map={tour.map || undefined}
      data-ready={view?.loaded || undefined}
    >
      {!launched && !error && (
        <div className="launch">
          <div className="launch-copy">
            <fieldset>
              <legend>Pick a starting page</legend>
              <div className="projects">
                {projects.map((choice) => (
                  <label key={choice.id}>
                    <input
                      type="radio"
                      name="project"
                      value={choice.id}
                      checked={project === choice}
                      onChange={() => chooseProject(choice)}
                    />
                    <span className="project-name">
                      {choice.title} <small>{choice.level}</small>
                    </span>
                    <span className="project-goal">{choice.goal}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {!requirement && (
              <fieldset>
                <legend>Choose a Qwen 3.5 model</legend>
                <div className="model-sizes">
                  {qwenModels.map((choice) => (
                    <label key={choice.id}>
                      <input
                        type="radio"
                        name="qwen-model"
                        value={choice.size}
                        checked={model === choice}
                        onChange={() => selectModel(choice)}
                      />
                      {choice.size}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <span className="launch-access">
              Chat about anything or let Qwen change this whole page, including its own tools.
              Its JavaScript runs with this tab’s access to storage, the network and browser APIs.
            </span>
            <span id="launch-size" aria-live="polite">
              {requirement || `WebGPU · ~${model.download} on first launch`}
            </span>
            <button type="button" onClick={start} disabled={!available} aria-describedby="launch-size">
              {available && <Icon name={requirement ? "next" : "download"} />}
              {!available
                ? "Preparing workspace…"
                : requirement
                  ? "Explore workspace"
                  : "Download Qwen and Launch"}
            </button>
          </div>
        </div>
      )}
      <div className="workspace" inert={!launched && !error}>
        <div className="titlebar">
          <div className="stoplights">
            <Target area="reset">
              <button
                type="button"
                className="stoplight red"
                disabled={site.home}
                aria-label={site.home ? "Unavailable" : "Reset workspace"}
                title={site.home ? undefined : "Reset workspace"}
                onClick={reset}
              />
            </Target>
            <Target area="tour">
              <button
                className="stoplight yellow"
                type="button"
                ref={tour.control.ref}
                title={site.home ? yellow : tour.control.title}
                aria-label={yellow}
                aria-expanded={site.home ? site.hint : !!tour.panel}
                onClick={site.home ? site.toggleHint : tour.control.onClick}
              />
            </Target>
            <Target area="homepage">
              <button
                className="stoplight green"
                type="button"
                title={green}
                aria-label={green}
                ref={site.green}
                onClick={() => {
                  tour.dismiss();
                  if (site.home) site.leave();
                  else site.enter();
                }}
              />
            </Target>
          </div>
          {site.home && view ? (
            <Address page={view.page} navigate={navigate} />
          ) : (
            <>
              {launched && playback}
              {launched && !requirement ? modelPicker : <span className="workspace-name">{title}</span>}
              <span className="model-note" role="status">
                {launched && status}
              </span>
              {inspectButton}
            </>
          )}
        </div>
        {site.hint && (
          <aside className="site-hint" role="status">
            {project.hint}
          </aside>
        )}
        {tour.panel}
        {view?.activation && (
          <div className="agent-activation">
            <button type="button" onClick={view.activation.click}>{view.activation.label}</button>
            <button type="button" onClick={() => session.current!.interrupt()}>Cancel</button>
          </div>
        )}
        <div className="stage">
          <div className="session-layer">
            <div className={site.home ? "session-window floating" : "session-window"}>
              {site.home && (
                <WindowBar name="terminal" fold={fold} folded={folded}>
                  {modelPicker || <span className="floating-name">{title}</span>}
                  {playback}
                  <span className="model-note" role="status">
                    {status}
                  </span>
                </WindowBar>
              )}
              <div className="agent-shell">
                <Target area="prompt">
                  <Pointer>Terminal</Pointer>
                  <div
                    ref={host}
                    style={{ fontSize: font }}
                    className="shell-host"
                    aria-label="Qwen terminal"
                  />
                  {error && (
                    <p className="error" role="alert">
                      {error}
                    </p>
                  )}
                </Target>
                {!(site.home && folded) && (
                  <ConsoleBar map={map} player={player} speed={speed}>
                    {map && <Pointer>Candybar</Pointer>}
                  </ConsoleBar>
                )}
              </div>
            </div>
          </div>
          {view && (
            <Project
              home={site.home}
              leave={site.leave}
              view={view}
              project={project}
              navigate={navigate}
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
