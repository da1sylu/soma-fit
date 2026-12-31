export const goals=[15,30,45,60,75,90,105,120,0]
const last=goals.length-1
export const goalAt=p=>goals[Math.max(0,Math.min(last,Math.round(p)))]
export function Duration({react,goal,change}){
 const h=react.createElement
 const current=react.useRef(goal)
 const [drag,setDrag]=react.useState(null)
 const position=drag??goals.indexOf(goal)
 const label=goal?goal+' 分钟':'自由'
 function commit(value){
  if(value===current.current)return
  const count=Math.abs(goals.indexOf(value)-goals.indexOf(current.current))
  current.current=value
  change(value)
  try{
   const bridge=globalThis.webkit?.messageHandlers?.somaTick
   if(bridge)bridge.postMessage(count)
   else globalThis.navigator?.vibrate?.(count===1?18:Array.from({length:count*2-1},(_,i)=>i%2?22:18))
  }catch{}
 }
 function move(p){
  setDrag(p)
  const value=goalAt(p)
  commit(value)
 }
 function keys(e){
  const targets={ArrowLeft:position-1,ArrowRight:position+1,ArrowUp:position+1,ArrowDown:position-1,Home:0,End:last,PageUp:position+1,PageDown:position-1}
  if(!(e.key in targets))return
  e.preventDefault()
  setDrag(null)
  commit(goalAt(targets[e.key]))
 }
 return h('div',{className:'goalSlider',style:{'--fraction':position/last}},
  h('input',{type:'range',min:0,max:last,step:1,value:position,'aria-label':'目标时长','aria-valuetext':label,
   onChange:e=>move(Number(e.target.value)),onKeyDown:keys,onPointerUp:()=>setDrag(null),onPointerCancel:()=>setDrag(null),onBlur:()=>setDrag(null)}),
  h('div',{className:'goalRail','aria-hidden':true},
   h('div',{className:'goalFill'}),
   goals.slice(0,last).map((n,i)=>h('i',{key:n,style:{left:(i+.5)/last*100+'%',opacity:position>=i+.5?1:0}})),
   h('span',null,label)))
}
