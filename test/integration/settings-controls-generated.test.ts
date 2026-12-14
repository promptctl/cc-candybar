// [LAW:verifiable-goals] brandon-settings-coverage-g4p.zoj — the settings
// menu's controls are generated from the `globals` declarations, not
// hand-listed. Measured through the real loader, the real synthesis, the real
// spine and the real derived write gates:
//
//   - every globals field is either controlled or opted out, never both
//     (its row's kind says which: src/config/globals-fields.ts);
//   - every controlled field's control writes its session key through a gate
//     that admits exactly the domain the loader declares for the field;
//   - a global the menu has never seen — a throwaway enum — gets a working
//     control from the same generator, with its option domain and its gate.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { stateGate } from "../helpers/gates";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { SETTINGS } from "../../src/config/setting-projections";
import {
  GLOBAL_FIELDS,
  globalsControlDomain,
} from "../../src/config/globals-fields";
import {
  globalsJson,
  listGlobalsFieldNames,
} from "../../src/config/loader/globals";
import {
  perConfigDomainsFor,
  resolveOptionDomain,
} from "../../src/config/option-domain";
import { settingControl } from "../../src/config/setting-control";
import { menuPageKey, sharedMenuStateKey } from "../../src/config/menu-keys";
import type { ActionDecl } from "../../src/config/action";
import type { ValidatedConfig as DslConfig } from "../../src/config/dsl-types";
import {
  clickUrl,
  effectsOf,
  landsAt,
  recordRender,
  testVerbContext,
} from "../helpers/click";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
const S1 = sessionIdOf("s1");

const ALLOWED = new Set(listResolvablePaletteNames());
const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};
const PAYLOAD = { session_id: "s1", workspace: { current_dir: "/tmp/proj" } };

function load(src: string): DslConfig {
  return parseAndValidate("<user>", src, ALLOWED, DEFAULT_DSL_CONFIG);
}

// The actions of a config that write `key` in the session.
const writersOf = (config: DslConfig, key: string): ActionDecl[] =>
  Object.values(config.actions).filter(
    (a) => "set" in a && (a as { set: string }).set === key,
  );

describe("every globals field is controlled or opted out", () => {
  const controlled = Object.values(SETTINGS).map((row) => row.configKey);
  // A `text` row is free text no control fits; a `config` row is set in the
  // config file alone (Brandon cut colorCompatibility's control,
  // brandon-menu-ia-q30.5y4).
  const optedOut = Object.entries(GLOBAL_FIELDS)
    .filter(([, row]) => row.kind === "text" || row.kind === "config")
    .map(([field]) => field);

  test("the two lists partition the globals fields", () => {
    expect([...controlled, ...optedOut].sort()).toEqual(
      [...listGlobalsFieldNames()].sort(),
    );
  });

  test("an opted-out field has no control: nothing on the bar writes it", () => {
    const config = load("{}");
    for (const field of optedOut) {
      expect(writersOf(config, field)).toEqual([]);
    }
  });
});

describe("each controlled field's control is generated from its declared domain", () => {
  const config = load("{}");
  const perConfig = perConfigDomainsFor(config);
  // What the LOADER accepts for each field, read from its emitted schema —
  // the other interpreter of the field's spec.
  const accepted = (
    globalsJson() as {
      properties: Record<
        string,
        { enum?: string[]; type?: string; minimum?: number; maximum?: number }
      >;
    }
  ).properties;

  for (const [name, row] of Object.entries(SETTINGS)) {
    test(`${name}: its control's gate is the domain globals.${row.configKey} declares`, () => {
      const domain = globalsControlDomain(row.configKey);
      if (domain === "text") throw new Error(`${name} is free text`);
      // The control offers exactly what the loader accepts for the field.
      const schema = accepted[row.configKey]!;
      if (schema.enum !== undefined) {
        expect("from" in (domain as object)).toBe(true);
        const { from } = domain as { from: string | readonly string[] };
        expect(resolveOptionDomain(from, perConfig).members).toEqual(
          schema.enum,
        );
      } else if (schema.type === "boolean") {
        expect(domain).toBe("bool");
      } else if (schema.type === "integer") {
        expect(domain).toMatchObject({
          min: schema.minimum,
          max: schema.maximum,
        });
      }
      // A control per setting — its ring's action ranging the declared
      // domain — and a ↺ that resets its config field.
      const writers = writersOf(config, row.sessionKey);
      expect(writers.length).toBeGreaterThan(0);
      if (typeof domain === "object" && "multiple" in domain) {
        expect(writers).toContainEqual({
          set: row.sessionKey,
          toggleMember: true,
        });
      } else if (typeof domain === "object" && !("min" in domain)) {
        const declared = "from" in domain ? domain.from : domain.themes;
        expect(writers).toContainEqual(
          expect.objectContaining({ set: row.sessionKey, from: declared }),
        );
      }
      expect(
        Object.values(config.actions).some(
          (a) => "reset" in a && a.reset === row.configKey,
        ),
      ).toBe(true);
      const gate = stateGate(config);
      const admit = (value: string) => gate.validate(row.sessionKey, value);
      if (domain === "bool") {
        expect(admit("true").ok).toBe(true);
        expect(admit("false").ok).toBe(true);
        expect(admit("yes").ok).toBe(false);
      } else if ("multiple" in domain) {
        expect(admit("shimmer+wheel")).toEqual({
          ok: true,
          value: "shimmer+wheel",
        });
        expect(admit("bar").ok).toBe(false);
        expect(admit("wheel+unknown").ok).toBe(false);
      } else if (!("min" in domain)) {
        const { members } = resolveOptionDomain(
          "from" in domain ? domain.from : domain.themes,
          perConfig,
        );
        expect(members.length).toBeGreaterThan(0);
        for (const member of members) expect(admit(member).ok).toBe(true);
        expect(admit("no-such-member").ok).toBe(false);
      } else {
        // A range gate clamps a value past its bound into the range.
        expect(admit(String(domain.max + 5))).toEqual({
          ok: true,
          value: String(domain.max),
        });
        expect(admit(String(domain.min))).toEqual({
          ok: true,
          value: String(domain.min),
        });
      }
    });
  }
});

