import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,readdirSync} from 'node:fs'
import worker from '../dist/server/index.js'

const db=new DatabaseSync(':memory:')
for(const file of readdirSync('dist/drizzle').filter(name=>name.endsWith('.sql')).sort())db.exec(readFileSync('dist/drizzle/'+file,'utf8'))
const DB={prepare:sql=>({bind:(...args)=>({first:()=>db.prepare(sql).get(...args),run:()=>({meta:db.prepare(sql).run(...args)})})})}
const origin='https://example.org'
const users={
 'access-a':{id:'a',email:'a@example.org',app_metadata:{provider:'email'},created_at:'2025-09-12T00:00:00.000Z'},
 'access-b':{id:'b',email:'b@example.org',app_metadata:{provider:'google'},created_at:'2025-10-12T00:00:00.000Z'},
 'access-new':{id:'new-user',email:'new@example.org',app_metadata:{provider:'google'},created_at:'2026-01-12T00:00:00.000Z'}
}
const upstream=[]
globalThis.fetch=async(url,options={})=>{
 const target=new URL(url),path=target.pathname+target.search
 const headers=new Headers(options.headers)
 upstream.push({path,headers,body:options.body?JSON.parse(options.body):null})
 if(path==='/auth/v1/user'){
  const user=users[(headers.get('authorization')||'').replace('Bearer ','')]
  return user?Response.json(user):Response.json({message:'expired'},{status:401})
 }
 if(path==='/auth/v1/token?grant_type=refresh_token'){
  return Response.json({access_token:'access-a',refresh_token:'refresh-a-new',expires_in:3600,user:users['access-a']})
 }
 if(path==='/auth/v1/token?grant_type=pkce'){
  return Response.json({access_token:'access-new',refresh_token:'refresh-new',expires_in:3600,user:users['access-new']})
 }
 if(path==='/auth/v1/token?grant_type=password'){
  return Response.json({access_token:'access-a',refresh_token:'refresh-a',expires_in:3600,user:users['access-a']})
 }
 if(path.startsWith('/auth/v1/signup?')){
  return Response.json({user:{id:'new-user',email:'new@example.org'}})
 }
 if(path==='/auth/v1/logout')return new Response(null,{status:204})
 return Response.json({message:'unexpected auth request'},{status:404})
}
const env={DB,SUPABASE_URL:'https://project.supabase.co',SUPABASE_ANON_KEY:'test-public-key'}
const request=(path,method='GET',body,identity='',extra={})=>worker.fetch(new Request(origin+path,{
 method,
 headers:{
  origin:origin,
  ...(method==='GET'?{}:{'Content-Type':'application/json','X-Soma':path.startsWith('/api/auth/')?'auth':'account'}),
  ...(identity?{cookie:identity}:{}),
  ...extra
 },
 body:method==='GET'?undefined:JSON.stringify(body)
}),env)
const profile={list:[],videos:[],archive:[],on:[true,true,true,true]}
const cookieA='soma_access=access-a; soma_refresh=refresh-a'

assert.deepEqual(await (await request('/api/auth/config')).json(),{configured:true})
assert.deepEqual(await (await request('/api/account')).json(),{state:'guest',authAvailable:true})
assert.equal((await request('/api/account','POST',{data:profile})).status,401)
assert.equal((await request('/api/account','POST',{data:profile},cookieA,{origin:'https://other.org'})).status,403)

const emailSignup=await request('/api/auth/email','POST',{action:'signup',email:'new@example.org',password:'a-safe-password'},'',{})
assert.equal(emailSignup.status,200)
assert.deepEqual(await emailSignup.json(),{confirmationRequired:true})
const transaction=db.prepare('SELECT state,verifier FROM soma_auth_transactions').get()
assert.match(upstream.findLast(call=>call.path.startsWith('/auth/v1/signup?')).body.code_challenge,/^[A-Za-z0-9_-]{43}$/)
const signupRedirect=new URL(decodeURIComponent(upstream.findLast(call=>call.path.startsWith('/auth/v1/signup?')).path.split('redirect_to=')[1]))
assert.equal(signupRedirect.pathname,'/api/auth/callback')
assert.equal(signupRedirect.searchParams.get('state'),transaction.state)

const callback=await request('/api/auth/callback?code=single-use-code&state='+transaction.state)
assert.equal(callback.status,302)
assert.ok((callback.headers.get('set-cookie')||'').includes('soma_access=access-new'))
assert.equal(upstream.findLast(call=>call.path==='/auth/v1/token?grant_type=pkce').body.code_verifier,transaction.verifier)
assert.equal(db.prepare('SELECT state FROM soma_auth_transactions').get(),undefined)
assert.equal((await (await request('/api/account','GET',undefined,'soma_access=access-new')).json()).state,'new')

