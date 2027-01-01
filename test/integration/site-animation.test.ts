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
      const {window} = await draw();
      const first = window.view({hover:null});
      assert.equal(first.transitions,true);
      assert.equal(typeof first.startupSeed,"number");
      // Measuring another fit does not spend startup. Only acceptance does.
      assert.equal(window.view({hover:null}).startupSeed,first.startupSeed);
      first.commit();
      assert.equal(window.view({hover:null}).startupSeed,undefined);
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
      const panel=start.window.view({hover:null});
      panel.commit();
      const at={row:0,run:panel.rows[0].runs.findIndex(r=>r.action==="move")};
      assert.ok(at.run>=0);
      assert.ok(panel.rows[0].runs[at.run].binding!==undefined);
      const press={kind:"press",revision:1,at,button:0,ctrl:false,shift:false,alt:false};
      assert.equal(panel.target({...press,shift:true}),undefined);
      const target=start.window.link(panel.target(press));
      let departure;
      start.lifetime.addEventListener("abort",()=>{ departure=start.switchAnimation; });
      assert.equal(await guide.activate(target.url),null);
      assert.equal(departure,"shatter");
      const next=await draw();
      assert.ok(!next.window);
      assert.equal(next.switchAnimation,"shatter");
      assert.equal(next.rows[0].role,"bar");
      assert.ok(next.rows[0].runs.some(r=>r.action==="move" && r.binding!==undefined));
      assert.match(text(next), /forwardTypeIn\\/shatter/);
      next.commit();
    `,
  ));

// [LAW:behavior-not-structure] Drive the same canvas the panel receives,
// sampling known instants on its clock without waiting for refreshes.
test("the panel sampler settles to no deadline, keeps actions still while glyphs move, and a hidden tab ends the display", () =>
  probeGuide(`
    const now = Date.now;
    Date.now = () => 1_800_000_000_000;
    guide.apply(JSON.stringify({ globals: { renderer: "web", effect: "none", webTransitions: false }, root: { h: ["model"] } }), 0);
    const still = (await draw()).window.view({hover:null});
    still.commit();
    assert.equal(still.nextChangeMs, Infinity);
    assert.equal(still.canvas.kind, "still");

    guide.apply(JSON.stringify({
      globals: { renderer: "web", effect: "none", webTransitions: true },
      actions: { go: { settings: [{ key: "renderer", value: "web" }] } },
      segments: { busy: { template: '{{ action "go" (printf "%s go" rendererSpinner) }} {{ rendererSpinner }} idle' } },
      root: { h: ["busy"] },
    }), 0);
    const spinning = await draw();
    const panel = spinning.window.view({hover:null});
    panel.commit();
    assert.equal(panel.canvas.kind, "sampled");
    const fitted = panel.rows.flatMap(r => r.runs);
    const action = fitted.findIndex(r => r.clickable && r.text.endsWith(" go"));
    const plain = fitted.findIndex((r, i) => i > action && /^[\\u2800-\\u28ff]$/u.test(r.text));
    assert.ok(action >= 0 && plain > action, JSON.stringify(fitted.map(r => r.text)));
    const glyphs = new Set();
    for (let k = 1; k <= 10; k++) {
      const runs = panel.canvas.sample(panel.sampledAt + k * 100).rows.flatMap(r => r.runs);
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
