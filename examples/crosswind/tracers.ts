import type {Grain,Launch} from "@promptctl/motion";

const fiber={label:"Fibers",material:{mass:.00000057,area:.000123,coefficient:1.2} satisfies Grain};
const grit={label:"Grains",material:{mass:.000023,area:.000009,coefficient:.85} satisfies Grain};
const thread={length:.019,width:.0038,hue:182};
const bead={length:.010,width:.009,hue:30};
export const pairsPerRelease=36;
export function mixture(swap:boolean){
  const [a,b]=swap?[grit,fiber] as const:[fiber,grit] as const;
  return [{...a,ink:thread},{...b,ink:bead}];
}

// [LAW:verifiable-goals] Every pair shares a launch position and
// velocity. A replay varies only the factor the operator changes.
export function tracers(pairs:number,swap:boolean):readonly Launch[]{
  const outlet=Array.from({length:pairs},(_,i)=>{
    const angle=i*2.399963229728653;
    const r=Math.sqrt((i+.5)/pairs),u=r*Math.cos(angle),v=r*Math.sin(angle);
    return {
      offset:{x:.458+.102*u,y:-.102+.037*v},
      velocity:{x:1.18+u*.84,y:-1.12+v*.46}
    };
  });
  return mixture(swap).flatMap(({material,ink})=>outlet.map(site=>({...site,material,ink})));
}
