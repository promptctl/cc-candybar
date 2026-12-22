import {buildSync} from "esbuild";
import {readFileSync, copyFileSync,writeFileSync} from "node:fs";
import path from "node:path";
import {describeChrome,runChrome} from "../../helpers/chrome-replay";
import {daemonArgs} from "../../../src/daemon/acquire";
import {endpointOf} from "../../../scripts/lib/daemon/wire";
import {frameRequest,renderBody} from "../../helpers/daemon-e2e";
import {TEST_ENV} from "../../helpers/session-environment";
import {spawnIsolatedDaemon} from "../../helpers/spawn-isolated-daemon";
import {stagePanel} from "../../helpers/packaged-webkit";
import {eventually,testDir} from "../../helpers/test-end";

describeChrome("Crosswind",()=>{
  async function visit(light:boolean){
    const site=testDir("crosswind-");
    copyFileSync("examples/crosswind/station.css",path.join(site,"station.css"));
    buildSync({
      entryPoints:["test/browser/crosswind.ts"],outfile:path.join(site,"main.js"),
      tsconfig:"tsconfig.browser.json",bundle:true,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}
    });
    return JSON.parse(await runChrome(site,{
      html:()=>readFileSync("examples/crosswind/index.html","utf8"),
      size:{width:1100,height:820},
      query:light?"?light":"",webgl:light
    }));
  }
  test("the two live hosts wrap, grab and route real actions through failure, retirement and recovery",async()=>{
    const sample=await visit(false);
    expect(sample.idleFrames).toBe(0);
    expect(sample.movingFrames).toBeGreaterThan(0);
    console.info("Crosswind · both DOM views per display frame",sample);
  }, 60000);
  test("both illuminated views agree with the visible ink, water, shadows and active command",async()=>{
    const sample=await visit(true);
    expect(sample.pixels).toEqual([640,255]);
    console.info("Crosswind · headless Chrome",JSON.stringify(sample));
  }, 90000);
});

// [LAW:verifiable-goals] Use the shipped policy and the real panel's
// document. The direct fixture has no terminal to order a window over.
(process.platform==="darwin"?test:test.skip)("the packaged WebKit panel computes and presents the shared light",async()=>{
  const root=testDir("crosswind-light-");
  const script=buildSync({
    entryPoints:["test/browser/motion-light.ts"],bundle:true,write:false,
    format:"iife",globalName:"MotionProbe",target:"es2022",
    tsconfig:"tsconfig.browser.json"
  }).outputFiles[0]!.text;
  const {bundle,show,probe,owner}=stagePanel(root,
    readFileSync("test/fixtures/webkit-background-probe.js","utf8")+"\n"+script);
  const config=path.join(root,"lamp.json");
  writeFileSync(config,JSON.stringify({globals:{renderer:"web",nativeEngine:"webkit"},
    segments:{lamp:{template:"Lamp"}},root:{h:["lamp"]}}));
  const daemon=await spawnIsolatedDaemon("crosswind-panel",env=>({
    bin:process.execPath,args:daemonArgs(path.resolve("dist/index.mjs"),env)
  }));
  const sid="inspection";
  await frameRequest(daemon.sockPath,{
    ...renderBody(sid,root,{},["cc-candybar","--config",config]),
    client:{kind:"node",bundle,source:null},
    env:{...TEST_ENV,CC_CANDYBAR_NAME:"direct"}
  });
  await eventually(()=>/panel sid="inspection" content rows=[1-9]/.test(
    readFileSync(endpointOf(daemon.sockPath).log,"utf8")),"the initial hidden panel");
  expect(await owner(sid,"return panelWork.scriptPolicy()")).toBe("WebAssembly only");
  await show(sid);
  const result=await probe(sid,"return opener.MotionProbe.inspect(document)");
  expect(result).toHaveProperty("pixels");
  console.info("Crosswind · packaged WebKit",result);
},45000);
