import { probeGuide } from "../helpers/pages-site";

jest.setTimeout(60_000);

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
      await activate("look");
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
      assert.ok(stream.lines.length>narrow.display.lines.length,"the menu wraps");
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
      await activate("look");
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
    import { spawn, execFile } from "node:child_process";
    import { createServer } from "node:net";
    import { once } from "node:events";
    import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { promisify } from "node:util";
    import { createInterface } from "node:readline";
    guide.installPlugin("service",examples.plugins.service);
    guide.apply(examples.recipes.qwen,"qwen");
    const kit=unzipSync(new Uint8Array(guide.download().bytes));
    const cwd=mkdtempSync(join(tmpdir(),"ccb-afterglow-"));
    const prefix="plugins/service/";
    for (const [path, bytes] of Object.entries(kit))
      if (path.startsWith(prefix)) writeFileSync(join(cwd,path.slice(prefix.length)),bytes);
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
      await assert.rejects(promisify(execFile)(process.execPath,["serve.mjs"],{cwd,timeout:4000}),/already running/);
      await control("stop");
      assert.equal(read().state,"stopped");
      conflict.listen(Number(new URL(url).port),"127.0.0.1");
      await once(conflict,"listening");
      await control("start");
      const failed=read();
      assert.equal(failed.state,"failed");
      assert.equal(failed.errors,1);
      assert.equal(failed.probes,0);
      await control("logs");
      assert.match(await waitFor(/^ERROR/),/EADDRINUSE/);
      await new Promise(resolve=>conflict.close(resolve));
      await control("start");
      assert.equal(read().state,"running");
      assert.equal(read().errors,0);
      const probe=await fetch(new URL("/health?check=1",url));
      assert.equal(probe.status,503);
      assert.match(probe.headers.get("content-type"),/^application[/]json/);
      await control("server");
      await waitFor(/^GET .*check=1.*503$/);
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

