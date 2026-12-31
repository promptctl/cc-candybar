import { DOOR_CLOSE_GLYPH } from "../../src/config/glyph-library";
import path from "node:path";
import { testDir } from "../helpers/test-end";
import { buildSite, probed, probeGuide } from "../helpers/pages-site";

jest.setTimeout(60_000);

test("the guide honors reduced motion for each display until its own switch is set", async () => {
  const out = testDir("ccb-guide-motion-");
  buildSite([out]);
  await probed(`
    import assert from "node:assert/strict";
    globalThis.matchMedia = query => ({ matches: query === "(prefers-reduced-motion: reduce)" });
    const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
    guide.scenario.pause();
    for (const [globals, expected] of [
      [{}, "false/false/false"],
      [{ renderer: "juiced" }, "false/false/false"],
      [{ webTransitions: true }, "true/false/true"],
      [{ juicedTransitions: true }, "false/true/false"],
    ]) {
      const config = { globals, segments: { flags: { template:
        "motion={{ .webTransitions.effective }}/{{ .juicedTransitions.effective }}/{{ .transitions.effective }}" } }, root: { h: ["flags"] } };
      assert.deepEqual(guide.apply(JSON.stringify(config), "qwen"), []);
      const display = await guide.render({width:120,rows:40});
      const text = display.lines.flat().flatMap(c => c.runs.map(r => r.text)).join("");
      assert.ok(text.includes("motion=" + expected), text);
      display.commit();
    }
    process.exit(0);
  `);
});

test("the mounted panel and terminal report the current pointer and reading", () => {
  return probeGuide(`
    // [LAW:behavior-not-structure] A deadline can replace an action while
    // the same preview is mounted and the pointer has stayed in place.
    let time = 1_800_000_000_000;
    Date.now = () => time;
    guide.apply(JSON.stringify({
      globals: {renderer:"web",effect:"none",webTransitions:false},
      actions: {
        first:{copy:"one", on:{right:"second"}},
        second:{copy:"two"},
      },
      segments:{reading:{template:'{{ realtimeFrames 1 (action "first" "first") 1 (action "second" "other") }} hover=[{{ .hover }}] down=[{{ .mouseDown }}]'}},
      root:{h:["reading"]},
    }), "qwen");
    const display = await draw();
    const web = display.window;
    const pointer = {hover:"first",mouseDown:true};
    const over = web.view(pointer);
    assert.ok(text(over).includes("first hover=[first] down=[first]"),text(over));
    assert.equal(reading(over,"hover").value.trim(),"first hover=[first] down=[first]");
    over.commit();
    const at = {row:0,run:over.rows[0].runs.findIndex(r=>r.action==="first")};
    const press = {kind:"press",at,button:2,revision:1,ctrl:false,alt:false,shift:false};
    const right = web.link(over.target(press));
    assert.equal(right.description,"copy two");
    assert.equal(right.url,over.lines.flat().find(cell=>cell.link?.label==="first").link.gestures.right);
    time += 1000;
    const later = web.view(pointer);
    assert.ok(text(later).includes("other hover=[first] down=[first]"),text(later));
    assert.notEqual(later.rows[0].runs[at.run].binding,over.rows[0].runs[at.run].binding);
    assert.equal(later.target(press),undefined);
    guide.showing(false);
    later.commit();
    assert.equal(display.current(),false);
  `, `
    guide.apply(JSON.stringify({
      globals: {renderer:"juiced",juicedTransitions:false},
      segments:{ reading:{ template:'{{ printf "hover=[%s] down=[%s]" .hover .mouseDown }}' } },
      root:{ h:["reading"] },
    }), "qwen");
    const first = await until("hover=[] down=[]");
    first.commit();
    await guide.hover({ hover: "act" });
    const over = await until("hover=[act] down=[]");
    over.commit();
    await guide.hover({ hover: "act", mouseDown: true });
    (await until("hover=[act] down=[act]")).commit();
    await guide.hover({ hover: "act", mouseDown: false });
    (await until("hover=[act] down=[]")).commit();
    guide.showing(false);
    guide.showing(true);
    const restored = await until("hover=[] down=[]");
    assert.ok(restored.current() && !over.current());
  `);
});

