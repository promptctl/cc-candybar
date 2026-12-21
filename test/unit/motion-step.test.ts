import { Timeline,stepSeconds } from "../../src/motion/time";
import { combinedLoad, subdivisions, type Spring } from "../../src/motion/loads";

test("a fraction survives a long stall but time asleep cannot move a new body",()=>{
  const t=new Timeline();
  const dt=stepSeconds*1000;
  t.wake(0);
  let steps=0;
  const go=()=>{steps++;return true;};
  t.advance(dt/2,go);
  expect(steps).toBe(0);
  t.advance(1000,go);
  expect(steps).toBe(24);
  expect(t.suspendedSeconds).toBeCloseTo((1000-dt/2-100)/1000);
  t.advance(1000+dt/2,go);
  expect(steps).toBe(25);
  t.advance(1000+2*dt,()=>false);
  expect(t.awake).toBe(false);
  t.wake(10000);
  t.advance(10000+dt/2,go);
  expect(steps).toBe(25);
  t.advance(10000+dt,go);
  expect(steps).toBe(26);
});

test("both loads see the same point velocity, rotation and support displacement",()=>{
  const body={center:{x:0,y:0},velocity:{x:0,y:0},angle:0,spin:2,mass:1,inertia:0.1};
  const spring:Spring={local:{x:0,y:0},frequency:1/(2*Math.PI),damping:.5,target:()=>({x:1,y:0}),upright:true};
  const grip={...spring,local:{x:.5,y:0},target:()=>({x:.5,y:0}),upright:false};
  const loads=new Set([spring,grip]);
  const result=combinedLoad(body,loads);
  expect(result.force).toEqual({x:1,y:-1});
  expect(result.torque).toBeCloseTo(-.7);
  expect(combinedLoad(body,new Set([grip,spring]))).toEqual(result);
  expect(subdivisions([{state:body,springs:loads}],stepSeconds,0)).toBe(1);
  const stiff={...grip,frequency:24};
  expect(subdivisions([{state:body,springs:new Set([stiff])}],stepSeconds,0)).toBeGreaterThan(1);
  expect(subdivisions([],stepSeconds,480)).toBe(2);
  expect(subdivisions([{state:body,springs:loads}],stepSeconds,480)).toBe(3);
});