const changePlan = JSON.stringify("Run unit tests? no\nProbe /health? no\nModify index.html? yes");
const readPlan = JSON.stringify("Run unit tests? no\nProbe /health? no\nModify index.html? no");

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
    assert.match(output.join("\\n"),/hour\\.\\nNobody/);
    const first=view.source;
    const activate=async label=>{
      const f=await until(label);
      const link=f.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"no control for "+label+" on "+text(f));
      assert.equal(await guide.activate(link.url),null);
    };
    await activate("🍫");
    await activate("look");
    // Deal shares its gate with fades. The default window must spin on
    // first use without requiring a visitor to discover that dependency.
    const look=text(await until("transitions"));
    assert.match(look,/☑ WebKit window transitions/);
    assert.match(look,/☑ juiced statusline transitions/);
    assert.doesNotMatch(look,/(native statusline|tmux pane) (speed|transitions)/);
    await activate("renderer");
    const picker=await until("WebKit window");
    assert.match(text(picker),/local display/);
    assert.doesNotMatch(text(picker),/native statusline|tmux pane|needs an attached/);
    await activate("✖");
    await activate("Context");
    assert.match(output.at(-1),/No usage reported.*16,384/);
    await activate("Idle");
    assert.match(output.at(-1),/No tools/);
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
    await session.load(qwenModels[0]);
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
    await activate("look");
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
    assert.equal(view.source,first);
    await activate("Server running");
    const pending=run("Change the page");
    const old=workers[1];
    await old.advance(${changePlan});
    assert.match(old.request.user,/Routes.*GET .tickets.*Change the page/s);
    old.done("EDIT");
    assert.equal(motion(await until("Editing"),"Editing").light.kind,"flow");
    old.send({type:"chunk",text:"<main>partial"});
    assert.equal(view.draft,"<main>partial\\n");
    await activate("🍫");
    await activate("look");
    await activate("renderer");
    await activate("juiced statusline");
    await until("≤30 fps");
    await activate("✖");
    const active=await until(/[⠀-⣿] Editing/);
    assert.ok(active.ansi().includes(choice.name),active.ansi());
    assert.match(text(active),/[⠀-⣿] Editing/);
    const usage=active.current;
    active.commit();
    assert.equal(view.draft,"<main>partial\\n");
    assert.equal(workers.length,2);
    await activate("Editing");
    assert.match(output.at(-1),/Edit index.html.*pending/);
    await activate("Tests ·");
    await activate("Run tests");
    assert.match(output.at(-1),/FAIL  Ticket link/);
    await activate("/health");
    assert.match(output.at(-1),/503 .*degraded/);
    await activate("tokens");
    assert.match(output.at(-1),/43 . 16,384.*100 tokens.*86 input . 14 output/s);
    const zip=unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(zip["plugins/service/index.html"]),first);
    assert.equal(JSON.parse(strFromU8(zip["plugins/service/service.json"])).agent,undefined);
    await activate("Stop Qwen");
    await pending;
    assert.equal(output.at(-1),"Interrupted");
    assert.ok(old.stopped);
    assert.equal(view.draft,undefined);
    assert.equal(view.previous,undefined);
    assert.equal(view.page.body,first);
    await activate("Edit interrupted");
    assert.match(output.at(-1),/interrupted before a result/);
    assert.ok(usage(),"recording activity at the same width keeps the feed");
    await activate("🍫");
    await activate("look");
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
    assert.equal(view.source,first);
    const idle=text(await until("100 tokens"));
    assert.doesNotMatch(idle,/✓ Edit/);
    await activate("Context");
    assert.match(output.at(-1),/100 tokens/);
    const rejected=run("Edit that does not produce HTML");
    const next=workers.at(-1);
    await next.advance(${changePlan});
    next.done("EDIT");
    await until("Editing");
    next.done("no HTML");
    await until("Edit failed");
    assert.match(next.request.user,/did not return/);
    await next.advance("CHAT");
    next.done("The file is unchanged.");
    await rejected;
    await activate("350 tokens");
    assert.match(output.at(-1),/43 . 16,384.*350 tokens.*7 reported calls.*301 input . 49 output/s);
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
    assert.equal(view.source,first);
    assert.equal(view.loaded,true);
    await activate("Context");
    assert.match(output.at(-1),/350 tokens/);
    const changed=text(await until(qwenModels[0].name));
    assert.ok(changed.includes(qwenModels[0].name));
    const chat=run("Explain the ticket");
    await replacement.advance(${readPlan});
    await replacement.advance("CHAT");
    replacement.done("The ticket link is broken.");
    await chat;
    const switchAgain=session.load(choice);
    assert.ok(replacement.stopped);
    const final=workers.at(-1);
    assert.equal(final.request.model,choice.id);
    final.send({type:"ready"});
    await switchAgain;
    const followup=run("What next?");
    await final.advance(${readPlan});
    assert.match(final.request.user,/The ticket link is broken/);
    assert.equal(view.source,first);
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
    const { route, Service } = await import("./examples/plugins/service/app.mjs");
    const { savedProject } = await import("./examples/plugins/service/projects.mjs");
    for (const [name, files] of Object.entries(examples.plugins)) guide.installPlugin(name,files);
    guide.apply(examples.recipes.qwen, "qwen");
    const files=examples.plugins.service;
    const original=files["index.html"];
    const boxOffice=savedProject(files["project.json"]);
    const repaired=original.replace('/book','./tickets?seat=4#pay');
    let proposed, view, run, actions;
    // While hold is set, an edit waits for Stop, as a worker generating one
    // does. A Stop with no edit waiting stops nothing.
    let hold=false, generating;
    const output=[];
    const session=openSession(guide,files,next=>view=next,()=>({
      stop() { generating?.(new Error("Interrupted")); generating=undefined; },
      async load() { this.ready=true; },
      async infer(request, preview) {
        if (!request.grammar && hold) return new Promise((_,reject)=>generating=reject);
        if (preview) {
          const saved=view.source;
          preview("<main>partial");
          assert.equal(view.draft,"<main>partial\\n");
          assert.equal(view.source,saved);
          if (view.page) assert.equal(view.page.body,saved);
        }
        const content=request.grammar ? actions.shift() : request.document ? proposed : "Checked.";
        assert.ok(content,"unexpected inference");
        return {type:"done",content,input:100,output:5};
      },
    }));
    assert.equal(view.page.body,original);
    assert.equal(view.source,original);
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
    const fitted = await until("0 tokens");
    size.width = 120;
    assert.match(text(fitted),/WebKit/);
    assert.doesNotMatch(text(fitted),/polled/);
    fitted.commit();
    assert.equal(fitted.lines.length, 2, text(fitted));
    const rows = fitted.lines.map(line => text({ lines: [line] }));
    assert.match(rows[0], /Server running.*Boot · 1 warn.*Tests · 2 pass · 2 fail/);
    assert.match(rows[1], /health 503.*0 tokens.*Context 0/);
    await until(/503 · (?!1\\/1 )([0-9]+)\\/\\1 failed/);
    assert.deepEqual(signals(await draw()),failing);
    const brokenZip = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(brokenZip["plugins/service/index.html"]),original);
    session.navigate("/book");
    assert.equal(view.page.status,404);
    session.attach(agent=>{
      const execute=message=>agent.offer(message)();
      run=(message,...tools)=>{
        const plan=tools.includes("EDIT") ? ${changePlan} : ${readPlan};
        actions=[plan,...tools,"CHAT"];
        return execute(message);
      };
      return { columns:96, begin(){}, close(){}, write(line){output.push(line)}, submit:execute };
    });
    assert.match(output.join("\\n"),/hour\\. Nobody/);
    const action=async(label)=>{
      const frame=await until(label);
      const link=frame.lines.flat().find(c=>c.link?.label.includes(label))?.link;
      assert.ok(link,"Expected action "+label+" on "+text(frame));
      assert.equal(await guide.activate(link.url),null);
      return link;
    };
    const monitored = new Service(boxOffice,{"index.html":original,"poster.css":""});
    const priorResults=monitored.results;
    assert.match(monitored.control("results"),/FAIL  Ticket link/);
    assert.equal(priorResults,monitored.results);
    await action("Tests ·");
    assert.match(output.at(-1),/Latest test results.*FAIL  Ticket link/s);
    await action("Run tests");
    assert.match(output.at(-1),/Test · index.html.*FAIL  Ticket link/s);
    const before=monitored.snapshot();
    assert.match(monitored.control("probe"),/503 .*degraded/);
    assert.equal(monitored.probes,before.probes+1);
    assert.equal(monitored.failures,before.failures+1);
    await action("/health");
    assert.match(output.at(-1),/503 .*degraded/);
    await action("Server running");
    assert.match(output.at(-1),/Routes.*GET .tickets.*Recent requests.*GET .book → 404/s);
    await action("Restart");
    assert.equal(view.page.body,original);
    await action("Server running");
    await action("Stop server");
    assert.equal(view.page,null);
    await until("/health offline");
    await action("/health");
    assert.match(output.at(-1),/No response · server stopped/);
    await action("Server stopped");
    await action("Start server");
    assert.equal(view.page.body,original);
    await until("/health 503");
    await session.load(qwenModels[0]);
    proposed='<!doctype html><link rel="stylesheet" href="poster.css"><body><main><h1>Nothing to click</h1></main></body>';
    await run("Remove all links","EDIT");
    const broken=await until("Server failed");
    assert.equal(signals(broken).server,"failed");
    const crash=text(broken);
    assert.match(crash,/1 err/);
    assert.equal(view.page,null);
    await action("/health");
    assert.match(output.at(-1),/No response · server failed/);
    await action("Server failed");
    assert.match(output.at(-1),/ERROR/);
    await action("Start server");
    assert.match(output.at(-1),/Startup aborted/);
    const logs=await action("Boot");
    assert.match(output.at(-1),/ERROR/);
    await action("Undo index.html");
    assert.equal(view.previous,undefined);
    assert.match(output.at(-1),/Restored index.html.*FAIL/s);
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    assert.equal(view.page.body,original);
    const restored=text(await until("/health 503"));
    assert.doesNotMatch(restored,/Undo index.html/);
    assert.match(restored,/2 pass · 2 fail/);
    proposed=repaired;
    await run("Repair the link","LOGS","ROUTES","EDIT");
    assert.equal(view.source,repaired);
    assert.equal(view.page.body,repaired);
    assert.equal(view.draft,undefined);
    const green=await until("/health 200");
    assert.match(text(green),/Boot · Clean.*4 pass · 0 fail/);
    assert.deepEqual(signals(green),{server:"running",boot:"0/0",tests:"4/0",health:"running/200"});
    await action("/health");
    assert.match(output.at(-1),/200 .*ready/);
    await action("Tests ·");
    assert.doesNotMatch(output.at(-1),/FAIL/);
    await action("Run tests");
    assert.equal(output.at(-1).split("PASS").length-1,4);
    await until("✓ Edit");
    assert.match(text(await until("1,260 tokens")),/100\\/16,384/);
    await action("Context");
    assert.match(output.at(-1),/100 . 16,384.*1,260 tokens.*12 reported calls.*1,200 input . 60 output/s);
    const bundle = unzipSync(new Uint8Array(guide.download().bytes));
    assert.equal(strFromU8(bundle["config.json5"]),examples.recipes.qwen);
    assert.equal(strFromU8(bundle["plugins/service/index.html"]),view.page.body);
    assert.equal(strFromU8(bundle["plugins/service/app.mjs"]),example("plugins/service/app.mjs"));
    assert.equal(strFromU8(bundle["plugins/service/html.mjs"]),example("plugins/service/html.mjs"));
    session.navigate(route("./tickets?seat=4#pay"));
    assert.equal(view.page.status,200);
    assert.match(view.page.body,/Box office open/);
    await action("Boot");
    assert.match(output.at(-1),/INFO.*Listening/);
    assert.doesNotMatch(output.at(-1),/WARN|ERROR/);
    await action("✓ Edit");
    assert.match(output.at(-1),/1 · Read startup.log · warn.*2 · Read routes · returned.*3 · Edit index.html · returned/s);
    assert.match(output.at(-1),/Edit index.html.*returned.*Saved index.html/s);
    await action("Undo index.html");
    assert.deepEqual(signals(await until("/health 503")),failing);
    proposed=original.replace("<h1>Afterglow</h1>","");
    await run("Remove the event name","EDIT");
    assert.equal(signals(await until("1 pass · 3 fail")).boot,"2/0");
    proposed=repaired.replace("<h1>Afterglow</h1>","");
    await run("Fix just the ticket link","EDIT");
    const partial=signals(await until("2 pass · 2 fail"));
    assert.equal(partial.tests,"2/2");
    assert.equal(partial.health,"running/503");
    assert.equal(partial.boot,"1/0");
    proposed=original;
    await run("Restore the initial site","EDIT");
    await until("Boot · 1 warn");
    await run("Check the site","TEST");
    const failedTool=await until("✓ Test · fail");
    const evidence=motion(failedTool,"✓ Test").trace;
    assert.equal(evidence.target,"tests");
    assert.equal(evidence.result,"fail");
    assert.equal(motion(failedTool,"Tests ·").signal.name,evidence.target);
    await action("/health");
    assert.deepEqual(motion(await draw(),"✓ Test").trace,evidence,"manual checks don't originate calls");
    // How many probes the /health reading has counted.
    const probed=frame=>Number(text(frame).match(/[0-9]+\\/([0-9]+) failed/)[1]);
    const probes=probed(await draw());
    const polled=await until(frame=>probed(frame)>probes,"a probe after "+probes);
    assert.deepEqual(motion(polled,"✓ Test").trace,evidence,"the automatic probe originates no call");
    await run("What failed?");
    assert.deepEqual(motion(await draw(),"✓ Test").trace,evidence,"a chat reply originates no call");
    await action("✓ Test");
    assert.match(output.at(-1),/Test index.html.*returned.*FAIL  Ticket link/s);
    // Each tool that names a destination names one a reading on the bar
    // signals, so its path has somewhere to land.
    const traced=frame=>frame.fragments.flat().map(part=>part.reading?.motion?.trace).filter(Boolean);
    const called=async(action,target)=>{
      const before=traced(await draw())[0]?.id;
      await run("Use "+action,action);
      const frame=await until(frame=>traced(frame).some(trace=>trace.id!==before),"a new call from "+action);
      const [trace]=traced(frame);
      assert.equal(trace.target,target,action);
      assert.ok(target in signals(frame),action+" names "+target+", which no reading on the bar signals");
    };
    await run("Read the file","SOURCE");
    assert.equal(motion(await until("✓ Read"),"✓ Read")?.trace,undefined);
    await action("✓ Read");
    assert.match(output.at(-1),/Read index.html.*returned.*Afterglow/s);
    for (const [action,target] of [["HEALTH","health"],["LOGS","boot"],["ROUTES","server"],["ACCESS","server"]])
      await called(action,target);
    // An interrupted call and a failed edit each replace the last call's
    // evidence: neither returned, so neither has a result to send back.
    await called("TEST","tests");
    hold=true;
    const stopped=run("Change the page","EDIT");
    await until("Editing");
    session.interrupt();
    await stopped;
    assert.equal(output.at(-1),"Interrupted");
    hold=false;
    assert.deepEqual(traced(await until("Edit interrupted")),[],"an interrupted call returns no evidence");
    await called("TEST","tests");
    proposed="<main>partial";
    await run("Make an incomplete edit","EDIT");
    assert.match(output.at(-2), /complete HTML page/);
    assert.equal(view.source,original);
    assert.equal(strFromU8(unzipSync(new Uint8Array(guide.download().bytes))["plugins/service/index.html"]),original);
    proposed='<!doctype html><body>Missing stylesheet</body>';
    await run("Remove the stylesheet","EDIT");
    assert.match(output.at(-2), /complete HTML page/);
    assert.equal(view.source,original);
    proposed=original+'<p class="';
    await run("Add a paragraph","EDIT");
    assert.match(output.at(-2), /complete HTML page/);
    assert.equal(view.page.body,original);
    assert.deepEqual(traced(await until("Edit failed")),[],"a failed edit returns no evidence");
    // A call the reset below has to clear.
    await called("TEST","tests");
    session.close();
    guide.apply(examples.recipes.qwen,"qwen");
    const fresh = openSession(guide,files,next=>view=next,()=>({stop(){}}));
    assert.ok(await guide.activate(logs.url));
    const reset=await until("/health 503");
    assert.doesNotMatch(text(reset),/Undo index.html/);
    assert.deepEqual(traced(reset),[],"a reset workspace carries no call");
    fresh.close();

    const decoy=new Service(boxOffice,{"index.html":original.replace('<a ', '<a data-href="/tickets" '),"poster.css":""});
    assert.equal(decoy.get("/health").status,503);
    assert.equal(decoy.get("/book").status,404);
    assert.ok(decoy.results.some(test=>test.name==="Ticket link opens the box office"&&!test.passed));
    const nav=new Service(boxOffice,{"index.html":repaired.replace('<main>','<a href="/">Home</a><main>').replace('Afterglow</h1>', '<i>Afterglow</i></h1>'),"poster.css":""});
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