const created=await request('/api/account','POST',{data:profile},cookieA)
assert.equal(created.status,200)
const {revision}=await created.json()
assert.ok(revision)
assert.equal((await request('/api/account','POST',{data:profile},cookieA)).status,409)
assert.equal((await (await request('/api/account','GET',undefined,'soma_access=access-b')).json()).state,'new')
assert.equal((await request('/api/account','PUT',{revision,data:{...profile,list:[1]}},'soma_access=access-b')).status,409)
assert.equal((await request('/api/account','DELETE',{revision},'soma_access=access-b')).status,409)
const saved=await request('/api/account','PUT',{revision,data:{...profile,list:[1]}},cookieA)
assert.equal(saved.status,200)
const savedRevision=(await saved.json()).revision
assert.deepEqual((await (await request('/api/account','GET',undefined,cookieA)).json()).data.list,[1])

const avatar='data:image/jpeg;base64,/9j/2Q=='
assert.equal((await request('/api/account/profile','POST',{username:'x',avatar},'soma_access=access-b')).status,400)
db.prepare('INSERT INTO soma_user_profiles (owner_id,username,avatar,display_name,updated) VALUES(?,?,?,?,?)').run('b','Legacy User',avatar,'',Date.now())
const legacyProfile=(await (await request('/api/account','GET',undefined,'soma_access=access-b')).json()).profile
assert.match(legacyProfile.display_name,/^[\u4e00-\u9fff]{4}$/)
assert.equal((await (await request('/api/account','GET',undefined,'soma_access=access-b')).json()).profile.display_name,legacyProfile.display_name)
assert.equal(legacyProfile.bio,'')
assert.equal(legacyProfile.wallpaper,'')
const profileSave=await request('/api/account/profile','POST',{username:'Soma User',avatar},cookieA)
assert.equal(profileSave.status,200)
const initialProfile=(await profileSave.json()).profile
assert.equal(initialProfile.username,'Soma User')
assert.match(initialProfile.display_name,/^[\u4e00-\u9fff]{4}$/)
assert.equal(initialProfile.bio,'')
assert.equal(initialProfile.wallpaper,'')
assert.equal((await request('/api/account/profile','POST',{username:'Changed Name',avatar},cookieA)).status,409)
const wallpaper='data:image/jpeg;base64,/9j/2Q=='
assert.equal((await request('/api/account/profile','PUT',{username:'Legacy User'},cookieA)).status,409)
const profileEdit=await request('/api/account/profile','PUT',{username:'Changed Name',displayName:'小鹿团子',avatar,bio:'记录日常的健康习惯',wallpaper},cookieA)
assert.equal(profileEdit.status,200)
const editedProfile=(await profileEdit.json()).profile
assert.equal(editedProfile.display_name,'小鹿团子')
assert.equal(editedProfile.username,'Changed Name')
assert.equal(editedProfile.bio,'记录日常的健康习惯')
assert.equal(editedProfile.wallpaper,wallpaper)
assert.equal((await request('/api/account/profile','PUT',{displayName:'x',avatar},cookieA)).status,400)
assert.equal((await request('/api/account/profile','PUT',{bio:'简'.repeat(121)},cookieA)).status,400)
assert.equal((await request('/api/account/profile','PUT',{wallpaper:'data:image/png;base64,AA=='},cookieA)).status,400)
const memberAccount=await (await request('/api/account','GET',undefined,cookieA)).json()
assert.equal(memberAccount.needsProfile,false)
assert.equal(memberAccount.provider,'email')
assert.equal(memberAccount.createdAt,'2025-09-12T00:00:00.000Z')
assert.equal(memberAccount.profile.display_name,'小鹿团子')
assert.equal(memberAccount.profile.username,'Changed Name')
assert.equal(memberAccount.profile.bio,'记录日常的健康习惯')
assert.equal(memberAccount.profile.wallpaper,wallpaper)

const oauth=await request('/api/auth/oauth','POST',{provider:'apple'})
assert.equal(oauth.status,200)
const oauthUrl=new URL((await oauth.json()).url)
assert.equal(oauthUrl.searchParams.get('provider'),'apple')
assert.equal(oauthUrl.searchParams.get('code_challenge_method'),'s256')
const oauthState=new URL(oauthUrl.searchParams.get('redirect_to')).searchParams.get('state')
assert.ok(db.prepare('SELECT verifier FROM soma_auth_transactions WHERE state=?').get(oauthState))

const passwordLogin=await request('/api/auth/email','POST',{action:'signin',email:'a@example.org',password:'a-safe-password'})
assert.equal(passwordLogin.status,200)
assert.ok((passwordLogin.headers.get('set-cookie')||'').includes('soma_access=access-a'))
const refreshed=await request('/api/account','GET',undefined,'soma_access=expired; soma_refresh=refresh-a')
assert.equal(refreshed.status,200)
assert.ok((refreshed.headers.get('set-cookie')||'').includes('soma_refresh=refresh-a-new'))
assert.equal((await refreshed.json()).state,'member')
assert.equal((await request('/api/auth/logout','POST',{},cookieA)).status,200)

const unconfigured=await worker.fetch(new Request(origin+'/api/auth/config'),{DB})
assert.deepEqual(await unconfigured.json(),{configured:false})
console.log('Supabase account checks passed')
