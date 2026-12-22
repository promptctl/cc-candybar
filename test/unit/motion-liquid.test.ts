import { tank, type Tank, capacity, fraction, waterline } from "../../src/motion/liquid";
import { stepSeconds as dt } from "../../src/motion/time";
import type {BodyState} from "../../src/motion/loads";

const body:BodyState={mass:.22,inertia:.02,velocity:{x:0,y:0},center:{x:0,y:0},angle:0,spin:0};
const full=capacity(.004,.16);
const mean=(v:readonly number[])=>v.reduce((a,b)=>a+b,0)/v.length;
const volume=(t:Tank)=>{
  const {depths,height}=t.snapshot();
  expect(Math.min(...depths)).toBeGreaterThanOrEqual(-1e-14);
  expect(Math.max(...depths)).toBeLessThanOrEqual(height+1e-14);
  return mean(depths)/height;
};

test("the sealed chamber checks amounts and the load a dry shell can stop",()=>{
  expect(capacity(.004,.16).mass).toBeCloseTo(.06);
  expect(capacity(.001,.04).mass).toBeCloseTo(.015);
  for(const b of [0,-1,NaN,Infinity,.004])expect(()=>capacity(b,.04)).toThrow(RangeError);
  for(const f of [-1,1.01,NaN,Infinity])expect(()=>fraction(f)).toThrow(RangeError);
});

test.each([.01,.49,.99])("a tilted tank settles with no flow through floor or lid at %p",fill=>{
  for(const angle of [-.16,.16]){
    const t=tank(full,fraction(fill)),wall={...body,angle};
    const old=t.snapshot();
    let calm=false;
    for(let i=0;i<1200;i++){
      calm=t.surface!.advance(dt,wall,wall).peak<1e-4;
      if(i%120===0)expect(volume(t)).toBeCloseTo(fill,11);
    }
    const {depths,velocities}=t.snapshot();
    const edge=waterline(t.snapshot());
    let area=0;
    for(let i=1;i<edge.length;i++){
      const a=edge[i-1]!, b=edge[i]!;
      area+=(b.x-a.x)*(a.depth+b.depth)/2;
    }
    expect(area/t.snapshot().height).toBeCloseTo(fill,11);
    expect((depths.at(-1)!-depths[0]!)*angle).toBeGreaterThan(0);
    expect(old.depths[0]).toBe(.05*fill);
    expect(velocities[0]).toBe(0);
    expect(velocities.at(-1)).toBe(0);
    expect(calm).toBe(true);
  }
});

test("a transverse support motion drives flow through the actual floor angle",()=>{
  function start(angle:number,y:number){
    const t=tank(full,fraction(.36)),from={...body,angle};
    const response=t.surface!.advance(dt,from,{...from,velocity:{x:0,y}})!;
    return {flow:mean(t.snapshot().velocities),reaction:response.impulse};
  }
  expect(start(.17,0).flow).toBeGreaterThan(0);
  expect(start(0,1).flow).toBe(0);
  expect(start(.15,0).flow).toBeGreaterThan(0);
  const fall=start(.15,.32);
  expect(fall.flow).toBeLessThan(0);
  expect(fall.reaction.x).toBeGreaterThan(0);
  expect(fall.reaction.y/fall.reaction.x).toBeCloseTo(Math.tan(.15),8);
});

test("a sealed tank uses the lower wall as its floor through a turn",()=>{
  const t=tank(full,fraction(.42));
  let from=body;
  for(const angle of [.15,.2,Math.PI/2,Math.PI-.15,Math.PI]){
    const to={...body,angle};
    for(let i=0;i<1200;i++){
      t.surface!.advance(dt,from,to);
      from=to;
    }
    expect(volume(t)).toBeCloseTo(.42,11);
    const gauge=t.snapshot(angle);
    expect(gauge.floor).toBe(angle>Math.PI/2?"top":"bottom");
    if(angle===Math.PI/2){
      expect(gauge.depths[0]).toBeCloseTo(0,6);
      expect(gauge.depths.at(-1)).toBeCloseTo(gauge.height,6);
    }
    if(angle===Math.PI)
      for(const h of gauge.depths)expect(h).toBeCloseTo(.42*gauge.height,5);
  }
});

test("rapid reversals and refill keep the same volume even at the bounds",()=>{
  let t=tank(full,fraction(0));
  for(const f of [.78,.99,.5,.01,0,1,.86]){
    t=tank(full,fraction(f),t.snapshot());
    for(const x of [2,-3,2,-1]){
      t.surface?.push(body,{x,y:0});
      for(let i=0;i<60;i++)t.surface?.advance(dt,body,body);
      expect(volume(t)).toBeCloseTo(f,11);
    }
  }
});
