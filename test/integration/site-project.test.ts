import { settingPath } from "../helpers/setting-path";
import { probeGuide } from "../helpers/pages-site";

jest.setTimeout(60_000);

const rendererPath = settingPath("renderer").map(({ label }) => label);

test("one xterm keeps a multiline draft, caret and live actions through overlapping logs and reflow", () => {
  return probeGuide(`
    import xterm from "@xterm/xterm";
    import unicode from "@xterm/addon-unicode-graphemes";
    import { tsImport } from "tsx/esm/api";
    const { attachShell }=await tsImport("./site/ui/shell.ts",import.meta.url);
    const { hitMap }=await tsImport("./site/ui/grid.ts",import.meta.url);
    guide.installPlugin("service",examples.plugins.service);
    guide.apply(examples.recipes.qwen,"qwen");
    const term=new xterm.Terminal({allowProposedApi:true,cols:80,rows:18});
    term.loadAddon(new unicode.UnicodeGraphemesAddon());
    const pane={clientLeft:1,clientTop:1,scrollLeft:4,scrollTop:6,getBoundingClientRect:()=>({left:10,top:10})};
    // The offscreen renderer still shows the original rows as the buffer resizes.
    const drawnRows=term.rows;
    const grid={
      getBoundingClientRect:()=>({left:11-pane.scrollLeft,top:11-pane.scrollTop,width:term.cols,height:drawnRows}),
      querySelector:()=>({getBoundingClientRect:()=>({height:1})}),
      closest:()=>pane
    };
    // Exercise the exported ANSI representation against real xterm cells.
    const drawn=async width=>{
      const {window, ...display}=await guide.render({width,rows:18});
      return {display,width,time:null};
    };
    const wide=await drawn(80),narrow=await drawn(36);
    let cols=80, rows=18, painted, resize, opening;
    const commands=[];
    // A turn lasts until this settles. The agent, not the shell, knows
    // whether one is running.
    let turn, running, interrupts=0;
    const agent={
      offer(text){
        if (running) return undefined;
        return ()=>{
          commands.push(text);
          running=Promise.resolve(turn).finally(()=>{running=undefined});
          return running;
        };
      },
      interrupt(){
        if (running) interrupts++;
        return !!running;
      }
    };
    const shell=attachShell(term,agent,(_,initial)=>{
      opening=initial;
      return {cols,rows};
    },
      width=>{resize=width},(display,first)=>painted?.(display,first));
    const buffer=term.buffer.active;
    const row=y=>buffer.getLine(buffer.baseY+y).translateToString(true).replaceAll("\\u00a0"," ");
    const all=()=>Array.from({length:term.rows},(_,i)=>row(i)).join("\\n");
    const waitForFrame=(test)=>new Promise(resolve=>{
      painted=(display,first)=>{if(test(display,first)) resolve(first)};
    });
    try {
      shell.draw(wide);
      shell.write("Doors open in an hour. Nobody can get tickets.", "heading");
      shell.write("Incident");
      const loaded=waitForFrame(display=>display===wide.display);
      shell.begin("");
      const initial=await loaded;
      assert.equal(initial+wide.display.lines.length,term.rows,"the opening bar rests at the bottom");
      assert.equal(buffer.baseY,0,"the opening does not create blank scrollback");
      assert.equal(opening,3,"ticket, incident and prompt");
      const printed=waitForFrame(()=>all().includes("next lin!e"));
      // All of this arrives before xterm completes the first repaint.
      term.input("my draft");
      term.input("\\x1b\\r");
      term.input("next line");
      term.input("\\x1b[D");
      shell.write("WARN  Boot");
      shell.write("Qwen ready");
      term.input("!");
      await printed;
      assert.match(all(),/Incident\\nWARN  Boot\\nQwen ready\\n❯ my draft\\nnext lin!e/);
      assert.equal(buffer.cursorX,9);
      assert.deepEqual(commands,[]);
      const reflowed=waitForFrame(display=>display===narrow.display);
      cols=36;
      shell.draw(narrow);
      const first=await reflowed;
      assert.equal(first+narrow.display.lines.length,term.rows);
      assert.equal(resize,36);
      assert.equal(opening,4,"the opening ticket now occupies two rows");
      assert.equal(row(first-1),"next lin!e");
      assert.equal(row(first-2),"❯ my draft");
      assert.equal(all().split("Boot ·").length,2);
      const targets=hitMap(term,grid,narrow.display,first,()=>true);
      // [LAW:behavior-not-structure] A scrolled terminal still activates
      // the cell beside the prompt, even after the monitor repaints it.
      assert.equal(targets.style.top,first);
      assert.equal(targets.style.left,0);
      const boot=narrow.display.lines.flat().find(cell=>cell.link?.label.startsWith("Boot"));
      const {left,top,width}=targets.cells.boxes.get(boot);
      assert.equal(buffer.getLine(buffer.baseY+first+top).translateToString(false,left,left+width)
        .replaceAll("\\u00a0"," ").trim(),boot.link.label);
      const done=waitForFrame(()=>all().includes("Response"));
      term.input("\\r");
      shell.write("Response");
      await done;
      assert.deepEqual(commands,["my draft\\nnext lin!e"]);
      const recalled=waitForFrame(()=>all().split("next lin!e").length===3);
      term.input("\\x1b[A");
      await recalled;
      assert.equal(all().split("Boot ·").length,2);
      const taller=waitForFrame(display=>display===narrow.display && term.rows===31);
      rows=31;
      shell.paint();
      const last=await taller;
      assert.equal(last+narrow.display.lines.length,term.rows);
      assert.equal(row(last-1),"next lin!e");
      assert.match(all(),/WARN  Boot\\nQwen ready/);
      // A short floating terminal pushes part of the transcript into
      // scrollback. Restoring the workspace must bring that history back.
      const trace=Array.from({length:22},(_,i)=>"request "+i).join("\\n");
      const logged=waitForFrame(()=>all().includes("request 21"));
      shell.write(trace);
      await logged;
      const resizeRows=async height=>{
        const resized=waitForFrame(display=>display===narrow.display && term.rows===height);
        rows=height;
        shell.paint();
        return await resized;
      };
      const previousBase=buffer.baseY;
      await resizeRows(14);
      assert.ok(buffer.baseY>previousBase);
      const restored=await resizeRows(31);
      assert.equal(buffer.baseY,previousBase,"toggling the preview adds no history");
      assert.ok(all().includes(trace),"older and newer output stay together");
      assert.equal(row(restored-1),"next lin!e");
      const extended=waitForFrame((_,first)=>row(first-1)==="more");
      term.input("\\x1b\\r");term.input("more");await extended;
      const shrunk=waitForFrame((_,first)=>row(first-1)==="next lin!e");
      term.input("\\x15");term.input("\\x1b[A");
      await shrunk;
      assert.ok(all().includes(trace));
      assert.equal(buffer.baseY,previousBase,"draft edits preserve the transcript");
      const web=await guide.render({width:cols,rows});
      const visible=waitForFrame(display=>display===web);
      shell.draw({width:cols,display:web,time:null});
      const reserved=await visible;
      assert.equal(row(reserved-1),"next lin!e");
      assert.ok(all().includes(trace));
      assert.equal(row(reserved),"","xterm reserves the web rows without duplicating them");
      const windowMap=hitMap(term,grid,web,reserved,()=>true);
      assert.equal(windowMap.cells,undefined);
    assert.equal(windowMap.style.top,reserved,"the bar stays on its reserved row before the renderer catches up");
      const refreshed={...web};
      const update=waitForFrame(display=>display===refreshed);
      shell.draw({width:cols,display:refreshed,time:null});
      assert.equal(await update,reserved);
      assert.equal(buffer.baseY,previousBase);

      // Hold a real ANSI write while the service and menu change. The
      // old grid must not acquire the new frame's actions, even on resize.
      const cursorBeforeSwitch=buffer.cursorX;
      size.width=cols;
      const activate=async label=>{
        const picture=await until(label);
        const action=picture.lines.flat().find(cell=>cell.link?.label.includes(label));
        assert.ok(action, "missing " + label + " in " + text(picture));
        assert.equal(await guide.activate(action.link.url),null);
      };
      await activate("🍫");
      for (const label of ${JSON.stringify(rendererPath)}) await activate(label);
      await activate("renderer");
      assert.equal(web.transitions,true);
      assert.equal(web.destination,undefined);
      await activate("juiced statusline");
      const stream=await until("≤30 fps");
      assert.ok(!stream.window);
      assert.equal(web.current(),false);
      assert.equal(web.destination,stream.lifetime);
      assert.equal(stream.lifetime.aborted,false);
      assert.equal(stream.transitions,true);
      await activate("✖");
      const write=term.write.bind(term);
      let flush;
      term.write=(chunk,callback)=>{flush=()=>write(chunk,callback);term.write=write};
      shell.draw({display:stream,width:cols,time:null});
      assert.ok(flush);
      shell.write("Test run finished");
      const project={state:"running",warnings:0,errors:0,passed:4,failed:0,status:200,probes:2,failures:1,detail:""};
      guide.setData("service",JSON.stringify(project));
      const healed=await until("4 pass");
      assert.ok(healed.fragments.flat().some(part=>part.reading?.name==="plugins.service.tests"));
      shell.draw({display:healed,width:cols,time:null});
      assert.doesNotMatch(all(),/4 pass/);
      const arrived=waitForFrame(display=>display===healed);
      flush();
      const line=await arrived;
      healed.commit();
      assert.match(all(),/Test run finished\\n❯ my draft\\nnext lin!e/);
      assert.match(all(),/Tests · 4 pass · 0 fail/);
      assert.ok(hitMap(term,grid,healed,line,()=>true).cells.boxes.size);
      assert.equal(buffer.cursorX,cursorBeforeSwitch);
      guide.showing(false);
      assert.equal(healed.current(),false);
      assert.equal(healed.destination,undefined,"a hidden feed is not a renderer switch");
      guide.showing(true);
      const resumed=await until("4 pass");
      assert.ok(resumed.current() && !resumed.window);
      await activate("🍫");
      for (const label of ${JSON.stringify(rendererPath)}) await activate(label);
      await activate("renderer");
      const menu=await until(/WebKit window +Draw/);
      // A delivered request does not prove it was displayed. Retire a real
      // write, reverse again and give the obsolete parser its callback last.
      let acknowledged=0;
      const late={...menu,commit(){ acknowledged++;menu.commit() }};
      flush=undefined;
      term.write=(chunk,callback)=>{flush=()=>write(chunk,callback);term.write=write};
      shell.draw({display:late,width:cols,time:null});
      assert.ok(flush);
      await activate("WebKit window");
      const restoredBar=await draw();
      assert.ok(restoredBar.window,text(restoredBar));
      assert.equal(resumed.current(),false);
      assert.equal(resumed.destination,restoredBar.lifetime);
      shell.draw({display:restoredBar,width:cols,time:null});
      await activate("juiced statusline");
      const reverse=await until("≤30 fps");
      assert.equal(restoredBar.current(),false);
      await activate("WebKit window");
      const chosen=await draw();
      assert.ok(chosen.window && chosen.current());
      assert.equal(reverse.current(),false);
      const final=waitForFrame(display=>display===chosen);
      shell.draw({display:chosen,width:cols,time:null});
      shell.draw({display:restoredBar,width:cols,time:null});
      flush();
      const footer=await final;
      assert.equal(shell.committed,chosen);
      assert.equal(acknowledged,0);
      assert.equal(row(footer),"");
      assert.equal(row(footer-1),"next lin!e");
      assert.equal(buffer.cursorX,cursorBeforeSwitch);
      assert.ok((await draw()).window);

      // The prompt stays live while a turn runs. Enter keeps the next
      // message and says why it did not run; Ctrl+C stops the turn and
      // keeps it; once the turn ends, Enter runs it.
      // The prompt row and the transcript row above it.
      const prompted=(text,above)=>waitForFrame((_,first)=>row(first-1)===text && (above===undefined || row(first-2)===above));
      let release;
      turn=new Promise(resolve=>release=resolve);
      const running=prompted("❯ ","❯ first");
      term.input("\\x15");term.input("first");term.input("\\r");
      await running;
      assert.equal(commands.at(-1),"first");
      const drafted=prompted("❯ second");
      term.input("second");
      await drafted;
      const kept=waitForFrame((_,first)=>row(first-1)==="❯ second" && all().includes("Qwen is busy"));
      term.input("\\r");
      await kept;
      assert.equal(commands.at(-1),"first");
      const stopped=prompted("❯ second","^C");
      term.input("\\x03");
      await stopped;
      assert.equal(interrupts,1);
      // An empty Enter is not a draft. It echoes, with no note about the turn.
      const echoed=prompted("❯ ","❯ ");
      term.input("\\x15");term.input("\\r");
      await echoed;
      release();
      await running;
      const retyped=prompted("❯ second");
      term.input("second");
      await retyped;
      const ran=prompted("❯ ","❯ second");
      term.input("\\r");
      await ran;
      assert.equal(commands.at(-1),"second");
      await running;
      // With nothing running, Ctrl+C clears the draft and stops nothing.
      const typed=prompted("❯ third");
      term.input("third");
      await typed;
      const cleared=prompted("❯ ","^C");
      term.input("\\x03");
      await cleared;
      assert.equal(interrupts,1);
    } finally {
      shell.close();
    }
  `);
});