test("a visitor can compare sessions, edit and export the running guide's configuration", () => {
  return probeGuide(`
      const click = async (display, name) => {
        const item = display.lines.flat().find(c => c.link && c.runs.map(r => r.text).join("").trim() === name);
        assert.ok(item, "no " + name + " on " + text(display));
        assert.equal(await guide.activate(item.link.url), null);
        return draw();
      };
      // [LAW:behavior-not-structure] Sample the installed WebKit reader
      // on a fixed wall clock. No other event supplies these intermediate colours.
      const now = Date.now;
      Date.now=()=>1_800_000_000_000;
      guide.apply('{globals:{effect:"wheel",webTransitions:false},root:{h:["model"]}}',"qwen");
      const moving=(await draw()).window.view({hover:null});
      moving.commit();
      const colors=ms=>moving.canvas.sample(moving.sampledAt+ms)?.rows.flatMap(r=>r.runs.map(s=>[s.fg,s.bg]));
      const start=colors(0);
      assert.ok(start?.length);
      // A wheel turns once in 907 seconds. A short interval can round to
      // the same RGB values at some phases, so sample a larger turn.
      const later=colors(60_000);
      assert.ok(later?.length);
      assert.notDeepEqual(later,start);
      Date.now=now;
      use("session", 27);
      const opened = await click(await until("Finding the race"), "🍫");
      const menu = opened.window.view({hover:null});
      assert.ok(menu.menu);
      assert.ok(menu.rows.some(r=>r.role==="menu"));
      assert.ok(text(opened).includes(${JSON.stringify(DOOR_CLOSE_GLYPH)}));

      use("git", 52);
      const ahead = await until("+1 ?");
      assert.ok(!text(ahead).includes(${JSON.stringify(DOOR_CLOSE_GLYPH)}));
      const detail = await click(ahead, "▸");
      assert.match(text(detail), /9b1e3d5/);
      await click(detail, "◂");
      guide.scenario.seekSeconds(58);
      assert.ok(!text(await until("fix-cache-timer ?")).includes("+1"));

      use("context", 80);
      const warning = await until("save a checkpoint");
      assert.match(text(warning), /12% left/);
      guide.scenario.adjust("context", 79);
      assert.ok(!text(await until("21% left")).includes("save a checkpoint"));
      const warnEarlier = warning.source.replace("default: 20", "default: 30");
      guide.apply(warnEarlier);
      guide.scenario.adjust("context", 75);
      assert.match(text(await until("25% left")), /save a checkpoint/);
      guide.apply(warning.source);
      guide.scenario.seekSeconds(43);
      const compacted = new Intl.NumberFormat().format(13_000);
      await until(compacted);
      for (const broken of ["{bad:", "{root:{h:['missing']}}", "{segments:{x:{template:'{{ if }}'}}}"]) {
        assert.throws(() => guide.apply(broken));
        assert.equal((await draw()).source, warning.source);
      }
      const edit = warning.source.replace("}}% left", "}}% available");
      guide.apply(edit);
      await until("available");
      const exported = strFromU8(new Uint8Array(guide.download().bytes));
      assert.equal(exported, edit);

      use("narrow", 27);
      await until("75% left");
      guide.apply(exported);
      assert.match(text(await draw()), /available/);
  `, `
      const compacted = new Intl.NumberFormat().format(13_000);
      const custom = "// My bar\\n{globals:{palette:'dracula', endcaps:'plain'}, root:{h:['model','context']}}";
      const themed = guide.changeRow(custom, {palette:"gruvbox"});
      const moved = guide.changeRow(themed, {move:"context",anchor:"model",relation:"before"});
      assert.deepEqual(guide.apply(moved, 43), []);
      const bar = await until(compacted);
      assert.deepEqual(guide.describe(bar.source).row, {names:["context", "model"], palette:"gruvbox"});
      assert.ok(bar.source.includes("// My bar") && bar.source.includes("endcaps:'plain'"));
      assert.equal(guide.describe(example("recipes/limits.json5")).row, null);

      assert.equal(guide.describe(moved.replace("endcaps:", "preset:'compact', endcaps:")).row, null);
      assert.equal(guide.describe(moved.replace("root:", "insert:[{seg:'today',after:'model'}],root:")).row, null);

      use("builder", 27);
      const commented = (await draw()).source.replace('"context"', '/* space left */ "context"');
      const withUsage = guide.changeRow(guide.changeRow(commented, {remove:"activity"}), {add:"today",after:"context"});
      assert.ok(withUsage.includes("/* space left */"));
      guide.apply(withUsage);
      const total = text(await until("tokens")).split("☉").pop();
      guide.apply(guide.changeRow(withUsage,{palette:"dracula"}));
      assert.equal(text(await until("tokens")).split("☉").pop(), total, "editing re-billed the same work");

      use("limits", 80);
      await until("91%");
      guide.scenario.adjust("fiveHour", 72);
      assert.match(text(await draw()), /72%/);
  `);
});

