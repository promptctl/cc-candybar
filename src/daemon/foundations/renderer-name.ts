// [LAW:types-are-the-program] A renderer's name: what a session's client
// asks for to be drawn by it, and what its lines in the host's log say. A
// session's stored state is the session's, whichever name draws it.
declare const RENDERER_NAME: unique symbol;
export type RendererName = string & { readonly [RENDERER_NAME]: true };

// [LAW:domain-language] The name a session's renderer process has when its
// client names none: the host's own bundle's. Nothing else about it differs.
// A name, not a draw engine (`DEFAULT_RENDERER` in the lanes config).
export const DEFAULT_RENDERER_NAME = "main" as RendererName;

// [LAW:parse-dont-validate] Only lowercase letters, digits and inner
// dashes, so a name sits in a signed link's path (`v1/<renderer>/...`) and
// a log line with nothing to escape.
export function rendererNameOf(raw: string): RendererName {
  const name = parsedRendererName(raw);
  if (name === null)
    throw new Error(
      `${JSON.stringify(raw)} is no renderer name: lowercase letters, digits and inner dashes, up to 32`,
    );
  return name;
}

// The same grammar, for a reader to whom a string that is no name is an
// answer rather than an error: none.
export function parsedRendererName(raw: string): RendererName | null {
  return /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(raw)
    ? (raw as RendererName)
    : null;
}

// The host's execution identity is also the presentation origin. A reserved
// suffix keeps both engines of one bundle distinct in links and diagnostics.
const WEBKIT_SUFFIX = "~webkit";
export const engineInstance = (
  bundle: RendererName,
  engine: "node" | "webkit",
): RendererName =>
  engine === "webkit" ? (`${bundle}${WEBKIT_SUFFIX}` as RendererName) : bundle;

export function parsedRendererInstance(raw: string): RendererName | null {
  if (!raw.endsWith(WEBKIT_SUFFIX)) return parsedRendererName(raw);
  const bundle = parsedRendererName(raw.slice(0, -WEBKIT_SUFFIX.length));
  return bundle === null ? null : engineInstance(bundle, "webkit");
}

export function rendererInstanceOf(raw: string): RendererName {
  const instance = parsedRendererInstance(raw);
  if (instance !== null) return instance;
  return rendererNameOf(raw);
}
