// The loader judges a config's templates by the list of sites it names
// (templateSites); the build parses them where it compiles them. These hold
// the build's parses to that list, so a template field the build gains and
// the list misses fails here rather than as a build that throws naming no file.

import { Template } from "@promptctl/go-template-js";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { loadSnapshot } from "../../src/config/dsl-loader";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { templateSites } from "../../src/config/loader/template-compile";
import { compileDslConfig, compileInputOf } from "../../src/dsl/render";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { HOST } from "../../scripts/lib/host";

// Every template the compile holds, found by walking what it returned.
function parsedSources(config: ValidatedConfig): ReadonlySet<string> {
  const found = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (value instanceof Template) {
      found.add(value.source);
      return;
    }
    // Data only: an accessor reads a live render, which a compile has none of.
    const entries =
      value instanceof Map
        ? [...value.keys(), ...value.values()]
        : Object.values(Object.getOwnPropertyDescriptors(value)).flatMap((d) =>
            "value" in d ? [d.value] : [],
          );
    for (const entry of entries) walk(entry);
  };
  walk(compileDslConfig(compileInputOf(config, SAMPLE_REGION)));
  return found;
}

const load = (text: string | null): ValidatedConfig => {
  const loaded = loadSnapshot(
    {
      chain:
        text === null
          ? []
          : [
              {
                role: "user",
                path: "/cfg/user.json5",
                listed: {},
                content: { kind: "text", text },
              },
            ],
      plugins: [],
      strays: [],
    },
    HOST.home,
    DEFAULT_DSL_CONFIG,
  );
  if (loaded.broken.length > 0)
    throw new Error(loaded.broken.map((e) => e.message).join("\n"));
  return loaded.config;
};

// A file writing a template in every field a file may write one in.
const EVERY_FIELD = JSON.stringify({
  helpers: { greet: "hi" },
  actions: { go: { copy: "{{ if true }}copied{{ end }}" } },
  globals: { palette: "{{ if true }}nord{{ else }}nord{{ end }}" },
  segments: {
    mine: {
      partials: { inner: "in" },
      template:
        '{{ template "inner" }} {{ template "greet" }} {{ action "go" "go" }}',
      bg: "{{ if true }}blue{{ end }}",
      fg: "{{ if true }}white{{ end }}",
      when: "{{ if true }}on{{ end }}",
    },
  },
  root: {
    h: [{ kind: "segment", name: "mine", when: "{{ if true }}shown{{ end }}" }],
  },
});

test.each([
  ["the bundled default, synthesized chrome and all", null],
  ["a file writing a template in every field a file may", EVERY_FIELD],
])(
  "every template the build parses from %s is a site the loader names",
  (_, text) => {
    const config = load(text);
    const named = new Set([...templateSites(config)].map((site) => site.src));
    const parsed = parsedSources(config);
    expect([...parsed].filter((src) => !named.has(src))).toEqual([]);
    // The walk reaches every kind of site, or an empty walk would pass. A
    // site may reach the build inside the gate synthesis wraps it in.
    if (text !== null)
      for (const marker of [
        "}}copied{{",
        "}}nord{{",
        "}}blue{{",
        "}}white{{",
        "}}on{{",
        "}}shown{{",
      ])
        expect([...parsed].some((src) => src.includes(marker))).toBe(true);
  },
);