test("plugin files update the bar and travel with the applied configuration", () => {
  return probeGuide(`
      for (const [name, files] of Object.entries(examples.plugins)) {
        guide.installPlugin(name, files);
        for (const [filename, text] of Object.entries(files)) assert.equal(text, example("plugins/"+name+"/"+filename));
      }
      assert.deepEqual(guide.apply(example("plugin-deploy.json5")), []);
      await until("staging r42 … rolling");
      guide.setData("deploy",JSON.stringify({env:"production",state:"live"}));
      await until("production ✓ live");
      const recipe = example("plugin-deploy.json5");
      assert.throws(() => guide.apply(recipe.replace("./plugins/deploy", "./missing/deploy")), /missing/);
      assert.equal((await draw()).source, recipe);
      const kit = guide.download();
      assert.equal(kit.filename, "cc-candybar-deploy.zip");
      const files = unzipSync(new Uint8Array(kit.bytes));
      const data = strFromU8(files["plugins/deploy/deploy.json"]);
      const definition = strFromU8(files["plugins/deploy/plugin.json5"]);
      assert.equal(strFromU8(files["config.json5"]), recipe);
      assert.equal(definition, example("plugins/deploy/plugin.json5"));
      assert.deepEqual(JSON.parse(data), {env:"production",state:"live"});
      guide.apply(example("plugin-checks.json5"));
      await until("failed · exit 1");
      guide.setData("checks",JSON.stringify({project:"tidepool",state:"stopped",signal:"SIGINT"}));
      await until("Stopped · SIGINT");
      guide.setData("checks", JSON.stringify({project:"tidepool",state:"passed",code:0,seconds:19}));
      await until("passed in 19s");
      const checked = unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(checked["plugins/checks/run.mjs"]),example("plugins/checks/run.mjs"));
      guide.apply(example("plugin-health.json5"));
      await until("86 ms");
      guide.setData("health", JSON.stringify({env:"staging",status:0,ms:5000,release:""}));
      assert.doesNotMatch(text(await until("unreachable")), /5000 ms/);

      // [LAW:behavior-not-structure] The environment, server release and HTTP
      // result are independent. A green result alone cannot confirm a rollout.
      const release = example("plugin-rollout.json5");
      guide.apply(release);
      guide.setData("health","{}");
      await until("Probe production next");
      guide.setData("health", JSON.stringify({env:"production",status:200,ms:93}));
      await until("Release unknown");
      guide.setData("deploy",JSON.stringify({env:"production",state:"live",release:"r42"}));
      const probe = (release, status=200) => guide.setData("health",JSON.stringify({env:"production",status,ms:93,release}));
      probe("r41");
      await until("Still serving r41");
      probe("",503);
      await until("HTTP 503");
      probe("");
      await until("Release unknown");
      probe("r42");
      await until("✓ HTTP 200 · 93 ms");
      const bundle = unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(bundle["plugins/health/probe.mjs"]),example("plugins/health/probe.mjs"));
      assert.equal(JSON.parse(strFromU8(bundle["plugins/health/health.json"])).release,"r42");
      assert.equal(JSON.parse(strFromU8(bundle["plugins/deploy/deploy.json"])).env,"production");
      assert.equal(bundle["plugins/checks/run.mjs"],undefined);
  `);
});
