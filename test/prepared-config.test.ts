// A prepared config draws as a session does: its sample is bound before the
// draw waits on what the bind started.

import fs from "node:fs";
import path from "node:path";

import { homeLayer } from "../src/config/dsl-loader";
import { textOf } from "../src/render/frame";
import { registrySubscriptions } from "../src/renderer/render-cache";
import { instantOf } from "../src/utils/instant";
import {
  prepareConfig,
  settleSample,
} from "../scripts/lib/draw-fixtures/prepared-config";
import { WORLD } from "./helpers/host";
import { expectClean, renderConfig, withTempConfig } from "./helpers/config-fixture";

// A prepare binds and settles, and the config's first draw is then the
// caller's: what that draw finds is reported by it, as any draw's is.
test("a prepared config has not drawn, and its first draw reports what it finds", async () => {
  await withTempConfig(
    `{
      segments: { probe: { template: '{{ fail "boom" }}' } },
      root: { h: ['probe'] },
    }`,
    async (file) => {
      const at = instantOf(new Date());
      using prepared = await prepareConfig(
        WORLD,
        [homeLayer(file)],
        path.dirname(file),
        [],
        at,
      );
      const sample = await settleSample(prepared, prepared.effective(), 200, at);
      expect(sample.drawn()).toBe(false);
      const drew = sample.draw(at);
      expect(sample.drawn()).toBe(true);
      expect(drew.failures.join("\n")).toContain("boom");
    },
  );
});

// [LAW:no-ambient-temporal-coupling] Every run a sample needs starts in its
// bind, so the settle waits on all of them and a draw moves no subscription:
// a prepare that draws nothing leaves no run for the first draw to start
// unwaited.
test("a draw starts no source run the bind did not", async () => {
  await withTempConfig("", async (file) => {
    const cwd = path.dirname(file);
    const source = path.join(cwd, "reading.txt");
    fs.writeFileSync(source, "current reading");
    fs.writeFileSync(file, `{
      variables: {
        columns: { kind: 'input', path: 'term.cols', type: 'number' },
        reading: {
          kind: 'file', path: ${JSON.stringify(source)}, default: 'waiting',
          cache: { depends_on: ['columns'] },
        },
      },
      segments: { probe: { template: 'cols={{ .columns }} {{ .reading }}' } },
      root: { h: ['probe'] },
    }`);
    const at = instantOf(new Date());
    using prepared = await prepareConfig(
      WORLD,
      [homeLayer(file)],
      cwd,
      [],
      at,
    );
    const sample = await settleSample(prepared, prepared.effective(), 120, at);
    const bound = registrySubscriptions(prepared.registry);
    expect(bound).not.toEqual([]);
    sample.draw(at);
    expect(registrySubscriptions(prepared.registry)).toEqual(bound);
  });
});

// [LAW:behavior-not-structure] The file first names a run when the sampled
// width is bound. A draw that waited too early still shows the fallback.
test("a prepared sample draws the file value keyed on its bound width", async () => {
  await withTempConfig("", async (file) => {
    const cwd = path.dirname(file);
    const source = path.join(cwd, "reading.txt");
    fs.writeFileSync(source, "current reading");
    fs.writeFileSync(file, `{
      variables: {
        columns: { kind: 'input', path: 'term.cols', type: 'number' },
        reading: {
          kind: 'file', path: ${JSON.stringify(source)}, default: 'waiting',
          cache: { depends_on: ['columns'] },
        },
      },
      segments: { probe: { template: 'cols={{ .columns }} {{ .reading }}' } },
      root: { h: ['probe'] },
    }`);
    const outcome = expectClean(
      "keyed sample",
      await renderConfig(WORLD, file, cwd),
    );
    expect(textOf(outcome.rendered)).toContain("cols=200 current reading");
  });
});
