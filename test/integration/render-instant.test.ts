// [LAW:verifiable-goals] brandon-effects-2gka.m0t: a render is drawn at ONE
// instant, the one its caller hands drawDsl, and every time read inside it —
// a segment template's `now`, a template variable's `now`, a `time` variable —
// reads that instant and nothing else.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import type { Frame, Run } from "../../src/render/frame";
import { SessionState } from "../../src/renderer/session-state";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { instantOf, type Instant } from "../../src/utils/instant";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 1,
  width: Number.POSITIVE_INFINITY,
};

// Two segments read the time three ways each; a third reads none.
const CONFIG = parseAndValidate(
  "<test>",
  `{
    variables: {
      "epoch.var": { kind: "template", template: "{{ unixEpoch now }}" },
      "clock.var": { kind: "time", layout: "15:04:05" },
    },
    segments: {
      stamp: { template: '[{{ unixEpoch now }}|{{ unixEpoch now }}|{{ .epoch.var }}]' },
      clock: { template: '<{{ date "15:04:05" now }}|{{ .clock.var }}>' },
      still: { template: "unchanging" },
    },
    root: { h: ["stamp", "clock", "still"] },
  }`,
);

// The fixture renders these instants in its explicit UTC region.
const A = new Date("2026-06-04T12:34:56Z");
const B = new Date("2026-06-04T12:34:57Z");
const epochOf = (d: Date): string => String(Math.floor(d.getTime() / 1000));

function renderer(): {
  readonly render: (at: Instant) => Frame;
  readonly dispose: () => void;
} {
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  const compiled = registerDslConfig(CONFIG, registry, withoutCheckout("/tmp"));
  return {
    render: (at) =>
      drawPayload(CONFIG, compiled, store, registry, {}, at, OPTS).frame,
    dispose: () => registry.dispose(),
  };
}

describe("a render is drawn at the instant its caller hands it", () => {
  test("{{ unixEpoch now }} is the injected instant", () => {
    const { render, dispose } = renderer();
    try {
      expect(textOf(render(instantOf(A)))).toContain(`[${epochOf(A)}|`);
    } finally {
      dispose();
    }
  });

  test("every time read in one render reads the one instant — segment and variable alike", () => {
    const { render, dispose } = renderer();
    try {
      const text = textOf(render(instantOf(A)));
      expect(text).toContain(`[${epochOf(A)}|${epochOf(A)}|${epochOf(A)}]`);
      expect(text).toContain("<12:34:56|12:34:56>");
    } finally {
      dispose();
    }
  });

  test("two renders at different instants differ only where a template reads the time", () => {
    const { render, dispose } = renderer();
    try {
      const atA = render(instantOf(A));
      const atB = render(instantOf(B));
      const movedOn = (run: Run): Run => ({
        ...run,
        text: run.text.replaceAll(epochOf(A), epochOf(B)).replaceAll("12:34:56", "12:34:57"),
      });
      expect(atB.rows).not.toEqual(atA.rows);
      expect(atB.rows).toEqual(
        atA.rows.map((row) => ({ ...row, runs: row.runs.map(movedOn) })),
      );
      // And back: nothing the first render computed is kept past its instant.
      expect(render(instantOf(A)).rows).toEqual(atA.rows);
    } finally {
      dispose();
    }
  });
});

