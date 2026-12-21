import {buildSync} from "esbuild";
import {readFileSync, copyFileSync} from "node:fs";
import path from "node:path";
import {describeChrome,runChrome} from "../../helpers/chrome-replay";
import {testDir} from "../../helpers/test-end";

describeChrome("Crosswind",()=>{
  test("the two live hosts wrap, grab and route real actions through failure, retirement and recovery",async()=>{
    const site=testDir("crosswind-");
    copyFileSync("examples/crosswind/station.css",path.join(site,"station.css"));
    buildSync({
      entryPoints:["test/browser/crosswind.ts"],outfile:path.join(site,"main.js"),
      tsconfig:"tsconfig.browser.json",bundle:true,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}
    });
    const answer=await runChrome(site,{
      html:()=>readFileSync("examples/crosswind/index.html","utf8"),query:"",
      size:{width:1100,height:820}
    });
    const sample=JSON.parse(answer);
    expect(sample.idleFrames).toBe(0);
    expect(sample.movingFrames).toBeGreaterThan(0);
    console.info("Crosswind · both views per display frame",sample);
  }, 60000);
});
