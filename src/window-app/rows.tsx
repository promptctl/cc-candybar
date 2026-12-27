import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { cssColors, isUnderlined, type PanelRun } from "../render/picture.js";

export function styleOf(run: PanelRun): CSSProperties {
  const { attrs } = run;
  const underlined = isUnderlined(run);
  const lines = [
    underlined && "underline",
    attrs.includes("strike") && "line-through",
    attrs.includes("overline") && "overline",
  ].filter(Boolean);
  return {
    ...cssColors(run),
    textDecorationLine: lines.join(" "),
    textDecorationStyle:
      run.underline === "single"
        ? "solid"
        : run.underline === "curly"
          ? "wavy"
          : run.underline,
    textDecorationColor: underlined ? run.underlineColor : undefined,
  };
}

interface Identity {
  signature: string;
  key: number;
}

// Match surviving siblings before allocating slots for new ones. A menu row
// inserted above the bar or an item inserted before a pressed run keeps the
// unchanged node alive. Changed labels can reuse a remaining positional slot.
export function useKeys(signatures: string[]): readonly number[] {
  const committed = useRef<readonly Identity[]>([]);
  const prior = committed.current;
  const groups = new Map<string, number[]>();
  for (const item of prior) {
    const group = groups.get(item.signature);
    if (group) group.push(item.key);
    else groups.set(item.signature, [item.key]);
  }
  const matched = signatures.map((signature) => groups.get(signature)?.shift());
  const used = new Set(matched);
  let next = prior.reduce((max, item) => Math.max(max, item.key + 1), 0);
  const current = signatures.map((signature, index) => {
    const positional = prior[index]?.key;
    const key =
      matched[index] ??
      (positional !== undefined && !used.has(positional) ? positional : next++);
    return { signature, key };
  });
  useLayoutEffect(() => {
    committed.current = current;
  });
  return current.map((item) => item.key);
}
