import { probeGuide } from "../helpers/pages-site";

jest.setTimeout(60_000);

// [LAW:behavior-not-structure] Start with the published layouts and drive
// their real data files, including a second visit with a different signal.
test("the published plugins bind recovery to the deployment or the health reading", () =>
  probeGuide(
    `
      guide.installPlugin("deploy",examples.plugins.deploy);
      assert.deepEqual(guide.apply(example("plugin-deploy.json5"),"qwen"),[]);
      for(const [state,release] of [["failing","r62"],["healthy","r63"],["healthy","r64"]]){
        guide.setData("deploy",JSON.stringify({env:"production",state,release}));
        const display=await until(release);
        assert.deepEqual(motion(display,release).signal,{
          name:"deploy/production",value:state,
          on:{from:"failing",to:"healthy",effects:["flash","recoil","reflection"]}
        });
        display.commit();
      }
    `,
    `
      guide.installPlugin("service",examples.plugins.service);
      assert.deepEqual(guide.apply(example("plugin-service.json5"),"qwen"),[]);
      for(const [status,probes] of [[503,1],[200,2],[200,3]]){
        const project={state:"running",warnings:1,errors:0,passed:2,failed:2,status,probes,failures:1,detail:""};
        guide.setData("service",JSON.stringify(project));
        const display=await until("/health "+status+" · 1/"+probes);
        assert.deepEqual(motion(display,"/health").signal,{
          name:"health",value:"running/"+status,
          on:{from:"running/503",to:"running/200",effects:["flash","recoil","reflection"]}
        });
        display.commit();
      }
    `,
    `
      const config={
        globals:{renderer:"web",startupAnimation:"forwardTypeIn"},
        actions:{move:{settings:[{key:"renderer",value:"juiced"},{key:"candybar.switchAnimation",value:"shatter"}]}},
        segments:{go:{template:'{{ action "move" "Move" }} {{ .startupAnimation.shown }}/{{ .switchAnimation.shown }}'}},
        root:{h:["go"]},
      };
      assert.deepEqual(guide.apply(JSON.stringify(config),"qwen"),[]);
      const start=await draw();
      assert.ok(start.window);
      assert.equal(start.switchAnimation,"letters");
      assert.match(text(start), /forwardTypeIn\\/letters/);
      start.commit();
      const target=start.lines.flat().find(cell=>cell.runs.some(r=>r.text.includes("Move")));
      assert.equal(await guide.activate(target.link.url),null);
      const next=await draw();
      assert.ok(!next.window);
      assert.equal(next.switchAnimation,"shatter");
      assert.match(text(next), /forwardTypeIn\\/shatter/);
      next.commit();
    `,
  ));

// [LAW:behavior-not-structure] The browser painter's unit tests stand on
// three facts about the real guide: a settled view asks for no next change, a
// glyph inside an action holds still while a plain one moves, so motion never
// changes a clickable run or forces a fitted render, and hiding the tab ends
// the display, which is what stops its motion.
test("the guide's sampler settles to no deadline, keeps actions still while glyphs move, and a hidden tab ends the display", () =>
  probeGuide(`
    const now = Date.now;
    let time = 1_800_000_000_000;
    Date.now = () => time;
    guide.apply(JSON.stringify({ globals: { renderer: "web", effect: "none", webTransitions: false }, root: { h: ["model"] } }), 0);
    const still = await draw();
    still.commit();
    assert.equal(Number.isFinite(still.window.nextChangeMs()), false);
    assert.equal(still.window.sample(), undefined);

    guide.apply(JSON.stringify({
      globals: { renderer: "web", effect: "none", webTransitions: true },
      actions: { go: { settings: [{ key: "renderer", value: "web" }] } },
      segments: { busy: { template: '{{ action "go" (printf "%s go" rendererSpinner) }} {{ rendererSpinner }} idle' } },
      root: { h: ["busy"] },
    }), 0);
    const spinning = await draw();
    spinning.commit();
    const fitted = spinning.lines.flat().flatMap(c => c.runs);
    const action = fitted.findIndex(r => r.clickable && r.text.endsWith(" go"));
    const plain = fitted.findIndex((r, i) => i > action && /^[\\u2800-\\u28ff]$/u.test(r.text));
    assert.ok(action >= 0 && plain > action, JSON.stringify(fitted.map(r => r.text)));
    const glyphs = new Set();
    for (let k = 0; k < 10; k++) {
      time += 100;
      const runs = spinning.window.sample().rows.flatMap(r => r.runs);
      assert.equal(runs.length, fitted.length);
      runs.forEach((run, i) => {
        if (fitted[i].clickable || run.clickable) assert.equal(run.text, fitted[i].text);
      });
      glyphs.add(runs[plain].text);
    }
    assert.ok(glyphs.size > 1, "the plain spinner never moved");
    // The browser painter stops in a hidden tab because hiding ends this.
    guide.showing(false);
    assert.equal(spinning.current(), false);
    guide.showing(true);
    Date.now = now;
  `));
