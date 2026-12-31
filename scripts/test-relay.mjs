import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import worker from '../dist/server/index.js'
const db=new DatabaseSync(':memory:')
for(const n of ['0002_jobs','0003_jobs_expiry'])db.exec(readFileSync('dist/drizzle/'+n+'.sql','utf8'))
const store=new Map()
globalThis.fetch=async (url,{headers})=>{
 assert.equal(url,'https://auth.example.test/auth/v1/user')
 return Response.json({id:headers.Authorization.slice(7)})
}
const env={SUPABASE_URL:'https://auth.example.test',SUPABASE_ANON_KEY:'test',SOMA_RELAY_TOKEN:'test',DB:{prepare:q=>({bind:(...args)=>({first:()=>db.prepare(q).get(...args),run:()=>({meta:db.prepare(q).run(...args)})})})},BUCKET:{
 get:key=>store.get(key),head:key=>store.get(key),
 put:(key,data)=>store.set(key,{uploaded:new Date(),arrayBuffer:()=>data}),delete:key=>store.delete(key),list:()=>({objects:[]})
}}
const origin='https://soma-daily-move.futurebush256.chatgpt.site'
const post=(user,obj,relay=false)=>worker.fetch(new Request(origin+(relay?'/api/relay':'/api/soma'),{method:'POST',headers:{origin,cookie:user?'soma_access='+user:'','content-type':'application/json',authorization:'Bearer test'},body:JSON.stringify(obj)}),env)
const relay=async obj=>(await post('',obj,true)).json()
await relay({action:'ping',result:{available:true}})
const ask=name=>post(name,{host:'Soma AI',messages:[{role:'user',content:name}]})
const users=Array.from({length:10},(_,i)=>'user'+i)
const tickets=await Promise.all(users.map(async u=>{const res=await ask(u);assert.equal(res.status,202);return (await res.json()).ticket}))
assert.equal(new Set(tickets).size,10)
assert.equal((await post('other',{ticket:tickets[0]})).status,403)
await post(users[0],{ticket:tickets[0],cancel:true})
const taken=(await Promise.all(users.map(()=>relay({action:'take'})))).filter(x=>x.id)
assert.equal(taken.length,9)
assert.equal(new Set(taken.map(x=>x.id)).size,9)
await Promise.all(taken.reverse().map(t=>relay({action:'update',id:t.id,result:{answer:t.messages[0].content,done:true}})))
for(const [index,ticket] of tickets.entries()){
 const res=await post(users[index],{ticket})
 if(index)assert.equal((await res.json()).answer,users[index])
 else assert.equal(res.status,410)
}
console.log('10 concurrent jobs, atomic claiming, cancellation and isolated responses passed')
