import { createCcCandybarEngine } from "../../src/template-engine/engine";
import { buildScope, placementScope } from "../../src/template-engine/scope";
import { VariableStore } from "../../src/var-system/store";
import { heldClock } from "../helpers/held-clock";
import { TEST_ENGINE } from "../helpers/test-engine";

const text = (source: string, scope: object) =>
  createCcCandybarEngine(TEST_ENGINE)
    .parse(source)
    .evaluate(scope)
    .map((fragment) => fragment.plain)
    .join("");

function renderScope(): object {
  const store = new VariableStore(heldClock(new Date(0)));
  store.defineBox("git.branch", "string", "main");
  store.defineBox("cwd", "string", "/work");
  return buildScope(store);
}

describe("a placement's template scope", () => {
  const settings = Object.freeze({ label: "shown" });
  const shown = Object.freeze({ label: "drafted" });

  test("reads its settings, its shown settings and every outer name", () => {
    const scope = placementScope(renderScope(), settings, shown);
    expect(
      text(
        "{{ .settings.label }} {{ .shownSettings.label }} {{ .git.branch }} {{ .cwd }}",
        scope,
      ),
    ).toBe("shown drafted main /work");
  });

  test("shows its settings when no draft is given", () => {
    const scope = placementScope(renderScope(), settings);
    expect(text("{{ .shownSettings.label }}", scope)).toBe("shown");
  });

  test("answers hasKey for its own names and outer names alike", () => {
    const scope = placementScope(renderScope(), settings);
    expect(
      text(
        '{{ hasKey . "settings" }} {{ hasKey . "git" }} {{ hasKey . "nope" }}',
        scope,
      ),
    ).toBe("true true false");
  });

  test("an unknown name is a missing field", () => {
    const scope = placementScope(renderScope(), settings);
    expect(() => text("{{ .nope }}", scope)).toThrow();
  });

  test("enumerates as the render's scope does", () => {
    const outer = renderScope();
    expect(Object.keys(placementScope(outer, settings))).toEqual(
      Object.keys(outer),
    );
  });
});