test("the exported supervisor keeps controls and startup evidence when its port is taken", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    import { spawn, execFile } from "node:child_process";
    import { createServer } from "node:net";
    import { once } from "node:events";
    import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { dirname, join } from "node:path";
    import { promisify } from "node:util";
    import { createInterface } from "node:readline";
    guide.installPlugin("service",examples.plugins.service);
    guide.apply(examples.recipes.qwen,"qwen");
    const session=openSession(guide,examples.plugins.service,()=>{});
    try {
      session.agent.tools.save({"app.mjs":"export const greeting='Hello'", "/src/hello world.js":"alert('Hi')"});
    } finally {
      session.close();
    }
    const kit=unzipSync(new Uint8Array(guide.download().bytes));
    const cwd=mkdtempSync(join(tmpdir(),"ccb-afterglow-"));
    const prefix="plugins/service/";
    for (const [path, bytes] of Object.entries(kit)) {
      if (!path.startsWith(prefix)) continue;
      const file=join(cwd,path.slice(prefix.length));
      mkdirSync(dirname(file),{recursive:true});
      writeFileSync(file,bytes);
    }
    const child=spawn(process.execPath,["serve.mjs"],{cwd,stdio:["ignore","pipe","inherit"]});
    const conflict=createServer();
    const control=cmd=>promisify(execFile)(process.execPath,["control.mjs",cmd],{cwd,timeout:4000});
    const read=()=>JSON.parse(readFileSync(join(cwd,"service.json"),"utf8"));
    const log=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    async function waitFor(pattern) {
      for (;;) {
        const {value,done}=await log.next();
        if (done) throw Error("Supervisor exited before "+pattern);
        if (pattern.test(value)) return value;
      }
    }
    try {
      const url=(await waitFor(/^Open http/)).split(" ")[1];
      assert.equal((await fetch(url)).status,200);
      assert.equal(await (await fetch(new URL("/app.mjs",url))).text(),"export const greeting='Hello'");
      assert.equal(await (await fetch(new URL("/src/hello%20world.js",url))).text(),"alert('Hi')");
      await assert.rejects(promisify(execFile)(process.execPath,["serve.mjs"],{cwd,timeout:4000}),/already running/);
      await control("stop");
      assert.equal(read().state,"stopped");
      writeFileSync(join(cwd,"public","new.txt"),"added on disk");
      conflict.listen(Number(new URL(url).port),"127.0.0.1");
      await once(conflict,"listening");
      await control("start");
      const failed=read();
      assert.equal(failed.state,"failed");
      assert.equal(failed.errors,1);
      assert.equal(failed.probes,0);
      assert.match(failed.views.logs,/EADDRINUSE/);
      await control("logs");
      assert.match(await waitFor(/^ERROR/),/EADDRINUSE/);
      await new Promise(resolve=>conflict.close(resolve));
      await control("start");
      assert.equal(read().state,"running");
      assert.equal(read().errors,0);
      assert.equal(await (await fetch(new URL("/new.txt",url))).text(),"added on disk");
      const probe=await fetch(new URL("/health?check=1",url));
      assert.equal(probe.status,503);
      assert.match(probe.headers.get("content-type"),/^application[/]json/);
      await control("server");
      assert.match(read().views.server,/Server running/);
      await waitFor(/^GET .*check=1.*503$/);
      const stopped=once(child,"close");
      child.kill();
      await stopped;
      assert.equal(read().state,"stopped");
      assert.equal(read().detail,"");
    } finally {
      if(conflict.listening) conflict.close();
      if(child.exitCode===null && child.signalCode===null) {
        const closed=once(child,"close");
        child.kill();
        await closed;
      }
      rmSync(cwd,{recursive:true,force:true});
    }
  `);
});

test("a stopped Qwen worker loses the draft, retains reported usage and cannot finish over the next turn", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { Engine, modelRequirement } = await tsImport("./site/ui/engine.ts",import.meta.url);
    const { qwenModels } = await tsImport("./site/activity.ts",import.meta.url);
    const choice = qwenModels.find(model=>model.size==="4B");
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen,"qwen");
    const workers=[];
    const gpu={requestAdapter:async()=>null};
    Object.defineProperty(globalThis,"navigator",{value:{gpu},configurable:true});
    assert.match(await modelRequirement(),/Requires WebGPU/);
    const features=new Set();
    gpu.requestAdapter=async()=>({features});
    assert.match(await modelRequirement(),/shader-f16/);
    features.add("shader-f16");
    const requirement=await modelRequirement();
    assert.equal(requirement,"");
    globalThis.Worker=class {
      constructor(){workers.push(this)}
      postMessage(request){
        this.request=request;
        this.requested?.();
        this.requested=undefined;
      }
      terminate(){this.stopped=true}
      send(data){this.onmessage({data})}
      done(content){this.send({type:"done",content,input:43,output:7})}
      // Advance to the next request on the worker protocol itself.
      advance(content){
        const requested=new Promise(resolve=>this.requested=resolve);
        this.done(content);
        return requested;
      }
    };
    let run,stop,view,agent;
    const output=[];
    const session=openSession(guide,examples.plugins.service,v=>view=v,(p,m,lost)=>new Engine(p,m,lost));
    session.attach(given=>{
      agent=given;
      run=message=>given.offer(message)();
      stop=given.interrupt;
      return {columns:36,begin(){},close(){},write(text){output.push(text)}};
    });
    assert.match(output.join("\\n"),/Chat, build/);
    const first=view.files["index.html"];
    const activate=async label=>{
      const f=await until(label);
      const link=f.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"no control for "+label+" on "+text(f));
      assert.equal(await guide.activate(link.url),null);
    };
    const loggedBefore=output.length;
    await activate("Context");
    assert.match(text(await until("0 / 16,384 tokens")),/✕.*Context  0 \\/ 16,384 tokens/);
    assert.equal(output.length,loggedBefore,"Candybar clicks never write to the terminal");
    await activate("✕");
    await activate("Idle");
    assert.match(text(await until("No tools")),/✕.*No tools/);
    assert.equal(output.length,loggedBefore);
    await activate("✕");
    await until(frame=>!text(frame).includes("No tools"),"closing the Candybar panel");
    assert.equal(workers.length,0);
    const parts=(await draw()).fragments.flat();
    const model=parts.find(f=>f.reading?.name==="model").reading.explain();
    assert.deepEqual(Object.keys(model.files), guide.describe(model.config).plugins);
    const agentReading=parts.find(f=>f.reading?.name==="plugins.service.agent");
    const exported=agentReading.reading.explain();
    assert.equal(exported.isolated,false);
    assert.match(exported.config,/"activity"/);
    // [LAW:behavior-not-structure] A cancelled launch can try again
    // without replacing the project being monitored.
    const loading=session.load(choice);
    assert.equal(workers[0].request.model,"Qwen3.5-4B-q4f16_1-MLC");
    assert.equal(await session.load(qwenModels[0]),false);
    assert.equal(view.model,choice);
    assert.equal(workers.length,1);
    assert.ok(!workers[0].stopped);
    // A start from the cache reads the weights back, then compiles shaders.
    workers[0].send({type:"loading",progress:0.37,stage:{kind:"load"}});
    assert.equal(view.progress,"Loading 37%");
    const loaded=await until("Loading 37%");
    assert.ok(text(loaded).includes(choice.name),text(loaded));
    assert.deepEqual(motion(loaded,"Loading").light,{kind:"fill",fraction:.37});
    assert.equal(motion(loaded,"Context").light.fraction,0);
    loaded.commit();
    assert.equal(motion(await draw(),"Loading").light.fraction,.37);
    assert.equal(view.loaded,false);
    await activate("🍫");
    for (const label of ${JSON.stringify(rendererPath)}) await activate(label);
    await activate("renderer");
    await activate("juiced statusline");
    const pushed=await until("≤30 fps");
    assert.ok(!pushed.window);
    assert.match(text(pushed),/███░░░░░ Loading 37%/);
    assert.match(pushed.ansi(),/Loading 37%/);
    pushed.commit();
    assert.equal(agent.offer("Change the page"),undefined,"a message waits for the model to load");
    assert.ok(agent.offer("/help"),"a manual command never waits for Qwen");
    await activate("Stop Qwen");
    await loading;
    assert.ok(agent.offer("Change the page"));
    assert.equal(agent.interrupt(),false,"nothing is left to stop");
    assert.ok(workers[0].stopped);
    await until("Interrupted");
    await activate("WebKit window");
    assert.ok((await draw()).window);
    await activate("✖");
    assert.equal(motion(await until("Interrupted"),"Interrupted")?.light,undefined);
    assert.equal(view.loaded,false);
    assert.equal(view.progress,"");
    const resume=session.load(choice);
    assert.equal(workers[1].request.type,"load");
    workers[1].send({type:"ready"});
    await resume;
    assert.equal(view.loaded,true);
    assert.equal(motion(await until("Ready"),"Ready")?.light,undefined);
    assert.equal(view.progress,"");
    assert.equal(view.files["index.html"],first);
    await activate("Server running");
    const pending=run("Change the page");
    const old=workers[1];
    assert.deepEqual(old.request.messages,[{role:"user",content:"Change the page"}]);
    old.send({type:"chunk",text:"<run>tools.save('unfinished"});
    assert.equal(motion(await until("Writing"),"Writing").light.kind,"flow");
    assert.equal(view.files["index.html"],first);
    old.done("<run>return tools.onClick('Choose a file', () => 42)</run>");
    await until("Waiting for click");
    assert.equal(view.activation.label,"Choose a file");
    await activate("🍫");
    for (const label of ${JSON.stringify(rendererPath)}) await activate(label);
    await activate("renderer");
    await activate("juiced statusline");
    await until("≤30 fps");
    await activate("✖");
    const active=await until(/[⠀-⣿] Waiting/);
    assert.ok(active.ansi().includes(choice.name),active.ansi());
    assert.match(text(active),/[⠀-⣿] Waiting/);
    const usage=active.current;
    active.commit();
    assert.equal(view.files["index.html"],first);
    assert.equal(workers.length,2);
    const logBeforeClicks=output.length;
    await activate("Waiting");
    assert.match(text(await until("JavaScript pending")),/✕.*JavaScript pending/);
    await activate("✕");
    await until("Tests ·");
    await activate("Tests ·");
    await activate("Run tests");
    await activate("Results");
    assert.match(text(await until("Test · index.html")),/✕.*Test · index\\.html.*FAIL  Ticket link/s);
    await activate("✕");
    await until(frame=>!text(frame).includes("Test · index.html"),"closing test results panel");
    await activate("/health");
    assert.match(text(await until("degraded")),/✕.*GET \\/health.*503.*degraded/s);
    await activate("✕");
    await until("Context");
    await activate("Context");
    const ctxPanel=text(await until("43 / 16,384 tokens"));
    assert.match(ctxPanel,/✕.*Context  43 \\/ 16,384 tokens/);
    assert.doesNotMatch(ctxPanel,/Session total/);
    assert.equal(output.length,logBeforeClicks,"Candybar clicks during work never print to xterm");
    await activate("✕");
    await until(frame=>!text(frame).includes("43 / 16,384"),"closing Context panel");
    const zip=unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(zip["plugins/service/index.html"]),first);
    assert.equal(JSON.parse(strFromU8(zip["plugins/service/service.json"])).agent,undefined);
    await activate("Stop Qwen");
    await pending;
    assert.equal(output.at(-1),"Interrupted");
    assert.ok(old.stopped);
    assert.equal(view.previous,undefined);
    assert.equal(view.page.body,first);
    const logAfterInterrupt=output.length;
    assert.equal(view.activation,undefined);
    await activate("JS interrupted");
    assert.match(text(await until("interrupted before a result")),/✕.*interrupted before a result/);
    assert.equal(output.length,logAfterInterrupt);
    await activate("✕");
    await until(frame=>!text(frame).includes("interrupted before a result"),"closing interrupt panel");
    assert.ok(usage(),"recording activity at the same width keeps the feed");
    await activate("🍫");
    for (const label of ${JSON.stringify(rendererPath)}) await activate(label);
    await activate("renderer");
    await until(/WebKit window +Draw/);
    await activate("WebKit window");
    await activate("✖");
    const follow=run("Try again");
    assert.equal(workers[2].request.model,choice.id);
    old.done("<html>stale</html>");
    stop();
    await follow;
    assert.equal(output.at(-1),"Interrupted");
    assert.equal(view.files["index.html"],first);
    const idle=text(await until("Context 43/16,384"));
    assert.doesNotMatch(idle,/✓ Edit/);
    assert.doesNotMatch(idle,/\\btokens\\b/);
    await activate("Context");
    assert.match(text(await until("43 / 16,384 tokens")),/Context  43 \\/ 16,384 tokens/);
    await activate("✕");
    await until(frame=>!text(frame).includes("43 / 16,384"),"closing Context panel after stop");
    const rejected=run("Try a method that throws");
    const next=workers.at(-1);
    await next.advance("<run>throw new Error('No matches')</run>");
    await until("JS failed");
    assert.match(next.request.messages.at(-1).content,/No matches/);
    next.done("The file is unchanged.");
    await rejected;
    await activate("Context");
    assert.match(text(await until("43 / 16,384 tokens")),/Context  43 \\/ 16,384 tokens/);
    await activate("✕");
    assert.equal(workers.length,4);
    // A worker that reports an error, while generating and then while
    // loading again, leaves a failed reading without light, apart from an
    // interruption and from readiness.
    const broken=run("Change the page");
    workers.at(-1).send({type:"error",message:"GPU device lost"});
    await broken;
    assert.deepEqual(output.slice(-2),["GPU device lost","Send a message to retry, or choose another model."],"one way forward");
    assert.equal(motion(await until("Failed"),"Failed")?.light,undefined);
    assert.doesNotMatch(text(await draw()),/Interrupted|Ready/);
    assert.equal(view.loaded,false);
    const reload=session.load(choice);
    assert.equal(workers.at(-1).request.type,"load");
    // A cold start, in the loader's order: it downloads, reads the weights
    // back from the cache, then compiles shaders. Each stage reports its own
    // progress, so the meter follows each new stage back down rather than
    // holding the last.
    workers.at(-1).send({type:"loading",progress:0,stage:{kind:"load"}});
    workers.at(-1).send({type:"loading",progress:0.12,stage:{kind:"download"}});
    assert.equal(motion(await until("Downloading 12%"),"Downloading").light.fraction,.12);
    workers.at(-1).send({type:"loading",progress:0.4,stage:{kind:"load"}});
    assert.equal(motion(await until("Loading 40%"),"Loading").light.fraction,.4);
    workers.at(-1).send({type:"loading",progress:0.05,stage:{kind:"compile"}});
    assert.equal(motion(await until("Compiling shaders 5%"),"Compiling").light.fraction,.05);
    // A stage the page does not name shows in the loader's own words.
    workers.at(-1).send({type:"loading",progress:0.5,stage:{kind:"unnamed",phrase:"Verifying shards"}});
    await until("Verifying shards 50%");
    workers.at(-1).send({type:"error",message:"Could not fetch the shard"});
    await reload;
    assert.match(output.at(-1)+output.at(-2),/Could not fetch the shard/);
    assert.equal(motion(await until("Failed"),"Failed")?.light,undefined);
    assert.equal(view.loaded,false);
    assert.equal(view.progress,"");
    assert.equal(workers.length,5);
    // Switching after a failed load keeps the project and reported usage.
    const switched=session.load(qwenModels[0]);
    const replacement=workers.at(-1);
    assert.equal(replacement.request.model,qwenModels[0].id);
    replacement.send({type:"ready"});
    await switched;
    assert.equal(view.files["index.html"],first);
    assert.equal(view.loaded,true);
    await activate("Context");
    assert.match(text(await until("43 / 16,384 tokens")),/Context  43 \\/ 16,384 tokens/);
    await activate("✕");
    const changed=text(await until(qwenModels[0].name));
    assert.ok(changed.includes(qwenModels[0].name));
    const chat=run("Explain the ticket");
    replacement.done("The ticket link is broken.");
    await chat;
    const switchAgain=session.load(choice);
    assert.ok(replacement.stopped);
    const final=workers.at(-1);
    assert.equal(final.request.model,choice.id);
    final.send({type:"ready"});
    await switchAgain;
    const followup=run("What next?");
    assert.equal(final.request.messages.at(-2).content,"The ticket link is broken.");
    assert.equal(view.files["index.html"],first);
    stop();
    await followup;
    assert.equal(output.at(-1),"Interrupted");
    // A worker that fails between requests has no request to reject. The
    // model it held is gone, and the terminal says so.
    const loadedAgain=session.load(choice);
    workers.at(-1).send({type:"ready"});
    await loadedAgain;
    assert.equal(view.loaded,true);
    workers.at(-1).send({type:"error",message:"Qwen lost its GPU device."});
    assert.ok(workers.at(-1).stopped);
    assert.deepEqual(output.slice(-2),["Qwen lost its GPU device.","Send a message to retry, or choose another model."]);
    assert.equal(view.loaded,false);
    session.close();
  `);
});

