// [LAW:one-source-of-truth] JSON Type Definition records the payloads exchanged
// by the page, native peer and follower. The WebKit helper compiles the Swift
// representation generated from these definitions. Direction is explicit.
import { ATTRIBUTE_NAMES } from "../render/attribute-names.js";
import { ROW_MARK } from "../render/row-marks.js";

const text = { type: "string" } as const;
const bool = { type: "boolean" } as const;
const real = { type: "float64" } as const;
// JSON safe integers can exceed 32 bits. The native peer reads these as Int.
const integer = { ...real, metadata: { integer: true } } as const;
const ref = <N extends string>(name: N) => ({ ref: name }) as const;
const list = <S>(elements: S) => ({ elements }) as const;
const empty = { properties: {} } as const;
const viewer = { pid: integer, tty: text } as const;
const source = { generation: text, attachment: text, session: text } as const;
// Where a client's statusline rows are read: by tmux, which knows its panes,
// or by the window helper from the terminal's own screen.
export const STATUSLINE_READS = ["tmux", "screen"] as const;
// [LAW:one-source-of-truth] Values the Swift helper is generated with: the
// row mark the bar's cells are padded with.
export const windowConstants = { rowMark: ROW_MARK } as const;
export const windowRecords = {
  Client: {
    properties: { ...viewer, statusline: { enum: STATUSLINE_READS } },
  },
  Cell: { properties: { row: integer, run: integer } },
  Run: {
    properties: {
      text,
      clickable: bool,
      attrs: list({ enum: ATTRIBUTE_NAMES }),
    },
    optionalProperties: {
      fg: text,
      bg: text,
      underline: { enum: ["single", "double", "curly", "dotted", "dashed"] },
      underlineColor: text,
      action: text,
      binding: integer,
      body: text,
      left: text,
      right: text,
    },
  },
  Row: {
    properties: { runs: list(ref("Run")) },
    optionalProperties: { role: { enum: ["bar", "menu", "diagnostic"] } },
  },
  Frame: { properties: { revision: integer, rows: list(ref("Row")) } },
  Metrics: { properties: { height: real, width: real } },
  Layout: {
    properties: { placement: { enum: ["hidden", "inset"] } },
    optionalProperties: {
      ...viewer,
      column: integer,
      row: integer,
      width: integer,
      height: integer,
      reason: text,
    },
  },
  Owned: empty,
  Ready: empty,
  Hidden: { properties: { reason: text } },
  Unavailable: { properties: { reason: text } },
  Availability: {
    properties: {
      ...viewer,
      state: {
        enum: ["locating", "remeasuring", "hidden", "unavailable", "visible"],
      },
    },
    optionalProperties: {
      reason: text,
      columns: integer,
      rows: integer,
    },
  },
  Viewer: { properties: viewer },
  // [LAW:one-source-of-truth] Where the keyboard is is one fact about the
  // machine, read once for every session: the host names the clients it may
  // be in, and the one helper watching answers which of them it is in.
  WatchKeyboard: {
    properties: { generation: text, clients: list(ref("Viewer")) },
  },
  // The watched clients whose terminal tab has the keyboard, or none and why.
  KeyboardAt: {
    properties: { generation: text, clients: list(ref("Viewer")), why: text },
  },
  // Ask a screen client to read its rows; `seq` counts the asks.
  ReadRows: { properties: { seq: integer } },
  MarkedRows: { properties: { bottom: integer, count: integer } },
  // The last run of marked rows a screen client shows, or
  // null for none, and the last ask a read made after it arrived has served.
  // A read that failed names why in `failure`, and its run is null.
  PrintedMarks: {
    properties: {
      ...viewer,
      run: { ref: "MarkedRows", nullable: true },
      served: integer,
      failure: { ...text, nullable: true },
    },
  },
  Presented: { properties: { revision: integer } },
  Hover: {
    properties: { revision: integer, at: { ref: "Cell", nullable: true } },
    optionalProperties: { mouseDown: bool },
  },
  Press: {
    properties: {
      revision: integer,
      at: ref("Cell"),
      button: integer,
      ctrl: bool,
      alt: bool,
      shift: bool,
    },
  },
  AttachedPress: { properties: { ...source, press: ref("Press") } },
  AttachedHover: { properties: { ...source, hover: ref("Hover") } },
  AttachedPresented: { properties: { ...source, presented: ref("Presented") } },
  AttachPanel: { properties: source },
  PanelLost: { properties: { ...source, reason: text } },
  DetachPanel: { properties: source },
  ContentHeight: { properties: { ...source, rows: integer } },
  // [LAW:one-source-of-truth] A helper's terminal observers belong to its
  // display, not to an attachment: the clients it watches outlive a switch of
  // the session it shows, and what they see is reported once, by client.
  DisplayClients: {
    properties: { generation: text, clients: list(ref("Client")) },
  },
  DisplayReadRows: { properties: { generation: text, seq: integer } },
  DisplayPrinted: {
    properties: { generation: text, printed: ref("PrintedMarks") },
  },
  DisplayAvailability: {
    properties: { generation: text, availability: ref("Availability") },
  },
  PanelLayout: { properties: { ...source, layout: ref("Layout") } },
  PanelState: {
    properties: {
      ...source,
      state: { enum: ["ready", "covered", "hidden", "unavailable"] },
      reason: text,
    },
  },
  // [LAW:locality-or-seam] Only the paired page needs to know whether an
  // ordered-in panel can paint. The host still owns its ready placement.
  PanelExposure: { properties: { ...source, exposed: bool } },
  PanelMetrics: { properties: { ...source, metrics: ref("Metrics") } },
  PanelActivate: {
    properties: {
      ...source,
      revision: integer,
      sequence: integer,
      target: text,
    },
  },
  Handoff: {
    properties: {
      seed: integer,
      direction: { enum: ["hold", "juiced", "web", "cancel"] },
    },
    optionalProperties: { frame: ref("Frame") },
  },
  PanelHandoff: { properties: { ...source, handoff: ref("Handoff") } },
  HandoffEnded: { properties: { ...source, seed: integer, reason: text } },
  EngineReady: { properties: { generation: text } },
} as const;

export const windowMessages = {
  layout: "Layout",
  frame: "Frame",
  metrics: "Metrics",
  owned: "Owned",
  ready: "Ready",
  hidden: "Hidden",
  unavailable: "Unavailable",
  availability: "Availability",
  readRows: "ReadRows",
  printedMarks: "PrintedMarks",
  presented: "Presented",
  hover: "Hover",
  press: "Press",
  attachPanel: "AttachPanel",
  detachPanel: "DetachPanel",
  panelLost: "PanelLost",
  panelDetached: "DetachPanel",
  attachedPress: "AttachedPress",
  attachedHover: "AttachedHover",
  attachedPresented: "AttachedPresented",
  contentHeight: "ContentHeight",
  displayClients: "DisplayClients",
  panelLayout: "PanelLayout",
  displayReadRows: "DisplayReadRows",
  displayPrinted: "DisplayPrinted",
  panelHandoff: "PanelHandoff",
  handoffEnded: "HandoffEnded",
  displayAvailability: "DisplayAvailability",
  panelState: "PanelState",
  panelExposure: "PanelExposure",
  panelMetrics: "PanelMetrics",
  panelActivate: "PanelActivate",
  engineReady: "EngineReady",
  watchKeyboard: "WatchKeyboard",
  keyboardAt: "KeyboardAt",
} as const;
