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
      const docs=readFileSync("docs/interaction-authoring.md","utf8");
      const source=docs.split("### Celebrate a recovery")[1].split("json5 check:pass")[1].split(String.fromCharCode(96).repeat(3))[0];
      assert.deepEqual(guide.apply(source,"qwen"),[]);
      for(const state of ["failing","healthy","failing","healthy"]){
        const label="Deploy "+state;
        const display=await until(label);
        assert.equal(motion(display,label).signal.value,state);
        const button=display.lines.flat().find(c=>c.link?.label.includes(label));
        display.commit();
        assert.equal(await guide.activate(button.link.url),null);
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