test("the project serves the saved editor, probes before xterm loads and exports the last complete edit", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { qwenModels } = await tsImport("./site/activity.ts",import.meta.url);
    const { route, Service, plainPanel } = await import("./examples/plugins/service/app.mjs");
    const { savedProject } = await import("./examples/plugins/service/projects.mjs");
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen, "qwen");
    const files=examples.plugins.service;
    const original=files["index.html"];
    const boxOffice=savedProject(files["project.json"]);
    const repaired=original.replace('/book','./tickets?seat=4#pay');
    let view, run, responses;
    const output=[];
    const session=openSession(guide,files,next=>view=next,()=>({
      stop() {},
      async load() { this.ready=true; },
      async infer() {
        const content=responses.shift();
        assert.ok(content,"unexpected inference");
        return {type:"done",content,input:100,output:5};
      },
    }));
    assert.equal(view.page.body,original);
    assert.equal(view.files["index.html"],original);
    const baseline=await until("/health 503");
    const initial=text(baseline);
    const signals=frame=>Object.fromEntries(frame.fragments.flat().flatMap(part=>{
      const change=part.reading?.motion?.signal;
      return change?[[change.name,change.value]]:[];
    }));
    const failing=signals(baseline);
    assert.equal(failing.tests,"2/2");
    assert.equal(failing.health,"running/503");
    assert.match(initial,/Server running/);
    assert.match(initial,/1 warn/);
    assert.match(initial,/2 pass · 2 fail/);
    // [LAW:behavior-not-structure] At the large-font width, Tests and
    // Context must fit beside the readings they describe.
    size.width = 96;
    const fitted = await until("Context 0/16,384");
    size.width = 120;
    assert.match(text(fitted),/WebKit/);
    assert.doesNotMatch(text(fitted),/polled/);
    fitted.commit();
    assert.equal(fitted.lines.length, 2, text(fitted));
    const rows = fitted.lines.map(line => text({ lines: [line] }));
    assert.match(rows[0], /Server running.*Boot · 1 warn.*Tests · 2 pass · 2 fail/);
    assert.match(rows[1], /health 503.*Context 0\\/16,384/);
    assert.doesNotMatch(rows[1], /\\btokens\\b/);
    await until(/503 · (?!1\\/1 )([0-9]+)\\/\\1 failed/);
    assert.deepEqual(signals(await draw()),failing);
    const brokenZip = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(brokenZip["plugins/service/index.html"]),original);
    session.navigate("/book");
    assert.equal(view.page.status,404);
    session.attach(agent=>{
      const execute=message=>agent.offer(message)();
      run=(message,...code)=>{
        responses=[...code.map(js=>"<run>"+js+"</run>"),"Checked."];
        return execute(message);
      };
      return { begin(draft){assert.equal(draft,"")}, close(){}, write(line){output.push(line)} };
    });
    const save=html=>"return tools.save("+JSON.stringify(html)+")";
    assert.match(output.join("\\n"),/Chat, build/);
    const action=async(label)=>{
      const frame=await until(label);
      const link=frame.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"Expected action "+label+" on "+text(frame));
      assert.equal(await guide.activate(link.url),null);
      return link;
    };
    const monitored = new Service(boxOffice,original,"");
    const priorResults=monitored.results;
    assert.match(monitored.control("results"),/FAIL  Ticket link/);
    assert.equal(priorResults,monitored.results);
    const beforeManual=output.length;
    const closePanel=async()=>{
      await action("✕");
      await until(frame=>!text(frame).includes("✕"),"closing text panel");
    };
    await action("Tests ·");
    await action("Results");
    assert.match(text(await until("Latest test results")),/Tests ·.*Latest test results.*FAIL  Ticket link/s);
    await closePanel();
    await action("Run tests");
    await action("Results");
    assert.match(text(await until("Test · index.html")),/Test · index\\.html.*FAIL  Ticket link/s);
    await closePanel();
    await until("/health");
    const before=monitored.snapshot();
    assert.match(monitored.control("probe"),/503 .*degraded/);
    assert.equal(monitored.probes,before.probes+1);
    assert.equal(monitored.failures,before.failures+1);
    await action("/health");
    const healthFrame=await until("degraded");
    const healthPanel=text(healthFrame);
    assert.match(healthPanel,/\\/health 503.*↻.*✕.*GET \\/health.*503.*"status": "degraded"/s);
    assert.doesNotMatch(healthPanel,/Boot ·/);
    assert.match(healthPanel,/copy/);
    // Inline ↻ in the triggering segment header stays operable while the panel is open.
    const probesOpen=Number(healthPanel.match(/[0-9]+\\/([0-9]+) failed/)[1]);
    await action("↻");
    const reprobed=text(await until(frame=>{
      const m=text(frame).match(/[0-9]+\\/([0-9]+) failed/);
      return m && Number(m[1])>probesOpen && text(frame).includes("degraded");
    },"reprobing /health from header while panel stays open"));
    assert.match(reprobed,/GET \\/health/);
    await closePanel();
    await until("Server running");
    await action("Server running");
    await action("Routes");
    assert.match(text(await until("GET /book → 404")),/Server running.*Routes.*GET \\/tickets.*Recent.*GET \\/book → 404/s);
    await closePanel();
    await action("Restart");
    assert.equal(view.page.body,original);
    await action("Server running");
    await action("Stop server");
    assert.equal(view.page,null);
    await until("/health offline");
    await action("/health");
    assert.match(text(await until("No response · server stopped")),/No response · server stopped/);
    await closePanel();
    await until("Server stopped");
    await action("Server stopped");
    await action("Start server");
    assert.equal(view.page.body,original);
    await until("/health 503");
    assert.equal(output.length,beforeManual,"no manual Candybar click printed into xterm");
    await session.load(qwenModels[0]);
    const app='<button onclick="greet()">Say hello</button><script src="/app.mjs"></script>';
    const changes={"./index.html":app, "/app.mjs":"function greet(){document.title='Hi'}","poster.css":"button{color:blue}","src/hello world.js":"alert('Hi')"};
    await run("Make an interactive greeting",save(changes));
    assert.equal(view.page.body,app,"the starter checks cannot prevent unrelated work");
    assert.equal(session.agent.tools.files["./index.html"],app);
    session.navigate("/app.mjs");
    assert.equal(view.page.body,changes["/app.mjs"]);
    session.navigate("/src/hello%20world.js");
    assert.equal(view.page.body,changes["src/hello world.js"]);
    session.navigate("/index.html");
    assert.equal(view.page.body,app);
    await run("Try a conflicting save",save({"index.html":"replaced",x:"file","x/y":"conflict"}));
    assert.match(output.at(-2), /x is already a file/);
    assert.equal(view.files["index.html"],app);
    assert.equal(view.page.body,app);
    const edited=unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(edited["plugins/service/index.html"]),app);
    assert.equal(strFromU8(edited["plugins/service/poster.css"]),changes["poster.css"]);
    assert.equal(strFromU8(edited["plugins/service/app.mjs"]),files["app.mjs"]);
    assert.equal(strFromU8(edited["plugins/service/public/app.mjs"]),changes["/app.mjs"]);
    assert.equal(strFromU8(edited["plugins/service/public/src/hello world.js"]),changes["src/hello world.js"]);
    const beforeBrokenClicks=output.length;
    await until("Undo save");
    await action("Undo save");
    assert.equal(view.previous,undefined);
    assert.equal(output.length,beforeBrokenClicks,"server/boot/undo clicks stay inside Candybar");
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    assert.equal(view.page.body,original);
    const restored=text(await until(frame=>text(frame).includes("/health 503") && !text(frame).includes("Undo save"),"the restored project without Undo"));
    assert.doesNotMatch(restored,/Undo save/);
    assert.match(restored,/2 pass · 2 fail/);
    assert.equal(view.files["app.mjs"], undefined);
    assert.equal(view.files["poster.css"],files["poster.css"]);
    assert.equal(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/public/app.mjs"],undefined);
    await run("Repair the link","return tools.logs()","return tools.routes()",save(repaired));
    assert.equal(view.files["index.html"],repaired);
    assert.equal(view.page.body,repaired);
    const green=await until("/health 200");
    assert.match(text(green),/Boot · Clean.*4 pass · 0 fail/);
    assert.deepEqual(signals(green),{server:"running",boot:"0/0",tests:"4/0",health:"running/200"});
    const beforeGreenClicks=output.length;
    await action("/health");
    assert.match(text(await until("ready")),/200.*"status": "ready"/s);
    await closePanel();
    await until("Tests ·");
    await action("Tests ·");
    await action("Results");
    const greenTests=text(await until("Latest test results"));
    assert.doesNotMatch(greenTests,/FAIL/);
    await closePanel();
    await action("Run tests");
    await action("Results");
    const ranTests=text(await until("Test · index.html"));
    assert.equal(ranTests.split("PASS").length-1,4);
    await closePanel();
    await until("✓ Edit");
    const settled=text(await until("Context 100/16,384"));
    assert.doesNotMatch(settled,/\\btokens\\b/);
    await action("Context");
    assert.match(text(await until("99% remaining")),/Context  100 \\/ 16,384 tokens \\(99% remaining\\)/);
    await closePanel();
    await until("Boot");
    const bundle = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(bundle["config.json5"]),examples.recipes.qwen);
    assert.equal(strFromU8(bundle["plugins/service/index.html"]),view.page.body);
    assert.equal(strFromU8(bundle["plugins/service/app.mjs"]),example("plugins/service/app.mjs"));
    assert.equal(strFromU8(bundle["plugins/service/html.mjs"]),example("plugins/service/html.mjs"));
    session.navigate(route("./tickets?seat=4#pay"));
    assert.equal(view.page.status,200);
    assert.match(view.page.body,/Box office open/);
    const logs=await action("Boot");
    const bootPanel=text(await until("startup.log"));
    assert.match(bootPanel,/INFO.*Listening/);
    assert.doesNotMatch(bootPanel,/WARN|ERROR/);
    await closePanel();
    await until("✓ Edit");
    await action("✓ Edit");
    const editPanel=text(await until("Saved index.html"));
    assert.match(editPanel,/1 · return tools.logs.*warn.*2 · return tools.routes.*returned.*3 · return tools.save/s);
    assert.match(editPanel,/JavaScript returned.*Saved index\\.html/s);
    assert.equal(output.length,beforeGreenClicks,"inspecting health/tests/context/boot/activity never writes to xterm");
    await closePanel();
    await until("Undo save");
    await action("Undo save");
    assert.deepEqual(signals(await until("/health 503")),failing);
    await run("Remove the event name",save(original.replace("<h1>Afterglow</h1>","")));
    assert.equal(signals(await until("1 pass · 3 fail")).boot,"2/0");
    await run("Fix just the ticket link",save(repaired.replace("<h1>Afterglow</h1>","")));
    const partial=signals(await until("2 pass · 2 fail"));
    assert.equal(partial.tests,"2/2");
    assert.equal(partial.health,"running/503");
    assert.equal(partial.boot,"1/0");
    await run("Restore the initial site",save(original));
    await until("Boot · 1 warn");
    await run("Check the site","return tools.check()");
    const failedTool=await until("✓ Test · fail");
    const evidence=motion(failedTool,"✓ Test").trace;
    assert.equal(evidence.target,"tests");
    assert.equal(evidence.result,"fail");
    assert.equal(motion(failedTool,"Tests ·").signal.name,evidence.target);
    await action("↻");
    assert.deepEqual(motion(await draw(),"✓ Test").trace,evidence,"manual checks don't originate calls");
    // How many probes the /health reading has counted.
    const probed=frame=>Number(text(frame).match(/[0-9]+\\/([0-9]+) failed/)[1]);
    const probes=probed(await draw());
    const polled=await until(frame=>probed(frame)>probes,"a probe after "+probes);
    assert.deepEqual(motion(polled,"✓ Test").trace,evidence,"the automatic probe originates no call");
    await run("What failed?");
    assert.deepEqual(motion(await draw(),"✓ Test").trace,evidence,"a chat reply originates no call");
    await action("✓ Test");
    assert.match(text(await until("tools.check")),/JavaScript returned.*tools.check.*FAIL  Ticket link/s);
    await closePanel();
    await until("✓ Test");
    // Each tool that names a destination names one a reading on the bar
    // signals, so its path has somewhere to land.
    const traced=frame=>frame.fragments.flat().map(part=>part.reading?.motion?.trace).filter(Boolean);
    const called=async(action,target)=>{
      const before=traced(await draw())[0]?.id;
      await run("Use "+action,"return tools."+action+"()");
      const frame=await until(frame=>traced(frame).some(trace=>trace.id!==before),"a new call from "+action);
      const [trace]=traced(frame);
      assert.equal(trace.target,target,action);
      assert.ok(target in signals(frame),action+" names "+target+", which no reading on the bar signals");
    };
    await run("Read the file",'return tools.files["index.html"]');
    assert.equal(motion(await until("✓ JS"),"✓ JS")?.trace,undefined);
    const savedRows = size.rows;
    size.rows = 22;
    await action("✓ JS");
    const readPanel=text(await until("<!doctype html>"));
    assert.match(readPanel,/JavaScript returned.*<!doctype html>/s);
    assert.doesNotMatch(readPanel,/Get tickets/);
    // Scroll down inside the bounded textPanel (header + 5 panel rows at rows=22)
    // to verify full unclipped HTML across multiple pages while the header stays pinned.
    await action("▼");
    await until("Open air concert");
    await action("▼");
    const page3=text(await until("Get tickets"));
    assert.match(page3,/✓ JS.*<h1>Afterglow<.*Get tickets/s);
    await closePanel();
    size.rows = savedRows;
    await until("✓ JS");
    for (const [action,target] of [["health","health"],["logs","boot"],["routes","server"],["access","server"]])
      await called(action,target);
    await called("check","tests");
    const stopped=run("Change the page","await new Promise(() => {})");
    await until("Running JS");
    session.interrupt();
    await stopped;
    assert.equal(output.at(-1),"Interrupted");
    assert.deepEqual(traced(await until("JS interrupted")),[],"an interrupted call returns no evidence");
    await called("check","tests");
    await run("Try an invalid change","return tools.save({ 'project.json':'broken' })");
    assert.match(output.at(-2), /project.json/);
    assert.equal(view.files["index.html"],original);
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    assert.deepEqual(traced(await until("JS failed")),[],"a failed call returns no evidence");
    // A call the reset below has to clear.
    await called("check","tests");
    session.close();
    guide.apply(examples.recipes.qwen,"qwen");
    const fresh = openSession(guide,files,next=>view=next,()=>({stop(){}}));
    assert.ok(await guide.activate(logs.url));
    const reset=await until("/health 503");
    assert.doesNotMatch(text(reset),/Undo save/);
    assert.deepEqual(traced(reset),[],"a reset workspace carries no call");
    fresh.close();

    // [LAW:effects-at-boundaries] Control chars and ANSI/OSC-8 sequences are
    // stripped before entering Candybar's panel text, and empty service data
    // emits no blank panel rows.
    assert.equal(plainPanel("a\\t\\x1b[31mred\\x1b[0m\\x1b]8;;https://bad\\x07link\\x1b]8;;\\x07\\r\\nb\\x00c"),"a  redlink\\nb c");
    const dirty=new Service(boxOffice,original,"");
    dirty.get("/\\x1b[31mboom\\t\\r\\n");
    const dirtyServer=dirty.snapshot().views.server;
    assert.doesNotMatch(dirtyServer,/[\\x00-\\x09\\x0b-\\x1f\\x7f-\\x9f]/);
    assert.match(dirtyServer,/boom/);
    guide.setData("service","{}");
    const emptyFrame=await until(frame=>!text(frame).includes("Server running") && !text(frame).includes("✕"),"empty service data");
    assert.equal(emptyFrame.lines.every(row=>row.some(cell=>cell.runs.some(run=>run.text.trim()))),true,"empty service data renders no blank panel row");

    const decoy=new Service(boxOffice,original.replace('<a ', '<a data-href="/tickets" '),'');
    assert.equal(decoy.get("/health").status,503);
    assert.equal(decoy.get("/book").status,404);
    assert.ok(decoy.results.some(test=>test.name==="Ticket link opens the box office"&&!test.passed));
    const nav=new Service(boxOffice,repaired.replace('<main>','<a href="/">Home</a><main>').replace('Afterglow</h1>', '<i>Afterglow</i></h1>'),'');
    assert.equal(nav.get("/health").status,200);
    assert.ok(nav.results.every(test=>test.passed));

    // An aggregate scans the whole Claude projects directory. A fresh live
    // source must be empty even if another session was just billing tokens.
    const totals = "{root:{h:['model','today']}}";
    guide.apply(totals, 64);
    assert.ok(!text(await until("tokens")).includes("(0 tokens)"));
    guide.apply(totals, "claude");
    assert.ok(text(await until("tokens")).includes("(0 tokens)"));
    guide.record([{ at: Date.now(), kind:"response", message:"m", request:"r", calls:[], model:"claude-sonnet-4-6",
      usage:{ input_tokens:33,output_tokens:11,cache_read_input_tokens:0,cache_creation_input_tokens:0 } }]);
    await until("44 tokens");
    guide.apply(totals, "qwen");
    assert.ok(text(await until("tokens")).includes("(0 tokens)"));

    guide.apply(examples.recipes.claude, "claude");
    guide.record([{ at: Date.now(), kind:"response", calls: [{id:"a",name:"Grep"}], model:"claude-sonnet-4-6" }]);
    const observed = text(await until("Grep"));
    assert.doesNotMatch(observed, /Qwen|Test|Read|Opus/);
    guide.record([{ at: Date.now(), kind:"result", ids:["a"] }]);
    await until("✓ Grep");
    guide.apply(examples.recipes.claude, "claude");
    assert.doesNotMatch(text(await draw()), /Grep/);
    guide.apply(examples.recipes.session, 0);
    assert.doesNotMatch(text(await until("Opus")), /Qwen|Grep/);
  `);
});

test("a chosen project keeps its checks and art through Qwen's edit, undo, restart and the downloaded kit", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    import { spawn } from "node:child_process";
    import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
    import { once } from "node:events";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { createInterface } from "node:readline";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { projects, starter } = await import("./examples/plugins/service/projects.mjs");
    const { Service } = await import("./examples/plugins/service/app.mjs");
    const { solved } = await import("./test/helpers/solved-projects.mjs");
    const { qwenModels } = await tsImport("./site/activity.ts",import.meta.url);
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen,"qwen");
    const shipped=examples.plugins.service;
    const action=async(label)=>{
      const frame=await until(label);
      const link=frame.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"Expected action "+label+" on "+text(frame));
      assert.equal(await guide.activate(link.url),null);
    };
    assert.deepEqual(Object.keys(solved).sort(),projects.map(p=>p.id).sort(),"every project has a solved page");
    for (const project of projects) {
      const checks=new Service(project,project.home,project.styles).app.checks.map(check=>check.name);
      const files={...shipped,...starter(project)};
      const answers=["<run>return tools.save("+JSON.stringify(solved[project.id])+")</run>","Done."];
      const asked=[];
      let view, agent;
      const output=[];
      const session=openSession(guide,files,next=>view=next,()=>({
        ready:true, stop(){}, async load(){},
        async infer(request) {
          asked.push(request.messages);
          const content=answers.shift();
          assert.ok(content,"unexpected inference");
          return {type:"done",content,input:10,output:5};
        },
      }));
      session.attach(given=>{
        agent=given;
        return {columns:96,begin(draft){output.push("❯ "+draft)},close(){},write(line){output.push(line)}};
      });
      assert.ok(output.includes("Qwen · "+project.title),output.join("\\n"));
      assert.ok(output.includes("❯ "),"the visitor starts with an empty prompt");
      assert.equal(view.files["index.html"],project.home);
      await until(/Tests · [0-9]+ pass · [1-9][0-9]* fail/);

      await session.load(qwenModels[0]);
      await agent.offer(project.request)();
      assert.equal(view.files["index.html"],solved[project.id],output.join("\\n"));
      assert.deepEqual(asked[0],[{role:"user",content:project.request}]);
      assert.match(asked[1].at(-1).content,/Saved index.html/);
      const saved=output.find(line=>line.includes("Saved index.html"));
      for (const name of checks) assert.ok(saved.includes("PASS  "+name),name+" in "+saved);
      assert.doesNotMatch(saved,/FAIL/);
      await until(/Tests · [0-9]+ pass · 0 fail/);

      const beforeProjectClicks=output.length;
      await action("Undo save");
      assert.equal(view.files["index.html"],project.home);
      await until(/Tests · [0-9]+ pass · [1-9][0-9]* fail/);
      await action("Server running");
      await action("Restart");
      await action("Boot");
      const restartedLogs=text(await until("startup.log"));
      for (const line of new Service(project,project.home,project.styles).app.logs)
        assert.ok(restartedLogs.includes(line),line+" in "+restartedLogs);
      await action("✕");
      await until("Tests ·");
      await action("Tests ·");
      await action("Run tests");
      await action("Results");
      const testPanel=text(await until("Test · index.html"));
      for (const name of checks) assert.match(testPanel,new RegExp("(PASS|FAIL)  "+name));
      await action("✕");
      await until("Tests ·");
      assert.equal(output.length,beforeProjectClicks,"project bar clicks stay inside Candybar");

      const kit=unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(kit["plugins/service/project.json"]),starter(project)["project.json"]);
      assert.equal(strFromU8(kit["plugins/service/poster.css"]),project.styles);
      assert.equal(strFromU8(kit["plugins/service/index.html"]),view.files["index.html"]);
      session.close();

      // The unzipped kit judges its page by the same project's checks.
      const cwd=mkdtempSync(join(tmpdir(),"ccb-project-"));
      const prefix="plugins/service/";
      for (const [path, bytes] of Object.entries(kit))
        if (path.startsWith(prefix)) writeFileSync(join(cwd,path.slice(prefix.length)),bytes);
      const child=spawn(process.execPath,["serve.mjs"],{cwd,stdio:["ignore","pipe","inherit"]});
      const closed=once(child,"close");
      try {
        // The supervisor prints its whole report in one write once it is
        // up. Stopping it then ends its output, and so this read.
        const output=[];
        for await (const line of createInterface({input:child.stdout})) {
          output.push(line);
          if (/^(PASS|FAIL)  /.test(line)) child.kill();
        }
        const report=output.filter(line=>/^(PASS|FAIL)  /.test(line)).join("\\n");
        assert.equal(report,new Service(project,view.files["index.html"],project.styles).report(),output.join("\\n"));
      } finally {
        child.kill();
        await closed;
        rmSync(cwd,{recursive:true,force:true});
      }
    }
  `);
});

