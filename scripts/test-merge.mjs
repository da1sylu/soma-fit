import assert from 'node:assert/strict'
import {mergeProfile,sameProfile} from '../client/reconcile.js'
const base={list:[{id:'a',v:4},{id:'b',v:2}],videos:[],on:[true,true,true,true]}
const local={...base,list:[{id:'a',v:8},{id:'l'}]}
const remote={...base,list:[...base.list,{id:'r'}],dailyBase:1800}
const {data,conflicts}=mergeProfile(base,local,remote)
assert.deepEqual(conflicts,[])
assert.deepEqual(data.list,[{id:'a',v:8},{id:'l'},{id:'r'}])
assert.equal(data.dailyBase,1800)
remote.list[0]={id:'a',v:7}
assert.equal(mergeProfile(base,local,remote).conflicts.length,1)
assert.equal(mergeProfile(base,local,remote,'remote').data.list[0].v,7)
assert.equal(mergeProfile(base,local,remote,'local').data.list[0].v,8)
assert(!sameProfile({state:'member',scope:'owner1'},{state:'member',scope:'owner2'}))
assert(!sameProfile({state:'member'},{state:'member'}))
console.log('Cross-account guard, edits, additions, deletes, same-record conflicts passed')
globalThis.location={href:'https://example.test/'}
globalThis.window=new EventTarget()
globalThis.document=Object.assign(new EventTarget(),{cookie:''})
globalThis.sessionStorage={getItem:()=>null,removeItem:()=>{}}
globalThis.BroadcastChannel=undefined
const old={...base,list:[]}
const remoteProfile={state:'member',scope:'abc',revision:'r1',data:old}
let writes=0
globalThis.fetch=async (url,request)=>{
 if(request.method==='GET')return Response.json(remoteProfile)
 writes++
 const body=JSON.parse(request.body)
 if(body.revision!==remoteProfile.revision)return Response.json({}, {status:409})
 remoteProfile.data=body.data;remoteProfile.revision='r3'
 return Response.json({revision:'r3',updated:123})
}
const mod=await import('../client/account.js')
await mod.boot()
remoteProfile.revision='r2'
remoteProfile.data={...old,list:[{id:'remote'}]}
mod.write(false,'test',{...old,list:[{id:'local'}]})
window.dispatchEvent(new Event('online'))
await new Promise(r=>setTimeout(r,30))
assert.equal(writes,2)
assert.deepEqual(remoteProfile.data.list.map(r=>r.id).sort(),['local','remote'])
remoteProfile.scope='xyz';remoteProfile.revision='r4'
mod.write(false,'test',{...old,list:[{id:'wrong'}]})
window.dispatchEvent(new Event('online'))
await new Promise(r=>setTimeout(r,30))
assert.equal(writes,3)
assert(!remoteProfile.data.list.some(r=>r.id==='wrong'))
console.log('Client 409 refresh and retry passed; changed profile blocked')
