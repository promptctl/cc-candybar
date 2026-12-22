import { action, control, flexSlots, light, liquid, mount, value, type Output } from "@promptctl/motion";
import { richStrip } from "@promptctl/motion/rich";
import { threeDevice } from "@promptctl/motion/three";
import { handClock, until } from "./runner";

// [LAW:verifiable-goals] Observe actual browser transfers and device
// lifetime. Never substitute GL results or put timing limits on the bot.
export async function measureDevice() {
  const contexts = new Set<WebGL2RenderingContext>();
  const canvas = HTMLCanvasElement.prototype, pen = CanvasRenderingContext2D.prototype;
  const gl = WebGL2RenderingContext.prototype;
  const {getContext} = canvas, {drawImage} = pen, {texImage2D,texSubImage2D}=gl;
  const presentation:number[]=[];
  let copies=0,pixels=0,uploads=0;
  const display=handClock(0),output=threeDevice();
  const timed:Output={
    connect(stage,invalidate){
      const screen=output.connect(stage,invalidate);
      return {...screen,present(picture){
        const start=performance.now();
        screen.present(picture);
        presentation.push(performance.now()-start);
      }};
    }
  };
  const settings={offset:{x:.32,y:-.05},aim:{x:0,y:.24},depth:.12,candela:2.9,color:0xffddbb};
  const source=value(settings);
  const send=action(()=>{}),reading=value({label:"A17 42%",action:send});
  const sample=control(reading);
  const row=[control({label:"Drive",action:send}),sample,control({label:"Stop",action:send})];
  const close:Array<()=>void>=[];
  function connect(layout:typeof flexSlots,width:number){
    const stage=document.body.appendChild(document.createElement("div"));
    stage.style.cssText="width:"+width+"px;height:112px;font:14px/30px monospace";
    const v=mount({...layout(stage,timed),clock:display.clock},row);
    close.push(()=>{v.dispose();stage.remove();});
    v.attach(light({x:0,y:0},source));
    v.attach(liquid(sample,{fill:.42}));
    return v;
  }
  // [LAW:no-shared-mutable-globals] exception: the isolated Chrome page
  // owns its API probes until both views have released their resources.
  const watchUpload={apply(fn:typeof texImage2D|typeof texSubImage2D,self:unknown,args:unknown[]){
    if(args.at(-1) instanceof HTMLCanvasElement)uploads++;
    return Reflect.apply(fn,self,args);
  }};
  try{
    canvas.getContext=new Proxy(getContext,{apply(fn,self,args){
      const ctx=Reflect.apply(fn,self,args);
      if(ctx instanceof WebGL2RenderingContext)contexts.add(ctx);
      return ctx;
    }});
    pen.drawImage=new Proxy(drawImage,{apply(fn,self,args){
      const result=Reflect.apply(fn,self,args);
      if(Array.from(contexts).some(context=>context.canvas===args[0])){
        copies++;
        pixels+=self.canvas.width*self.canvas.height;
      }
      return result;
    }});
    gl.texImage2D=new Proxy<typeof texImage2D>(texImage2D,watchUpload);
    gl.texSubImage2D=new Proxy<typeof texSubImage2D>(texSubImage2D,watchUpload);
    const strip=connect(richStrip,638),panel=connect(flexSlots,512);
    await until("shared graphics device",()=>[strip,panel].every(v=>{
      const status=v.status.get();
      if(status.state==="failed"||status.state==="stale")throw status.cause;
      return status.state==="current";
    }));
    display.turn(90);display.turn(90);
    if(display.pending())throw Error("the resting apparatus kept drawing");
    const [device]=contexts;
    if(!device||contexts.size!==1)throw Error("expected one shared WebGL context");
    copies=pixels=uploads=presentation.length=0;
    for(let i=1;i<=3;i++){
      source.set({...settings,offset:{x:.32+.037*i,y:-.05}});
      display.turn(17);
    }
    const sweep={copies,pixels,uploads,presentMs:presentation.slice()};
    if(uploads || copies!==6 || pixels!==3*(638+512)*112 || display.pending())
      throw Error("Moving only the source changed ink or kept work alive "+JSON.stringify(sweep));
    reading.set({label:"A17 61%",action:send});
    if(uploads!==2)throw Error("Expected a single new text texture per view, got "+uploads);
    strip.dispose();
    copies=0;
    source.set({...settings,candela:1});display.turn(17);
    if(copies!==1||device.isContextLost()||contexts.size!==1||panel.status.get().state!=="current")
      throw Error("The surviving view lost its device");
    panel.dispose();
    if(!device.isContextLost()||display.pending())throw Error("The final owner left graphics work live");
    return {sweep,labelUploads:uploads,devices:contexts.size};
  }finally{
    canvas.getContext=getContext;pen.drawImage=drawImage;
    gl.texImage2D=texImage2D;gl.texSubImage2D=texSubImage2D;
    for(const dispose of close)dispose();
  }
}