test("a chosen project keeps its brief, checks and art through Qwen's edit, undo, restart and the downloaded kit", () => {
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
    const { accepts } = await import("./test/helpers/web-llm-grammar.mjs");
    const { solved, arcadeChange } = await import("./test/helpers/solved-projects.mjs");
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
    const recorded=[];
    const record=guide.record.bind(guide);
    guide.record=events=>{recorded.push(...events);return record(events);};
    for (const project of projects) {
      const checks=new Service(project,{...shipped,...starter(project)}).app.checks.map(check=>check.name);
      const files={...shipped,...starter(project)};
      // A page's agent plans, edits the document and replies. A game's
      // makes one call that answers with the game's new settings.
      const answers={page:[${changePlan},"EDIT","CHAT"],game:[arcadeChange]}[project.medium];
      const asked=[];
      const grammars=[];
      let view, agent;
      const output=[];
      const session=openSession(guide,files,next=>view=next,()=>({
        ready:true, stop(){}, async load(){},
        async infer(request) {
          asked.push(request.user);
          grammars.push(request.grammar);
          const content=request.grammar ? answers.shift() : request.document ? solved[project.id] : "Done.";
          assert.ok(content,"unexpected inference");
          return {type:"done",content,input:10,output:5};
        },
      }));
      session.attach(given=>{
        agent=given;
        return {columns:96,begin(draft){output.push("❯ "+draft)},close(){},write(line){output.push(line)}};
      });
      assert.ok(output.includes("INBOX · "+project.title),output.join("\\n"));
      assert.ok(output.includes("❯ "+project.request),"the project's request waits at the prompt");
      assert.equal(view.source,project.home);
      await until(/Tests · [0-9]+ pass · [1-9][0-9]* fail/);

      await session.load(qwenModels[0]);
      recorded.length=0;
      await agent.offer(project.request)();
      assert.equal(view.source,solved[project.id],output.join("\\n"));
      // The turn reads as Claude Code writes one: it opens with the prompt, a
      // response calls a tool exactly when it stops for the tool's result,
      // every call gets its result, and a response that calls none ends it.
      const responses=recorded.filter(event=>event.kind==="response");
      assert.equal(recorded[0].kind,"prompt");
      assert.deepEqual([responses.at(-1).stop,responses.at(-1).calls],["end_turn",[]],project.id);
      for (const response of responses) assert.equal(response.calls.length>0,response.stop==="tool_use",project.id);
      for (const call of responses.flatMap(response=>response.calls))
        assert.ok(recorded.some(event=>event.kind==="result"&&event.ids.includes(call.id)),call.id);
      if (project.medium==="game")
        assert.deepEqual(recorded.map(event=>event.kind+(event.stop?" "+event.stop:"")),["prompt","response tool_use","result","response end_turn"]);
      const context={page:"Project brief: "+project.brief,game:"Request: "+project.request}[project.medium];
      assert.ok(asked.some(user=>user.includes(context)),"Qwen works from the chosen project: "+asked.join("\\n---\\n"));
      assert.deepEqual(answers,[],"Qwen was asked every question it answers");
      // The game's answer is one the decoder would let Qwen write.
      if (project.medium==="game") assert.ok(await accepts(grammars[0],arcadeChange));
      const saved=output.find(line=>line.includes("Saved index.html"));
      for (const name of checks) assert.ok(saved.includes("PASS  "+name),name+" in "+saved);
      assert.doesNotMatch(saved,/FAIL/);
      await until(/Tests · [0-9]+ pass · 0 fail/);

      await action("Undo index.html");
      assert.equal(view.source,project.home);
      assert.match(output.at(-1),/^Restored index.html/);
      assert.ok(checks.some(name=>output.at(-1).includes("FAIL  "+name)),output.at(-1));
      await action("Server running");
      await action("Restart");
      assert.equal(output.at(-1),new Service(project,{...shipped,...starter(project)}).app.logs.join("\\n"));
      await action("Tests ·");
      await action("Run tests");
      for (const name of checks) assert.match(output.at(-1),new RegExp("(PASS|FAIL)  "+name));

      // A visitor's own settings change the game through the same change as
      // Qwen's, held to every message's limit. A page has no such command.
      const reply=async(message)=>{await agent.offer(message)();return output.at(-1);};
      if (project.medium==="game") {
        assert.match(await reply("/game pace 5; lives 1"),/^- pace 3\\n- lives 3\\n\\+ pace 5\\n\\+ lives 1\\nSaved index.html/);
        const changed=view.source;
        assert.equal(await reply("/game pace 9"),'Pace must be a whole number from 1 to 5, not "9". The game is unchanged.');
        assert.equal(await reply("/game "+"pace 4; ".repeat(80)),"Use at most 600 characters per message.");
        assert.equal(view.source,changed);
      } else assert.equal(await reply("/game pace 5"),"Unknown command. Type /help.");

      const kit=unzipSync(new Uint8Array(guide.download().bytes));
      assert.equal(strFromU8(kit["plugins/service/project.json"]),starter(project)["project.json"]);
      assert.equal(strFromU8(kit["plugins/service/poster.css"]),project.styles);
      assert.equal(strFromU8(kit["plugins/service/index.html"]),view.source);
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
        assert.equal(report,new Service(project,{...shipped,...starter(project),"index.html":view.source}).report(),output.join("\\n"));
      } finally {
        child.kill();
        await closed;
        rmSync(cwd,{recursive:true,force:true});
      }
    }
  `);
});
