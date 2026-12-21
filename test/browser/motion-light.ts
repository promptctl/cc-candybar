import {action,control,type Output,type Beam,type Pose,type Finish,type LiquidSample} from "@promptctl/motion";
import {threeDevice} from "@promptctl/motion/three";

// [LAW:verifiable-goals] Exercise the public drawing boundary with
// prescribed samples. At half the lamp depth the vane's shadow has to
// cross x = 2 * vane.x - lamp.x. Neither target knows about the vane.
export function inspect(doc:Document) {
 const stage=doc.body.appendChild(doc.createElement("div"));
 stage.style.cssText="position:relative;width:640px;height:255px;font:15px/32px monospace";
 const device=threeDevice(), output=device.connect(stage,()=>{});
 const canvas=stage.querySelector("canvas")!,pen=canvas.getContext("2d")!;
 type Picture=Parameters<ReturnType<Output["connect"]>["present"]>[0];
 const m=(x:number,y:number)=>({x:x/480,y:y/480});
 const zero=m(0,0);
 const content={label:"",action:action(()=>{})};
 const material:Finish={ink:0,albedo:0xdf9a39,roughness:.62,depth:0,castsShadow:true};
 function plate(x:number,y:number,width:number,height:number,finish=material){
    const center=m(x,y);
    const pose:Pose={center,angle:0,support:center,mass:.12,inertia:.001,velocity:zero,spin:0,
      normalImpulse:zero,normalTotal:0,lastContact:undefined,airLoad:{force:zero,torque:0},presence:"visible"};
    return {content,pose,finish,aperture:1,
     slot:{center:{x,y},spans:[{x:x-width/2,y:y-height/2,width,height,text:""}]}};
 }
 const left=control(content),right=control(content),fin=control(content);
 const tank=plate(200,155,200,50);
 const neighbor=plate(422,155,178,50,{...material,albedo:0x99a9bd});
 const spot:Beam={at:m(330,13),depth:.12,aim:m(-40,142),candela:3.2,color:0xffffff};
 function draw(drawings:Picture["drawings"],lights:Beam[]){
    output.present({drawings,fields:new Map(),fixtures:[],lights,
      fit:{validUntil:Infinity,extent:m(640,255),slots:new Map(Array.from(drawings,([c,d])=>[c,d.slot])),owns:()=>false}});
 }
 function show(x:number|undefined,lights:Beam[],water?:LiquidSample){
    const vessel={...tank,pose:{...tank.pose,liquid:water}};
    const drawings=new Map([[left,vessel],[right,neighbor]]);
    if(x!==undefined)drawings.set(fin,plate(x,84,35,21,{...material,depth:.06}));
    draw(drawings,lights);
 }
 function red(x:number,y=155){
   const scale=doc.defaultView!.devicePixelRatio;
   return pen.getImageData(Math.floor(x*scale),Math.floor(y*scale),1,1).data[0]!;
 }
 try {
  show(260,[spot]);
  const first=[red(190),red(402)] as const;
  show(366,[spot]);
  const next=[red(190),red(402)] as const;
  show(undefined,[spot]);
  const clear=[red(190),red(402)] as const;
  if(next[0]-first[0]<25||first[1]-next[1]<25||Math.abs(clear[1]-first[1])>3||Math.abs(clear[0]-next[0])>3)
    throw Error("Expected the vane to move its shadow between receivers "+JSON.stringify({first,next,clear}));
  show(260,[spot,{...spot,at:m(108,10)}]);
  const second=red(190);
  if(second-first[0]<20)throw Error("An independent lamp did not reach the shaded surface");
  // Opposite slopes cross at the same pixel. Only the normal changes.
  function reflection(slope:number){
    show(undefined,[{...spot,at:m(505,12),aim:m(-300,145)}],{
      fill:.5,length:.3,breadth:.004,height:.05,mass:.03,floor:"bottom",
      depths:Array.from({length:20},(_,i)=>.025+(i-9.5)*slope*.015),
      velocities:Array(21).fill(0)
    });
    const scale=doc.defaultView!.devicePixelRatio;
    return pen.getImageData(Math.floor(200*scale),Math.floor(153.5*scale),1,1).data[1]!;
  }
  const toward=reflection(-.146),away=reflection(.146);
  if(toward-away<3)throw Error("The free surface lost its normal "+toward+" / "+away);
  // Sample a gold patch above the back tank's water. An overlapping
  // full tank must reveal it when its aperture closes, including the
  // last frame where no pane remains to write a coverage mask.
  function departing(fill:number,aperture:number){
    const liquid:LiquidSample={fill,length:.3,breadth:.004,height:.05,mass:.06*fill,floor:"bottom",
      depths:Array(20).fill(.05*fill),velocities:Array(21).fill(0)};
    return {...tank,aperture,pose:{...tank.pose,presence:"exiting" as const,liquid}};
  }
  const back=departing(.2,.9);
  const overlap=(aperture:number)=>{
    draw(new Map([[left,back],[right,departing(1,aperture)]]),[]);
    return red(220);
  };
  const covered=overlap(.8),exposed=overlap(.4),closed=overlap(0);
  if(exposed-covered<40||Math.abs(closed-exposed)>2)throw Error("A closed vessel leaked into its neighbor "+[covered,exposed,closed]);
  return {pixels:[canvas.width,canvas.height],first,next,clear,second,toward,away};
 } finally {
  output.dispose();
  stage.remove();
 }
}
