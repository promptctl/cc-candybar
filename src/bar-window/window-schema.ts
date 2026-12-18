// [LAW:one-source-of-truth] JSON Type Definition records the payloads exchanged
// by the page, native peer and follower. The WebKit helper compiles the Swift
// representation generated from these definitions. Direction is explicit.
import { ATTRIBUTE_NAMES } from "../render/attribute-names.js";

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
export const windowRecords = {
  Client: { properties: viewer },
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
  Clients: { properties: { clients: list(ref("Client")) } },
  Statusline: {
    properties: {
      pid: integer,
      poll: text,
      juiced: text,
      end: text,
      onePoll: text,
      oneJuiced: text,
    },
  },
  Printed: {
    properties: {
      via: { enum: ["poll", "juiced"] },
      top: integer,
      rows: integer,
    },
  },
  Layout: {
    properties: { placement: { enum: ["hidden", "inset", "direct"] } },
    optionalProperties: {
      statusline: ref("Statusline"),
      ...viewer,
      column: integer,
      row: integer,
      width: integer,
      height: integer,
    },
  },
  Owned: empty,
  Ready: { properties: {}, optionalProperties: { printed: ref("Printed") } },
  Hidden: { properties: { reason: text } },
  Unavailable: { properties: { reason: text } },
  Availability: {
    properties: {
      ...viewer,
      state: {
        enum: ["locating", "remeasuring", "hidden", "unavailable", "visible"],
      },
    },
    optionalProperties: { reason: text, columns: integer, rows: integer },
  },
  Presented: { properties: { revision: integer } },
  Hover: {
    properties: { revision: integer, at: { ref: "Cell", nullable: true } },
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
  PanelClients: { properties: { ...source, clients: list(ref("Client")) } },
  PanelLayout: { properties: { ...source, layout: ref("Layout") } },
  PanelAvailability: {
    properties: { ...source, availability: ref("Availability") },
  },
  PanelState: {
    properties: {
      ...source,
      state: { enum: ["ready", "hidden", "unavailable"] },
      reason: text,
    },
    optionalProperties: { printed: ref("Printed") },
  },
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
  PanelPointer: {
    properties: { ...source, action: { ...text, nullable: true } },
  },
  EngineReady: { properties: { generation: text } },
  RendererLine: { properties: { line: text } },
} as const;

export const windowMessages = {
  clients: "Clients",
  layout: "Layout",
  frame: "Frame",
  metrics: "Metrics",
  owned: "Owned",
  ready: "Ready",
  hidden: "Hidden",
  unavailable: "Unavailable",
  availability: "Availability",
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
  panelClients: "PanelClients",
  panelLayout: "PanelLayout",
  panelHandoff: "PanelHandoff",
  handoffEnded: "HandoffEnded",
  panelAvailability: "PanelAvailability",
  panelState: "PanelState",
  panelMetrics: "PanelMetrics",
  panelActivate: "PanelActivate",
  panelPointer: "PanelPointer",
  engineReady: "EngineReady",
  rendererLine: "RendererLine",
} as const;