test("4B and 9B share a live harness, tool edits, page controls and the visitor’s click", () => {
  return probeGuide(`
    import { tsImport } from "tsx/esm/api";
    const { openSession } = await tsImport("./site/ui/session.ts",import.meta.url);
    const { defaultQwen, qwenModels } = await tsImport("./site/activity.ts",import.meta.url);
    const nine = qwenModels.find(({size})=>size==="9B");
    guide.installPlugin("service", examples.plugins.service);
    guide.apply(examples.recipes.qwen, "qwen");
    let config = "original";
    const clicked = Promise.withResolvers();
    const saved = Promise.withResolvers();
    const controls = { get config(){ return config; }, apply(value){ config = value; return true; } };
    const requests = [];
    const replies = [
      "<run>tools.title = s => tools.config = s; tools.title('updated'); tools.files['hello.js']='export const title=1'; return [tools.config, (await tools.ready()).title]</run>",
      "Saved.",
      "<run>return await tools.onClick('Name the page', () => tools.title('clicked'))</run>",
      "Changed.",
    ];
    const session = openSession(guide, examples.plugins.service, view=>{
      if (view.activation) clicked.resolve(view.activation);
      if (view.files["hello.js"]) saved.resolve(view.page);
    }, (_, model)=>({
      ready: true, stop(){}, async load(){},
      async infer(request) {
        requests.push({ model, ...request });
        const content = replies.shift();
        assert.ok(content, "unexpected inference");
        return {type:"done", content, input:43, output:7};
      },
    }), ()=>controls);
    const output=[];
    session.attach(()=>({ begin(){}, close(){}, write(line){ output.push(line); } }));
    try {
      await session.load(defaultQwen);
      const before = session.agent.tools.ready();
      const installing = session.send("Make a tool");
      const revision = await saved.promise;
      assert.equal(await before, null, "a replaced preview releases its own readers");
      assert.equal(requests.length, 1, "the save waits for the new document");
      revision.loaded.resolve({title:"fresh frame"});
      assert.deepEqual(await installing, { exit_status: "Submitted", submission: "Saved." });
      assert.equal(config,"updated");
      assert.equal(session.agent.tools.files["hello.js"],"export const title=1");
      assert.equal(requests[0].model.size,"4B");
      assert.deepEqual(JSON.parse(requests[1].messages.at(-1).content),["updated","fresh frame"]);
      assert.equal(await session.load(nine),true);
      const run = session.send("Use it after my click");
      const button = await clicked.promise;
      assert.equal(config, "updated");
      assert.equal(button.label, "Name the page");
      button.click();
      assert.equal(config,"clicked","the callback ran during the same click");
      assert.deepEqual(await run, { exit_status: "Submitted", submission: "Changed." });
      assert.equal(requests[2].model.size,"9B");
      assert.match(requests[2].system,/title/);
      assert.equal(requests[2].messages.at(-2).content,"Saved.");
      assert.equal(requests[3].messages.at(-1).content,"clicked");
      const manual = await session.send("/js tools.undo(); return tools.config");
      assert.deepEqual(manual, { text:"clicked", failed:false });
      assert.equal(output.at(-1),"clicked");
      assert.equal(session.agent.tools.files["hello.js"],undefined);
      session.agent.model.infer = async () => { throw new Error("offline"); };
      const lost = await session.send("Are you there?");
      assert.equal(lost.exit_status, "Error");
      assert.equal(lost.exception_str, "offline");
    } finally {
      session.close();
    }
    const { send } = session;
    const calls = session.agent.nCalls;
    assert.throws(() => send("Clicked an old button"), /Workspace closed/);
    assert.equal(session.agent.nCalls, calls);
  `);
});