describe("a global the menu has never seen gets its control from the generator", () => {
  // A throwaway enum global: its declaration, fed through the SAME generator
  // the settings menu builds every control with, into a real config.
  // The list joins an accordion of its own, keyed as the menu keys one.
  const LIST = sharedMenuStateKey("zoomList");
  const control = settingControl(
    { label: "🧪", domain: { from: ["low", "mid", "high"] } },
    "zoom",
    "zoom",
    "apply.zoom",
    LIST,
  );
  const { actions } = control;

  test("an enum becomes a picker over exactly its members", () => {
    expect(control.kind).toBe("picker");
    // The setting's own write, from exactly the declared members — beside it
    // only the list's machinery: its toggle, its page cursor, and the one
    // click opening it at the first page.
    expect(actions["apply.zoom"]).toEqual({
      set: "zoom",
      from: ["low", "mid", "high"],
    });
    const writes = Object.values(actions).flatMap((a) =>
      "set" in a ? [a.set] : [],
    );
    expect(new Set(writes)).toEqual(
      new Set(["zoom", LIST, menuPageKey(LIST)]),
    );
  });

  test("the picker names the current member between its arrows, lists every member, and its gate admits exactly them", async () => {
    if (control.kind !== "picker") throw new Error("not a picker");
    // The list is a row of the body the control opens; here it is laid as the
    // next row, open, so both render.
    // The generator's declarations are synthesized, as the settings menu's
    // are, so they join beneath the file: its page cursor sits in a namespace
    // no file may author.
    const config = parseAndValidate(
      "<user>",
      `{
      variables: ${JSON.stringify({
        zoom: { kind: "state", key: "zoom", default: "mid" },
      })},
      segments: {
        zoomer: { template: ${JSON.stringify(control.template)} },
        zoomlist: { template: ${JSON.stringify(control.list.rows[0])} },
      },
      root: { v: ['zoomer', 'zoomlist'] },
    }`,
      ALLOWED,
      {
        ...DEFAULT_DSL_CONFIG,
        variables: {
          ...DEFAULT_DSL_CONFIG.variables,
          ...control.variables,
          [LIST]: { kind: "state", key: LIST, default: "apply.zoom" },
        },
        actions: { ...DEFAULT_DSL_CONFIG.actions, ...actions },
      },
    );
    const sessionState = new SessionState();
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
    const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp/proj"));
    const render = () =>
      drawPayload(config, compiled, store, registry, PAYLOAD, instantOf(new Date()), OPTS).frame;
    const gate = stateGate(config);
    expect(gate.validate("zoom", "high").ok).toBe(true);
    expect(gate.validate("zoom", "max").ok).toBe(false);
    const out = render();
    const [trigger, list] = textOf(out).split("\n");
    // The control names the setting; the list is where the members are.
    expect(trigger).toContain("◀ 🧪 ▶");
    expect(trigger).not.toMatch(/low|high/);
    expect(list).toMatch(/low mid high/);
    // The list draws no ✕ of its own: the body it is a row of closes it.
    expect(list).not.toContain("✕");
    // The label is the list's toggle: open here, so its click closes it.
    expect(
      linkUrls(out).some((u) =>
        effectsOf(u).some(
          (e) => landsAt(config, e, LIST, "closed"),
        ),
      ),
    ).toBe(true);
    const high = linkUrls(out).find((u) =>
      effectsOf(u).some((e) => landsAt(config, e, "zoom", "high")),
    );
    recordRender(sessionState, S1);
    await clickUrl(high!, testVerbContext(sessionState, undefined, config));
    expect(sessionState.get(S1, "zoom")).toBe("high");
  });
});
