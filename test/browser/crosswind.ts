import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { StationPanel } from "../../examples/crosswind/panel";
import { station as createStation } from "../../examples/crosswind/station";
import { fitStrip, richStrip } from "@promptctl/motion/rich";
import { RichText } from "@promptctl/rich-js";
import { action, control, draggable, flexSlots, follow, mount, value, type LayoutHost } from "@promptctl/motion";
import { aimAt, click, handClock, key, land, mouse, nextFrame, press, until, type Point } from "./runner";

const down=(p:Point)=>mouse({type:"mousePressed",...p,button:"left",buttons:1,clickCount:1});
const up=(p:Point)=>mouse({type:"mouseReleased",...p,button:"left",buttons:0,clickCount:1});
const move=(p:Point)=>mouse({type:"mouseMoved",...p,button:"left",buttons:1});

function check(ok:boolean,message:string) {
  if(!ok) throw Error(message);
}

function hiddenHold(){
  const hidden=control({label:"hold",action:action(()=>{})});
  const empty=new RichText("",{end:""});
  const fit=fitStrip([{control:hidden,content:{
    edgeStyle:(side,options)=>empty.edgeStyle(side,options),
    render(options) {
      options.onValidity?.({validFrom:1,validUntil:1.25});
      return [];
    }
  }}],{},1,{x:8,y:16},200,()=>48);
  check(fit.slots.has(hidden) && !fit.slots.get(hidden) && fit.validUntil===1.25,"lost a hidden key or its deadline");
}

// Record JS work by display timestamp so two views count as one frame.
// The host clock still makes every scheduling decision in the real browser.
async function station(){
  const app=createStation();
  const costs=new Map<number,number>();
  const updates=new Map<number,number>();
  let writing=0;
  const root=createRoot(document.getElementById("app")!);
  const open=(host:LayoutHost)=>app.open({
    connect(input){
      const presenter=host.connect(input);
      return {...presenter,present(picture){
        const start=performance.now();
        presenter.present(picture);
        writing+=performance.now()-start;
      }};
    },
    clock:{
    document, performance,
    setTimeout:(f,ms)=>window.setTimeout(f,ms),clearTimeout:id=>window.clearTimeout(id),
    cancelAnimationFrame:id=>cancelAnimationFrame(id),
    requestAnimationFrame:tick=>requestAnimationFrame(time=>{
      const start=performance.now();
      writing=0;
      tick();
      updates.set(time,(updates.get(time)??0)+writing);
      costs.set(time,(costs.get(time)??0)+performance.now()-start);
    })
  }});
  root.render(createElement(StationPanel,{app:{...app,open}}));
  const get=(selector:string)=>document.querySelector<HTMLElement>(selector)!;
  const settled=()=>document.querySelectorAll('.activity[data-awake=false]').length===2;
  await until("both layouts at rest",settled);
  costs.clear();
  updates.clear();
  await nextFrame();
  await nextFrame();
  const idleFrames=costs.size;
  check(idleFrames===0,"rest scheduled extra work");
  const strip=()=>get("#strip .sample span");
  const panel=()=>get("#panel .sample span");
  await press(strip());
  await until("Inspect in both hosts",()=>settled() && panel().innerText.includes("Inspect") && strip().innerText.includes("Inspect"));
  const p95=(samples:Map<number,number>)=>Array.from(samples.values()).sort((a,b)=>a-b)[Math.ceil(samples.size*.95)-1]!;
  check(costs.size>0,"no transfer measured");
  const reading={idleFrames,movingFrames:costs.size,p95Ms:p95(costs),presentP95Ms:p95(updates)};
  check(get("#panel button:last-child").classList.contains("sample"),"tab order did not follow the row");
  const fill=document.querySelector<HTMLInputElement>("input")!;
  fill.valueAsNumber=67;
  fill.dispatchEvent(new Event("input",{bubbles:true}));
  await until("shared live reading",()=>strip().innerText.includes("67%") && panel().innerText.includes("67%"));
  get("#panel .sample").focus();
  await key("Enter");
  await until("new operation in both hosts",()=>settled() && strip().innerText.includes("Send"));
  check(get(".message").innerText.includes("inspected at 67%"),"keyboard selected the wrong reading");
  const receiver=aimAt(get("#panel .bay span"));
  await down(receiver);
  const drift={...receiver,x:receiver.x+5};
  await move(drift);
  await up(drift);
  check(panel().innerText.includes("Inspect"),"a non-draggable press lost its action after trackpad drift");
  get("#panel .sample").focus();
  await key("Enter");
  await until("return to intake",()=>settled() && panel().innerText.includes("Send"));

  const support=strip().getBoundingClientRect();
  const width=document.querySelectorAll("input")[1]!;
  width.valueAsNumber=25;
  width.dispatchEvent(new Event("input",{bubbles:true}));
  await until("wrap only the flex panel",()=>settled() && panel().getBoundingClientRect().top>get("#panel .inlet").getBoundingClientRect().bottom);
  check(Math.abs(strip().getBoundingClientRect().left-support.left)<.05,"a panel wrap disturbed the strip");
  const before=panel().getBoundingClientRect();
  const start={x:before.left+22,y:before.top+10};
  await down(start);
  await move({x:start.x+15,y:start.y-41});
  await until("corner grip turns the sample",()=>Math.abs(panel().getBoundingClientRect().height-before.height)>1);
  check(Math.abs(strip().getBoundingClientRect().left-support.left)<.05,"drag leaked into the second view");
  await up(start);
  await until("the panel has returned",settled);
  check(panel().innerText.includes("Send"),"drag activated the control");
  root.unmount();
  return reading;
}

