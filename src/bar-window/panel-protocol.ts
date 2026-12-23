import type { JTDDataType } from "ajv/dist/types/jtd-schema.js";
import { windowMessages, windowRecords } from "./window-schema.js";

type Records = typeof windowRecords;
type Messages = typeof windowMessages;
type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T;
type RecordOf<N extends keyof Records> = Immutable<
  JTDDataType<Records[N] & { definitions: Records }>
>;
type Tagged<K extends keyof Messages> = K extends keyof Messages
  ? { readonly kind: K } & RecordOf<Messages[K]>
  : never;

export type PanelFrame = Tagged<"frame">;
export type PanelEvent = Tagged<"presented" | "hover" | "press">;
export type PanelLayout = Tagged<"layout">;
export type NativeCommand = Tagged<"clients" | "layout" | "readRows" | "frame">;
export type GeometryCommand = Tagged<"layout" | "readRows">;
// A client the display watches, and who reads its rows.
export type DisplayClient = RecordOf<"Client">;
export type PanelHandoff = RecordOf<"Handoff">;
export type PanelControl = Tagged<
  | "displayClients"
  | "panelLayout"
  | "displayReadRows"
  | "panelPointer"
  | "panelHandoff"
  | "watchKeyboard"
>;
export type PanelInput = Tagged<
  | "panelActivate"
  | "panelPointer"
  | "handoffEnded"
  | "attachedPress"
  | "attachedPresented"
>;
export type PanelGeometry = Tagged<"contentHeight" | "panelState">;
// What the display's observers see of the clients it watches.
export type DisplayObservation = Tagged<
  "displayAvailability" | "displayPrinted"
>;
export type PanelAttachment = Tagged<"attachPanel" | "detachPanel">;
// What native says the panel's pixels are to the person.
export type PanelPresence = RecordOf<"PanelState">["state"];
export type PageCommand = Tagged<
  | "frame"
  | "metrics"
  | "attachPanel"
  | "detachPanel"
  | "panelMetrics"
  | "panelHandoff"
  | "panelPointer"
  | "panelState"
>;
export type PeerEvent =
  | PanelGeometry
  | DisplayObservation
  | PanelInput
  | Tagged<
      | "engineReady"
      | "panelLost"
      | "panelDetached"
      | "contentHeight"
      | "attachedHover"
      | "keyboardAt"
    >;
export type WindowEvent = Tagged<
  | "owned"
  | "ready"
  | "hidden"
  | "unavailable"
  | "availability"
  | "printedMarks"
  | "presented"
  | "hover"
  | "press"
>;

export const encodeWindow = (
  message: NativeCommand | PanelControl | PeerEvent | PageCommand | WindowEvent,
): string => JSON.stringify(message) + "\n";

interface Schema {
  readonly type?: string;
  readonly metadata?: { readonly integer: boolean };
  readonly ref?: keyof Records;
  readonly elements?: Schema;
  readonly enum?: readonly string[];
  readonly nullable?: boolean;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly optionalProperties?: Readonly<Record<string, Schema>>;
}

function accepts(schema: Schema, value: unknown): boolean {
  if (value === null) return schema.nullable === true;
  if (schema.ref) return accepts(windowRecords[schema.ref], value);
  if (schema.enum)
    return typeof value === "string" && schema.enum.includes(value);
  if (schema.elements) {
    const element = schema.elements;
    return (
      Array.isArray(value) && value.every((item) => accepts(element, item))
    );
  }
  if (schema.type === "float64")
    return (
      typeof value === "number" &&
      (schema.metadata?.integer
        ? Number.isSafeInteger(value)
        : Number.isFinite(value))
    );
  if (schema.type) return typeof value === schema.type;
  if (typeof value !== "object" || Array.isArray(value) || !schema.properties)
    return false;
  const fields = value as Record<string, unknown>;
  return (
    Object.entries(schema.properties).every(
      ([key, field]) =>
        Object.prototype.hasOwnProperty.call(fields, key) &&
        accepts(field, fields[key]),
    ) &&
    Object.entries(schema.optionalProperties ?? {}).every(
      ([key, field]) =>
        !Object.prototype.hasOwnProperty.call(fields, key) ||
        accepts(field, fields[key]),
    )
  );
}

// WebKit's page CSP prohibits JavaScript string evaluation. Interpret the same
// small schema that emits Swift's Codable records at the build boundary.
export function windowMessageOf<K extends keyof Messages>(
  value: unknown,
  direction: readonly K[],
  description: string,
): Tagged<K> {
  const tag =
    typeof value === "object" && value !== null && "kind" in value
      ? value.kind
      : undefined;
  const kind = direction.find((allowed) => allowed === tag);
  if (!kind || !accepts(windowRecords[windowMessages[kind]], value))
    throw new Error(`Invalid ${description}: ${String(tag)}`);
  return value as Tagged<K>;
}