// brandon-unfiled-3248.8ro6 step 3: the payload stores instants, and what they
// say relative to now is the draw's — so a frame drawn after the read that
// stored them shows the age and the ETA it is drawn at.
describe("a stored instant is read against the frame's instant", () => {
  const BUNDLED = parseAndValidate(
    "<test>",
    `{
      segments: {
        ages: { template: "{{ .git.timeSinceCommit }}s {{ .block.etaMinutes }}m" },
      },
      root: { h: ["ages"] },
    }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );
  const AT = 1_700_000_000;
  // Committed a minute before AT; 20% of a 5 h window used in its first hour.
  const PAYLOAD = {
    session_id: "s",
    git: { committedAt: AT - 60 },
    block: { nativeUtilization: 20, resetsAt: AT + 4 * 3600 },
  };

  test("one payload, two frames: each draws its own age and ETA", () => {
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    try {
      const compiled = registerDslConfig(BUNDLED, registry, withoutCheckout("/tmp"));
      const draw = (sec: number): string =>
        textOf(
          drawPayload(
            BUNDLED,
            compiled,
            store,
            registry,
            PAYLOAD,
            instantOf(new Date(sec * 1000)),
            OPTS,
          ).frame,
        );
      expect(draw(AT)).toContain("60s 240m");
      // An hour on, nothing re-read: an hour older, and the same use over two
      // hours reaches the cap later.
      expect(draw(AT + 3600)).toContain("3660s 480m");
    } finally {
      registry.dispose();
    }
  });

  test("no commit date reads as no age, and an unused window as no ETA", () => {
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    try {
      const compiled = registerDslConfig(BUNDLED, registry, withoutCheckout("/tmp"));
      expect(
        textOf(
          drawPayload(
            BUNDLED,
            compiled,
            store,
            registry,
            { session_id: "s" },
            instantOf(new Date(AT * 1000)),
            OPTS,
          ).frame,
        ),
      ).toContain("0s -1m");
    } finally {
      registry.dispose();
    }
  });
});

describe("the git label expires at its next visible age", () => {
  const now = 1_800_000_000;
  const render = (age: number, options: {
    template?: string; helpers?: Record<string,string>;
    variables?: object; enabled?: boolean;
  } = {}) => {
    const cfg = parseAndValidate("<commit-age>", JSON.stringify({
      helpers:options.helpers, variables:options.variables,
      segments:{clockAge:{template:options.template ?? '{{ template "gitAge" . }}',
        settings:{age:{label:"age",domain:"bool",default:options.enabled ?? true}}}},
      root:{h:["clockAge"]},
    }), undefined, DEFAULT_DSL_CONFIG);
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    try {
      const compiled = registerDslConfig(cfg, registry, withoutCheckout("/tmp"));
      const frame = drawPayload(cfg, compiled, store, registry,
        {session_id:"s", git:{committedAt:now-age}}, instantOf(new Date(now*1000)), OPTS).frame;
      return {text:textOf(frame), until:frame.nextChange};
    } finally { registry.dispose(); }
  };
  test.each([
    [59, "59s", 1], [90,"1m",30], [3599,"59m",1], [7201,"2h",3599],
    [86401,"1d",86399], [604801,"1w",604799],
  ] as const)("age %d shows %s for %d seconds", (age,label,remaining) => {
    const frame = render(age);
    expect(frame.text).toContain("◷ " + label);
    expect(frame.until).toBe(now+remaining);
  });
  test("hidden or missing ages stay still, and a future commit first displays at one second old", () => {
    expect(render(90,{enabled:false}).until).toBe(Infinity);
    expect(render(now).until).toBe(Infinity);
    expect(render(-30).until).toBe(now+31);
  });
  test("authored formatters and variables retain their argument and their deadlines", () => {
    const drawn=render(7201,{helpers:{formatTimeSince:"{{ . }} raw seconds"}});
    expect(drawn.text).toContain("7201 raw seconds");
    expect(drawn.until).toBe(now+1);
    const literal=render(7201,{variables:{"git.timeSinceCommit":{kind:"literal",value:125}}});
    expect(literal.text).toContain("◷ 2m");
    expect(literal.until).toBe(Infinity);
    const declaration = DEFAULT_DSL_CONFIG.variables["git.timeSinceCommit"];
    const typed = render(7201, {variables:{"git.timeSinceCommit":{...declaration,type:"boolean"}}});
    expect(typed.text).toContain('Cannot cast "7201"');
    const fallback = render(7201, {variables:{
      "git.committedAt":{kind:"input",path:"session_id",type:"number"},
      "git.timeSinceCommit":{...declaration,default:125},
    }});
    expect(fallback.text).toContain("◷ 2m");
    const supplied = render(7201,{template:'{{ template "gitAge" (dict "settings" (dict "age" true) "git" (dict "timeSinceCommit" 125)) }}'});
    expect(supplied.text).toContain("◷ 2m");
    expect(supplied.until).toBe(Infinity);
  });
});
