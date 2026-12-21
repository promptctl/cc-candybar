import { Tank, capacity, fraction } from "../../src/motion/liquid";
import { stepSeconds as dt } from "../../src/motion/time";
import type {BodyState} from "../../src/motion/loads";

const body:BodyState={mass:.22,inertia:.02,velocity:{x:0,y:0},center:{x:0,y:0},angle:0,spin:0};
const mean=(v:readonly number[])=>v.reduce((a,b)=>a+b,0)/v.length;
const volume=(t:Tank)=>{
  const {depths,height}=t.snapshot();
  expect(Math.min(...depths)).toBeGreaterThanOrEqual(-1e-14);
  expect(Math.max(...depths)).toBeLessThanOrEqual(height+1e-14);
  return mean(depths)/height;
};

test("the sealed chamber checks amounts and the load a dry shell can stop",()=>{
  expect(capacity(.004,.16)).toBeCloseTo(.06);
  expect(capacity(.001,.04)).toBeCloseTo(.015);
  for(const b of [0,-1,NaN,Infinity,.004])expect(()=>capacity(b,.04)).toThrow(RangeError);
  for(const f of [-1,1.01,NaN,Infinity])expect(()=>fraction(f)).toThrow(RangeError);
});

test.each([.01,.49,.99])("a tilted tank settles with no flow through floor or lid at %p",fill=>{
  for(const angle of [-.16,.16]){
    const t=new Tank(.06),wall={...body,angle};
    t.supply(fill);
    const old=t.snapshot();
    let calm=false;
    for(let i=0;i<1200;i++){
      calm=t.advance(dt,wall,wall)!.quiet;
      if(i%120===0)expect(volume(t)).toBeCloseTo(fill,11);
    }
    const {depths,speeds}=t.snapshot();
    expect((depths.at(-1)!-depths[0]!)*angle).toBeGreaterThan(0);
    expect(old.depths[0]).toBe(.05*fill);
    expect(speeds[0]).toBe(0);
    expect(speeds.at(-1)).toBe(0);
    expect(calm).toBe(true);
  }
});

test("a transverse support motion drives flow through the actual floor angle",()=>{
  function start(angle:number,y:number){
    const t=new Tank(.06),from={...body,angle};
    t.supply(.36);
    const response=t.advance(dt,from,{...from,velocity:{x:0,y}})!;
    return {flow:mean(t.snapshot().speeds),reaction:response.impulse};
  }
  expect(start(0,1).flow).toBe(0);
  expect(start(.15,0).flow).toBeGreaterThan(0);
  const fall=start(.15,.32);
  expect(fall.flow).toBeLessThan(0);
  expect(fall.reaction.x).toBeGreaterThan(0);
  expect(fall.reaction.y/fall.reaction.x).toBeCloseTo(Math.tan(.15),8);
});

test("rapid reversals and refill keep the same volume even at the bounds",()=>{
  const t=new Tank(.06);
  for(const f of [.78,.99,.5,.01,0,1,.86]){
    t.supply(f);
    for(const x of [2,-3,2,-1]){
      t.push(body,{x,y:0});
      for(let i=0;i<60;i++)t.advance(dt,body,body);
      expect(volume(t)).toBeCloseTo(f,11);
    }
    if(f===1||!f)expect(t.snapshot().speeds.every(v=>v===0)).toBe(true);
  }
});
