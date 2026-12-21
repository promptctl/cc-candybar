import {capture,sweep} from "../../src/motion/sweep";
import {siteAt} from "../../src/motion/loads";

const center={x:0,y:0},pose={angle:0,center};
const boxes=[{x:0,y:0,width:1,height:.01},{x:0,y:.1,width:.1,height:.1}];
test("a sweep distinguishes separated spans, moving edges, initial overlap and angular motion",()=>{
  const still={boxes,before:pose,after:pose};
  expect(sweep(still,{x:-1,y:.05},{x:2,y:.05})).toBeUndefined();
  expect(sweep(still,{x:.01,y:.15},{x:2,y:.15})!.at).toBe(0);
  const moving={...still,after:{...pose,center:{x:0,y:1}}};
  const probe={x:.5,y:.3};
  expect(sweep(moving,probe,probe)!.at).toBeCloseTo(.29,9);
  const turning={...still,after:{...pose,angle:Math.PI/2}};
  expect(sweep(turning,probe,probe)!.at).toBeCloseTo((Math.atan2(.3,.5)-Math.asin(.01/Math.hypot(.3,.5)))*2/Math.PI,5);
  const clear={x:.75,y:.75};
  expect(sweep(turning,clear,clear)).toBeUndefined();
});

test("an off-axis collector and grain leave the impact with the same point velocity",()=>{
  const body={center,velocity:{x:2,y:-.4},mass:.45,angle:.8,inertia:.012,spin:5};
  const v={x:-.3,y:.4},local={x:.1,y:-.05},mass=.05;
  const {point,impulse}=capture(body,local,v,mass);
  const after={...body,
    velocity:{x:body.velocity.x+impulse.x/body.mass,y:body.velocity.y+impulse.y/body.mass},
    spin:body.spin+(point.x*impulse.y-point.y*impulse.x)/body.inertia,
  };
  const {speed}=siteAt(after,local);
  expect(speed.x).toBeCloseTo(v.x-impulse.x/mass,10);
  expect(speed.y).toBeCloseTo(v.y-impulse.y/mass,10);
});