// [LAW:behavior-not-structure] Real trusted presses straddle refits.
// Freeze display time only, so we can release on the exact retiring image.
async function gestures(make:(root:HTMLElement)=>LayoutHost){
  const root=document.body.appendChild(document.createElement("div"));
  root.style.cssText="width:420px;height:140px;font:16px/30px monospace;position:fixed;top:0;left:0;background:black";
  const display=handClock();
  let oldCalls=0,newCalls=0,fail=false;
  const send=action(()=>{oldCalls++;}),inspect=action(()=>{newCalls++;});
  const reading=value({label:"A17 · 42%",action:send});
  const c=control(reading), order=value([c]);
  const adapter=make(root);
  const view=mount({
    clock:display.clock,
    connect(input){
      const host=adapter.connect(input);
      return {...host,present(picture){
        if(fail) throw Error("Output unavailable");
        host.present(picture);
      }};
    }
  },order);
  view.attach(follow(c));
  view.attach(draggable(c));
  await until("action is visible",()=>view.status.get().state==="current");
  const button=()=>root.querySelector<HTMLButtonElement>("button")!;
  const point=()=>aimAt(button().querySelector("span")!);
  let at=point();
  await down(at);
  reading.set({label:"A17 · 62%",action:send});
  await up(at);
  check(oldCalls===1,"a fill-only change lost or duplicated the press");
  await down(at);
  reading.set({label:"A17 · 62%",action:inspect});
  reading.set({label:"A17 · 62%",action:send});
  await up(at);
  check(oldCalls===1 && newCalls===0,"a revoked action resumed on return");

  at=point();
  await down(at);
  fail=true;
  reading.set({label:"A17 · 62%",action:inspect});
  check(view.status.get().state==="stale","failure was hidden");
  await up(at);
  button().focus();
  await key("Enter");
  check(oldCalls===1 && newCalls===0,"stale output acted");
  fail=false;
  display.turn(17);
  await click(point());
  check(newCalls===1 && oldCalls===1,"recovery failed to deliver the current action exactly once");

  at=point();
  await down(at);
  order.set([]);
  display.turn(25);
  await up(at);
  await click(at);
  check(newCalls===1 && button().disabled,"exit was still interactive");
  order.set([c]);
  await click(point());
  check(newCalls===2,"a fresh membership could not act");

  if(make===richStrip){
    reading.set({label:"A\nLonger second line",action:inspect});
    const spans=button().querySelectorAll("span");
    check(spans.length===2,"lost a fitted span");
    await press(spans[1]!);
    const top=spans[0]!.getBoundingClientRect();
    const bottom=spans[1]!.getBoundingClientRect();
    await click({x:bottom.left+5,y:top.top+10});
    check(newCalls===3,"gap or second span went to the wrong action");
    root.style.height="auto";
    root.style.minHeight="30px";
    reading.set({label:"One\nTwo\nThree",action:inspect});
    reading.set({label:"A17",action:inspect});
    const center=view.frame.get().pose(c)!.support.y*480;
    check(Math.abs(center-15)<.01,"the previous drawing changed the new support");
  }
  root.style.width="0";
  await until("clipped placement",()=>!root.querySelector("button"));
  check(view.frame.get().pose(c)?.presence==="hidden","clip retired an existing body");
  root.style.width="420px";
  await until("restored placement",()=>!!root.querySelector("button"));
  view.dispose();
  check(display.pending()===0 && !root.childElementCount,"disposal leaked a frame or controls");
  root.remove();
  await nextFrame();
}

async function visit(){
  hiddenHold();
  const measurement=await station();
  await gestures(richStrip);
  await gestures(flexSlots);
  return JSON.stringify(measurement);
}

land(visit());
