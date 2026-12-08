// [LAW:types-are-the-program] Where a file source reads or watches, as
// authored: a path string, or `{ checkout }`, a path relative to the root of
// the checkout the session works in. One parser for every field that
// takes one (a `file` variable's `path`, a `watch_file` policy), and one rule
// for what a checkout-relative path may name.

import path from "path-browserify";

import type { CheckoutPath, SourcePath } from "../dsl-types.js";
import {
  describeValue,
  isPlainObject,
  reject,
  type FieldSpec,
  type JsonNode,
  type ValidateCtx,
} from "./validate-core.js";

// [LAW:single-enforcer] Inside the checkout, as written: one definition or
// config reads every checkout's own file, never a path that names its way out
// or names the root itself. The rule is lexical, so a symlink inside the
// checkout is followed wherever it points, as the checkout's owner set it. A
// plugin's `data.checkout` and a source path's `checkout` are both held to it.
export const CHECKOUT_PATH_RULE = `must be a path inside the checkout, relative to its root (like ".lit/statusline.json"): no absolute path, "~", ".." or the root itself`;

export function checkoutPathOf(rel: string): CheckoutPath | null {
  const parts = path
    .normalize(rel)
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  return path.isAbsolute(rel) ||
    rel.startsWith("~") ||
    parts.length === 0 ||
    parts[0] === ".."
    ? null
    : (rel as CheckoutPath);
}

// [LAW:one-source-of-truth] The schema of every field `parseSourcePath` reads.
export const SOURCE_PATH_JSON: JsonNode = {
  oneOf: [
    { type: "string" },
    {
      type: "object",
      properties: { checkout: { type: "string" } },
      required: ["checkout"],
      additionalProperties: false,
    },
  ],
};

// [LAW:single-enforcer] The one recognizer of the checkout-relative form, for
// every field that takes it.
export function isCheckoutForm(
  value: unknown,
): value is { readonly checkout: string } {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    typeof value.checkout === "string"
  );
}

// `label` is the field as its messages name it; `at` is where it sits, for the
// line.
export function parseSourcePath(
  ctx: ValidateCtx,
  at: string,
  label: string,
  value: unknown,
): SourcePath | null {
  if (typeof value === "string") return value;
  if (isCheckoutForm(value)) {
    const rel = value.checkout;
    const checkout = checkoutPathOf(rel);
    return checkout === null
      ? reject(
          ctx,
          `${at}.checkout`,
          `${label}.checkout "${rel}" ${CHECKOUT_PATH_RULE}`,
        )
      : { checkout };
  }
  return reject(
    ctx,
    at,
    `${label} must be a path string, or { checkout: "<path>" } relative to the root of the session's checkout; got ${describeValue(value)}`,
  );
}

export function requireSourcePathSpec(): FieldSpec<SourcePath> {
  return {
    required: true,
    json: SOURCE_PATH_JSON,
    parse: (ctx, at, field, raw) =>
      parseSourcePath(ctx, `${at}.${field}`, `${at}.${field}`, raw[field]) ??
      undefined,
  };
}
