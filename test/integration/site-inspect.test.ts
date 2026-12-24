import { debugSampleLabel } from "../../src/config/about-labels";
import { ABOUT_GLYPH as ABOUT_BUTTON, DEBUG_CLOSED_GLYPH } from "../../src/config/glyph-library";
import { debugSampleName } from "../../src/config/reserved-names";
import { probeGuide } from "../helpers/pages-site";

jest.setTimeout(60_000);

test("Inspect explains a Debug sample from the declaration that drew it", () => {
  return probeGuide(`
    use("session", 27);
    for (const label of ["🍫", "${ABOUT_BUTTON}", ${JSON.stringify(DEBUG_CLOSED_GLYPH)}, "+16"]) {
      const display = await until(label);
      const item = display.lines.flat().find(c => c.link && c.runs.map(r => r.text).join("").includes(label));
      assert.ok(item, "no " + label + " on " + text(display));
      assert.equal(await guide.activate(item.link.url), null);
    }
    const frame = await until("${debugSampleLabel(0)}");
    const sample = frame.fragments.flat().find(part => part.reading?.name === "${debugSampleName(0)}");
    assert.ok(sample, text(frame));
    assert.equal(sample.reading.explain().code, "${debugSampleLabel(0)}");
  `);
});

test("Inspect traces plain, wrapped and live readings to portable placements independently of links", () => {
  return probeGuide(`
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    const readings = frame => [...new Set(frame.fragments.flat().map(part=>part.reading).filter(Boolean))];
    const raw = {segments:{sample:{template:"one identical long value across wrapped lines"}},
      root:{h:[{seg:"sample",id:"left"},{seg:"sample",id:"right"}]}};
    guide.apply(JSON.stringify(raw),0);
    const narrow = await guide.render({...size,width:20});
    const parts = narrow.fragments.flat().filter(part=>part.reading?.name==="sample");
    assert.ok(parts.length>2);
    const visible = readings(narrow).filter(r=>r.name==="sample");
    assert.deepEqual(visible.map(r=>r.id),["left","right"]);
    assert.notEqual(visible[0].key, visible[1].key);
    for(const reading of visible)
      assert.equal(reading.value.trim().replace(/ +/g," "), raw.segments.sample.template);
    const picked = visible[1].explain();
    assert.equal(picked.origin,"config.json5");
    assert.match(picked.code,/identical/);
    guide.apply(picked.config);
    assert.deepEqual(readings(await draw()).filter(r=>r.name==="sample").map(r=>r.id),["right"]);
    guide.apply(examples.recipes.rollout,27);
    const first = readings(await draw());
    assert.match(first.find(r=>r.name==="model").explain().origin,/Built into/);
    const verify=first.find(r=>r.name==="verify");
    assert.deepEqual(Object.keys(verify.explain().files).sort(),["deploy","health"]);
    const status=first.find(r=>r.name==="plugins.deploy.status");
    assert.match(status.explain().origin,/deploy.*plugin.json5/);
    guide.setData("deploy",JSON.stringify({env:"production",state:"live",release:"r105"}));
    const updated=readings(await until("r105")).find(r=>r.key===status.key);
    assert.match(updated.value,/r105/);
    guide.apply(examples.recipes.context);
    assert.ok(!readings(await draw()).some(r=>r.key===status.key));
    guide.apply(examples.recipes.qwen,"qwen");
    const project={state:"running",warnings:1,errors:0,passed:2,failed:2,status:503,probes:1,failures:1,detail:""};
    guide.setData("service",JSON.stringify(project));
    const tests=readings(await until("2 fail")).find(r=>r.name==="plugins.service.tests");
    assert.equal(tests.motion.signal.value,"2/2");
    const row=tests.explain();
    assert.match(row.code,/webSignal/);
    const kit=unzipSync(new Uint8Array(guide.download(["service"]).bytes));
    guide.installPlugin("service", Object.fromEntries(Object.entries(kit)
      .filter(([path])=>path.startsWith("plugins/service/")&&!path.endsWith("/"))
      .map(([path,bytes])=>[path.slice("plugins/service/".length),strFromU8(bytes)])));
    guide.apply(row.config,0);
    guide.setData("service",JSON.stringify({...project,passed:4,failed:0}));
    const copied=await until("4 pass");
    const checked=readings(copied).find(r=>r.key===tests.key);
    assert.equal(checked.motion.signal.value,"4/0");
    assert.match(copied.ansi(),/pass/);
    assert.doesNotMatch(text(copied),/Stop Qwen|Undo index.html/);

    // Only the inspected value changes. A byte-only follower can keep its
    // previous ANSI, but the browser has to publish the new observation.
    guide.apply(JSON.stringify({
      globals:{ renderer:"juiced", juicedTransitions:false },
      plugins:["./plugins/service/plugin.json5"],
      segments:{ check:{ template:'{{ webSignal "tests" (printf "%v" .plugins.service.data.passed) }}Monitor' } },
      root:"check"
    }),"qwen");
    const probe=async count=>{
      const next=new Promise(resolve=>{
        const unlisten=guide.scenario.subscribe(async ()=>{
          const picture=await draw();
          if(motion(picture,"Monitor")?.signal.value===String(count)){
            unlisten();
            picture.commit();
            resolve(picture);
          }
        });
      });
      guide.setData("service",JSON.stringify({...project,passed:count}));
      return await next;
    };
    const two=await probe(2), three=await probe(3);
    assert.equal(two.ansi(),three.ansi());
    assert.ok(!three.window);
    guide.apply(examples.recipes.qwen,"qwen");
    assert.ok((await draw()).window);
    assert.equal(three.current(),false);
  `);
});

