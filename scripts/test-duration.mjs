import assert from 'node:assert/strict'
import {goalAt,Duration} from '../client/duration.js'
let goal=0,drag=null
const current={current:0};const react={useRef:()=>current,createElement:(type,props,...children)=>({type,...props,children}),useState:()=>[drag,v=>drag=v]}
const input=()=>Duration({react,goal,change:n=>goal=n}).children[0]
assert.equal(input().step,1)
assert.equal(input().value,8)
for(const [index,n] of [15,30,45,60,75,90,105,120].entries()){
 input().onChange({target:{value:String(index)}})
 input().onPointerUp()
 assert.equal(goal,n)
 assert.equal(input()['aria-valuetext'],n+' 分钟')
}
input().onChange({target:{value:'3.32'}})
assert.equal(input().value,3.32)
input().onPointerUp()
assert.equal(input().value,3)
input().onChange({target:{value:'8'}})
input().onPointerUp()
assert.equal(goal,0)
assert.equal(input()['aria-valuetext'],'自由')
for(const [key,n] of [['ArrowLeft',120],['Home',15],['ArrowRight',30],['End',0]]){
 input().onKeyDown({key,preventDefault(){}})
 assert.equal(goal,n)
}
console.log('Duration checks passed')

let pulses=[]
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{vibrate:ms=>pulses.push(ms)}})
for(const n of [7.99,7.8,7.45,7.4,7.1,6.4])input().onChange({target:{value:n}})
assert.deepEqual(pulses,[18,18])
assert.equal(goal,105)
const dots=Duration({react,goal,change:n=>goal=n}).children[1].children[1]
assert.equal(dots.length,8)
assert.equal(dots.filter(dot=>dot.style.opacity).length,6)
console.log('Node and haptic checks passed')

input().onChange({target:{value:7.51}})
input().onChange({target:{value:4}})
assert.deepEqual(pulses.slice(2),[[18,22,18],[18,22,18,22,18,22,18]])