test("motion and Inspect use the same committed xterm columns, including the overwritten edge", () => {
  return probeGuide(`
    import xterm from "@xterm/xterm";
    import unicode from "@xterm/addon-unicode-graphemes";
    import { tsImport } from "tsx/esm/api";
    const { hitMap } = await tsImport("./site/ui/grid.ts",import.meta.url);
    const { placementsOf } = await tsImport("./src/render/sections.ts",import.meta.url);
    const pane={clientLeft:0,clientTop:0,scrollLeft:0,scrollTop:0,getBoundingClientRect:()=>({left:0,top:0})};
    const term=new xterm.Terminal({allowProposedApi:true,cols:64,rows:30});
    term.loadAddon(new unicode.UnicodeGraphemesAddon());
    const grid={
      getBoundingClientRect:()=>({left:0,top:0,width:term.cols,height:term.rows}),
      querySelector:()=>({getBoundingClientRect:()=>({height:1})}),
      closest:()=>pane
    };
    const commit = async display => {
      await new Promise(done=>term.write("\\x1b[2J\\x1b[H\\x1b[?7l"+display.ansi().slice(0,-1).replaceAll("\\n","\\r\\n")+"\\x1b[?7h",done));
      const map=hitMap(term,grid,display,0,()=>true).cells;
      return {map,picture:map.measure()};
    };
    const write = async display => {
      const {map,picture}=await commit(display);
      for(const [y,line] of picture.lines.entries()){
        const row=term.buffer.active.getLine(y);
        assert.equal(line.map(g=>g.text).join(""),row.translateToString(false).slice(0,line.map(g=>g.text).join("").length));
        for(const glyph of line){
          const {x,w}=glyph.box;
          assert.equal(row.translateToString(false,x,x+w),glyph.text);
          assert.deepEqual([x,x+w],[glyph.from,glyph.to]);
        }
      }
      return {map,picture};
    };
    for(const endcaps of ["plain","powerline"]){
      guide.apply(JSON.stringify({globals:{endcaps,padding:1,webTransitions:false},segments:{
        badge:{template:"é界"},prose:{template:"a longer line that will wrap here"}},
        root:{h:[{seg:"badge",id:"a"},{seg:"badge",id:"b"},"prose"]}}),"qwen");
      for (const width of [18,64]){
        term.resize(width,30);
        const {window,...display}=await guide.render({width,rows:30});
        const {picture}=await write(display);
        for(const {reading} of display.fragments.flat()) if(reading)
          assert.ok(placementsOf(picture).has(reading.key),reading.key);
      }
    }
    term.resize(8,30);
    const part=Symbol.for("cc-candybar.window.part");
    const { composeBar } = await tsImport("./src/render/frame.ts",import.meta.url);
    const { panelRows } = await tsImport("./src/bar-window/panel-rows.ts",import.meta.url);
    const styled=async (texts)=>{
      const runs=texts.map((text,i)=>({text,fg:i===1?"default":"#663399",
        bg:text===" "?"default":undefined,link:text==="X"?"https://example.org/":undefined,
        [part]:{kind:"body",key:String(i)}}));
      const frame={depth:"truecolor",rows:[{kind:"bar",runs}]};
      const groups=panelRows(frame)[0].runs.map(run=>({runs:[run]}));
      const fragments=groups.map(({runs})=>({runs}));
      const {map,picture}=await commit({lines:[groups],fragments:[fragments],ansi:()=>composeBar(frame)});
      return {picture,links:groups.map(g=>map.boxes.get(g)),targets:fragments.map(g=>map.boxes.get(g))};
    };
    for(const [texts,x] of [
      [["👩‍💻👩‍💻","界","X"],6],
      [["123456界","界","X"],7],
      [["ab","c\uFEFF","X","Z"],3],
    ]){
      const {picture,links,targets}=await styled(texts);
      assert.equal(term.buffer.active.getLine(0).getCell(x).getChars(),"X");
      assert.deepEqual(placementsOf(picture).get("2").boxes,[{x,y:0,w:1,h:1}]);
      for(const boxes of [links,targets]) assert.deepEqual([boxes[2].left,boxes[2].width],[x,1]);
    }
    term.options.theme={foreground:"#1e192a",background:"#fbf9f3"};
    const reset=await styled(["a","│"," "]);
    assert.equal(reset.picture.lines[0][1].ink,"#1e192a");
    assert.equal(reset.picture.lines[0][2].paper,undefined);
    const edge=["1234567","x","x","界"].map((text,index)=>({
      runs:[{text,clickable:true,attrs:[],[part]:{kind:"body",key:String(index)}}]
    }));
    const repeated=await write({lines:[edge],fragments:[edge],ansi:()=>"1234567xx界\\n"});
    assert.deepEqual(edge.map(group=>repeated.map.boxes.get(group)?.width),[7,undefined,1,undefined]);
    assert.equal(repeated.picture.lines[0].at(-1).part.key,"2");
    assert.equal(repeated.picture.lines[0].at(-1).offset,7);
    for(const [texts,ansi,shown] of [
      [["123456","👩‍💻"],"123456👩‍💻","123456👩‍💻"],
      [["12345","👩‍💻","Q"],"12345👩‍💻Q","12345👩‍💻Q"],
      [["👩‍💻","1234界́"],"👩‍💻1234界́","👩‍💻1234界́"],
      [["a\u00adb","X"],"abX","abX"],
      [["\u0301","X"],"\u0301X","\u0301X"],
    ]){
      const groups=texts.map(text=>({runs:[{text,clickable:false,attrs:[],[part]:{kind:"body",key:text}}]}));
      const result=await write({lines:[groups],fragments:[groups],ansi:()=>ansi+"\\n"});
      assert.equal(result.picture.lines[0].map(g=>g.text).join(""),shown);
      assert.equal(placementsOf(result.picture).size,groups.length);
      assert.equal(result.map.boxes.get(groups[1]).left,placementsOf(result.picture).get(texts[1]).boxes[0].x);
    }
    term.dispose();
  `);
});
