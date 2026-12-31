const accountHeaders = cookies => {
 const headers=new Headers({'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'})
 for(const cookie of cookies)headers.append('Set-Cookie',cookie)
 return headers
}
function authConfig(env){
 if(typeof env.SUPABASE_URL!=='string'||typeof env.SUPABASE_ANON_KEY!=='string'||!env.SUPABASE_ANON_KEY)return null
 let url
 try{url=new URL(env.SUPABASE_URL)}catch{return null}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/')return null
 if(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))return null
 return {url:url.origin,key:env.SUPABASE_ANON_KEY}
}
const cookieValue=(request,name)=>{
 const match=request.headers.get('cookie')?.match(new RegExp('(?:^|;\\s*)'+name+'=([^;]*)'))
 if(!match)return ''
 try{return decodeURIComponent(match[1])}catch{return ''}
}
const sessionCookie=(name,value,maxAge)=>name+'='+encodeURIComponent(value)+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+maxAge
const clearAuthCookies=[
 sessionCookie('soma_access','',0),
 sessionCookie('soma_refresh','',0),
 'soma_guest=; Path=/; Secure; SameSite=Lax; Max-Age=0'
]
async function supabaseRequest(config,path,{method='GET',body,accessToken}={}){
 const headers={apikey:config.key}
 if(accessToken)headers.Authorization='Bearer '+accessToken
 if(body!==undefined)headers['Content-Type']='application/json'
 const response=await fetch(config.url+'/auth/v1'+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})})
 const raw=await response.text()
 let data={}
 if(raw){try{data=JSON.parse(raw)}catch{if(response.ok)throw Error('Supabase returned invalid JSON')}}
 return {response,data}
}
function saveSession(cookies,session){
 if(typeof session?.access_token!=='string'||typeof session?.refresh_token!=='string')throw Error('Supabase returned an incomplete session')
 const seconds=Math.max(60,Math.min(Number(session.expires_in)||3600,86400))
 cookies.push(sessionCookie('soma_access',session.access_token,seconds))
 cookies.push(sessionCookie('soma_refresh',session.refresh_token,60*60*24*30))
 cookies.push('soma_guest=; Path=/; Secure; SameSite=Lax; Max-Age=0')
}
async function somaSession(request,env,cookies=[]){
 const config=authConfig(env)
 if(!config)return null
 const access=cookieValue(request,'soma_access'),refresh=cookieValue(request,'soma_refresh')
 if(access){
  const checked=await supabaseRequest(config,'/user',{accessToken:access})
  if(checked.response.ok&&typeof checked.data?.id==='string')return {user:checked.data,access}
  if(![401,403].includes(checked.response.status))throw Error('Unable to verify Supabase session')
 }
 if(refresh){
  const renewed=await supabaseRequest(config,'/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:refresh}})
  if(renewed.response.ok&&typeof renewed.data?.user?.id==='string'){
   saveSession(cookies,renewed.data)
   return {user:renewed.data.user,access:renewed.data.access_token}
  }
  if(renewed.response.status>=500)throw Error('Unable to refresh Supabase session')
 }
 if(access||refresh)cookies.push(...clearAuthCookies)
 return null
}
const accountReply=(data,status=200,cookies=[])=>Response.json(data,{status,headers:accountHeaders(cookies)})
async function createAuthTransaction(env){
 if(!env.DB)throw Object.assign(Error('账号服务暂不可用'),{status:503})
 const verifier=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('')
 const state=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('')
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)))
 const challenge=btoa(String.fromCharCode(...digest)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
 await env.DB.prepare('DELETE FROM soma_auth_transactions WHERE expires<=?').bind(Date.now()).run()
 await env.DB.prepare('INSERT INTO soma_auth_transactions (state,verifier,expires) VALUES(?,?,?)').bind(state,verifier,Date.now()+86400000).run()
 return {state,verifier,challenge}
}
async function consumeAuthTransaction(env,state){
 if(!env.DB||!/^[0-9a-f]{64}$/.test(state||''))return null
 return env.DB.prepare('DELETE FROM soma_auth_transactions WHERE state=? AND expires>? RETURNING verifier').bind(state,Date.now()).first()
}
function redirectResponse(url,cookies=[]){
 const headers=new Headers({Location:url,'Cache-Control':'no-store'})
 for(const cookie of cookies)headers.append('Set-Cookie',cookie)
 return new Response(null,{status:302,headers})
}
function authErrorRedirect(request,code){
 const url=new URL('/',request.url)
 url.searchParams.set('auth_error',code)
 return redirectResponse(url.toString(),clearAuthCookies)
}
async function accountAuthApi(request,env,path){
 const config=authConfig(env)
 const cookies=[]
 const reply=(data,status=200)=>Response.json(data,{status,headers:accountHeaders(cookies)})
 if(path==='/api/auth/config'){
  if(request.method!=='GET')return reply({},405)
  return reply({configured:!!config})
 }
 if(!config)return reply({error:'Supabase Auth 尚未配置'},503)
 if(path==='/api/auth/callback'){
  if(request.method!=='GET')return reply({},405)
  const url=new URL(request.url),code=url.searchParams.get('code'),state=url.searchParams.get('state')
  if(url.searchParams.has('error'))return authErrorRedirect(request,'oauth')
  if(!code||code.length>2048)return authErrorRedirect(request,'callback')
  const transaction=await consumeAuthTransaction(env,state)
  if(!transaction)return authErrorRedirect(request,'expired')
  const exchanged=await supabaseRequest(config,'/token?grant_type=pkce',{method:'POST',body:{auth_code:code,code_verifier:transaction.verifier}})
  if(!exchanged.response.ok||!exchanged.data?.user?.id)return authErrorRedirect(request,'oauth')
  saveSession(cookies,exchanged.data)
  return redirectResponse(new URL('/',request.url).toString(),cookies)
 }
 if(!['POST'].includes(request.method))return reply({},405)
 if(request.headers.get('origin')!==new URL(request.url).origin||!request.headers.get('content-type')?.startsWith('application/json')||request.headers.get('x-soma')!=='auth')return reply({},403)
 const length=Number(request.headers.get('content-length')||0)
 if(length>12000)return reply({error:'请求过大'},413)
 let body
 try{
  const raw=await request.text()
  if(new TextEncoder().encode(raw).length>12000)return reply({error:'请求过大'},413)
  body=JSON.parse(raw)
 }catch{return reply({error:'请求格式无效'},400)}
 if(path==='/api/auth/oauth'){
  if(!['google','apple'].includes(body?.provider))return reply({error:'登录方式无效'},400)
  if(!env.DB)return reply({error:'账号服务暂不可用'},503)
  const {state,challenge}=await createAuthTransaction(env)
  const redirectTo=new URL('/api/auth/callback?state='+state,request.url).toString()
  const authorize=new URL(config.url+'/auth/v1/authorize')
  authorize.searchParams.set('provider',body.provider)
  authorize.searchParams.set('redirect_to',redirectTo)
  authorize.searchParams.set('code_challenge',challenge)
  authorize.searchParams.set('code_challenge_method','s256')
  return reply({url:authorize.toString()})
 }
 if(path==='/api/auth/logout'){
  const session=await somaSession(request,env,cookies)
  const access=session?.access||''
  let revocationConfirmed=true
  if(access){
   try{
    const revoked=await supabaseRequest(config,'/logout',{method:'POST',accessToken:access})
    revocationConfirmed=revoked.response.ok||revoked.response.status===401
   }catch{revocationConfirmed=false}
  }
  cookies.push(...clearAuthCookies)
  return reply({ok:true,revocationConfirmed})
 }
 if(path!=='/api/auth/email')return reply({},404)
 const action=body?.action,email=typeof body?.email==='string'?body.email.trim().toLowerCase():'',password=body?.password
 if(!['signup','signin'].includes(action)||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||typeof password!=='string'||password.length<8||new TextEncoder().encode(password).length>128)return reply({error:'请输入有效邮箱和至少 8 位密码'},400)
 let authPath,authBody,state=''
 if(action==='signin'){
  authPath='/token?grant_type=password'
  authBody={email,password}
 }else{
  if(!env.DB)return reply({error:'账号服务暂不可用'},503)
  const transaction=await createAuthTransaction(env)
  state=transaction.state
  const challenge=transaction.challenge
  authPath='/signup?redirect_to='+encodeURIComponent(new URL('/api/auth/callback?state='+state,request.url).toString())
  authBody={email,password,code_challenge:challenge,code_challenge_method:'s256'}
 }
 const result=await supabaseRequest(config,authPath,{method:'POST',body:authBody})
 if(!result.response.ok){
  if(state)await env.DB.prepare('DELETE FROM soma_auth_transactions WHERE state=?').bind(state).run()
  const status=result.response.status===429?429:400
  return reply({error:action==='signin'?'邮箱或密码不正确，请重试。':status===429?'尝试次数过多，请稍后重试。':'无法创建账号，请检查邮箱或重试。'},status)
 }
 if(result.data?.access_token&&result.data?.refresh_token&&result.data?.user?.id){
  saveSession(cookies,result.data)
  return reply({ok:true})
 }
 return reply({confirmationRequired:true})
}
const nicknameStarts=['云朵','晚风','月光','山茶','柚子','星野','青柠','糯米','小满','橘猫','松果','麦芽']
const nicknameEnds=['汽水','团子','小鹿','糖糖','莓莓','小岛','兔兔','海盐','布丁','月饼','小鱼','星星']
function randomDisplayName(){
 const pick=items=>items[crypto.getRandomValues(new Uint32Array(1))[0]%items.length]
 return pick(nicknameStarts)+pick(nicknameEnds)
}
async function accountProfileApi(request,env){
 const cookies=[]
 const session=await somaSession(request,env,cookies)
 if(!session)return accountReply({error:'请先登录 Soma 账号'},401,cookies)
 if(!['POST','PUT'].includes(request.method))return accountReply({},405,cookies)
 if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')!=='application/json'||request.headers.get('x-soma')!=='account')return accountReply({},403,cookies)
 if(!env.DB)return accountReply({error:'暂时无法连接数据库'},503,cookies)
 const length=Number(request.headers.get('content-length')||0)
 if(length>350000)return accountReply({error:'图片过大，请重新选择'},413,cookies)
 let body
 try{
  const raw=await request.text()
  if(new TextEncoder().encode(raw).length>350000)return accountReply({error:'图片过大，请重新选择'},413,cookies)
  body=JSON.parse(raw)
 }catch{return accountReply({error:'请求格式无效'},400,cookies)}
 if(!body||typeof body!=='object'||Array.isArray(body))return accountReply({error:'请求格式无效'},400,cookies)
 const current=await env.DB.prepare('SELECT username,avatar,display_name,bio,wallpaper FROM soma_user_profiles WHERE owner_id=?').bind(session.user.id).first()
 if(request.method==='POST'&&current)return accountReply({error:'用户名仅可在首次设置时创建'},409,cookies)
 if(request.method==='PUT'&&!current)return accountReply({error:'账号资料尚未设置，请重新登录后重试'},409,cookies)
 const has=(key)=>Object.hasOwn(body,key)
 if(['username','displayName','avatar','bio','wallpaper'].some(key=>has(key)&&typeof body[key]!=='string'))return accountReply({error:'资料格式无效'},400,cookies)
 const username=(request.method==='POST'?(typeof body.username==='string'?body.username:''):has('username')?body.username:current.username||'').trim()
 const displayName=request.method==='POST'?randomDisplayName():(has('displayName')?body.displayName:current.display_name||randomDisplayName()).trim()
 const avatar=request.method==='POST'?body.avatar:has('avatar')?body.avatar:current.avatar
 const bio=request.method==='POST'?'':(has('bio')?body.bio:current.bio||'').trim()
 const wallpaper=request.method==='POST'?'':has('wallpaper')?body.wallpaper:current.wallpaper||''
 const validUsername=value=>Array.from(value).length>=2&&Array.from(value).length<=24&&/^[\p{L}\p{N}_ -]+$/u.test(value)
 const validImage=(value,maxLength,maxBytes)=>{
  if(typeof value!=='string'||value.length>maxLength||!value.startsWith('data:image/jpeg;base64,'))return false
  const encoded=value.slice('data:image/jpeg;base64,'.length)
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return false
  try{
   const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
   return bytes.length<=maxBytes&&bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255
  }catch{return false}
 }
 if(!validUsername(username))return accountReply({error:'用户名需为 2–24 个中英文字符、数字或空格'},400,cookies)
 if(Array.from(displayName).length<2||Array.from(displayName).length>24||!/^[\p{L}\p{N}_ -]+$/u.test(displayName))return accountReply({error:'昵称需为 2–24 个中英文字符、数字或空格'},400,cookies)
 if(Array.from(bio).length>120)return accountReply({error:'简介不能超过 120 个字符'},400,cookies)
 const duplicate=await env.DB.prepare('SELECT owner_id FROM soma_user_profiles WHERE username=? COLLATE NOCASE AND owner_id<>?').bind(username,session.user.id).first()
 if(duplicate)return accountReply({error:'用户名已被使用，请换一个'},409,cookies)
 if(!validImage(avatar,140000,100000))return accountReply({error:'请选择有效的头像照片'},400,cookies)
 if(wallpaper&&!validImage(wallpaper,300000,220000))return accountReply({error:'请选择有效的壁纸图片'},400,cookies)
 const profile={username,avatar,display_name:displayName,bio,wallpaper}
 const saved=request.method==='POST'
  ? await env.DB.prepare('INSERT INTO soma_user_profiles (owner_id,username,avatar,display_name,bio,wallpaper,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO NOTHING').bind(session.user.id,username,avatar,displayName,bio,wallpaper,Date.now()).run()
  : await env.DB.prepare('UPDATE soma_user_profiles SET username=?,avatar=?,display_name=?,bio=?,wallpaper=?,updated=? WHERE owner_id=?').bind(username,avatar,displayName,bio,wallpaper,Date.now(),session.user.id).run()
 if(saved.meta.changes!==1)return accountReply({error:'账号资料已更新，请重新加载'},409,cookies)
 return accountReply({profile},200,cookies)
}
async function accountApi(request,env){
 const cookies=[]
 const reply=(data,status=200)=>accountReply(data,status,cookies)
 const read=request.method==='GET'
 const session=await somaSession(request,env,cookies)
 if(!session)return reply({state:'guest',authAvailable:!!authConfig(env)},read?200:401)
 const owner=session.user.id
 const db=env.DB
 if(!db)return reply({error:'暂时无法连接数据库'},503)
 if(read){
  const row=await db.prepare('SELECT revision,payload,updated FROM soma_profiles WHERE owner_id=?').bind(owner).first()
  const profile=await db.prepare('SELECT username,avatar,display_name,bio,wallpaper FROM soma_user_profiles WHERE owner_id=?').bind(owner).first()
  if(profile&&!profile.display_name){
   const generated=randomDisplayName()
   const saved=await db.prepare("UPDATE soma_user_profiles SET display_name=? WHERE owner_id=? AND display_name=''").bind(generated,owner).run()
   profile.display_name=saved.meta.changes===1?generated:(await db.prepare('SELECT display_name FROM soma_user_profiles WHERE owner_id=?').bind(owner).first())?.display_name||generated
  }
  const email=typeof session.user.email==='string'?session.user.email:''
  const provider=typeof session.user.app_metadata?.provider==='string'?session.user.app_metadata.provider:session.user.identities?.[0]?.provider||'email'
  const createdAt=typeof session.user.created_at==='string'?session.user.created_at:''
  // Bound to the site identity and the current profile lifetime.
  const lifetime=row?.revision.includes('.')?row.revision.split('.')[0]:'legacy'
  const scope=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,lifetime])))),v=>v.toString(16).padStart(2,'0')).join('')
  return reply(row?{state:'member',scope,email,provider,createdAt,revision:row.revision,updated:row.updated,data:JSON.parse(row.payload),profile:profile||null,needsProfile:!profile}:{state:'new',email,provider,createdAt,profile:profile||null,needsProfile:!profile})
 }
 if(!['POST','PUT','DELETE'].includes(request.method))return reply({},405)
 if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('content-type')!=='application/json'||request.headers.get('x-soma')!=='account')return reply({},403)
 if(+request.headers.get('content-length')>1500000)return reply({},413)
 const raw=await request.text()
 if(new TextEncoder().encode(raw).length>1500000)return reply({},413)
 let body
 try{body=JSON.parse(raw)}catch{return reply({},400)}
 const tag=body?.revision
 if(request.method!=='POST'&&typeof tag!=='string')return reply({},400)
 let result
 const lifetime=request.method==='POST'?crypto.randomUUID():tag.includes('.')?tag.split('.')[0]:''
 const revision=(lifetime?lifetime+'.':'')+crypto.randomUUID(),updated=Date.now()
 if(request.method==='DELETE'){
  result=await db.prepare('DELETE FROM soma_profiles WHERE owner_id=? AND revision=?').bind(owner,tag).run()
 }else{
  const data=body?.data
  if(!Array.isArray(data?.list)||!Array.isArray(data.on)||data.on.length!==4||!Array.isArray(data.videos)||!Array.isArray(data.archive))return reply({},400)
  const payload=JSON.stringify(data)
  result=request.method==='POST'
   ? await db.prepare('INSERT INTO soma_profiles (owner_id,revision,payload,updated) VALUES(?,?,?,?) ON CONFLICT(owner_id) DO NOTHING').bind(owner,revision,payload,updated).run()
   : await db.prepare('UPDATE soma_profiles SET revision=?,payload=?,updated=? WHERE owner_id=? AND revision=?').bind(revision,payload,updated,owner,tag).run()
 }
 return result.meta.changes===1?reply({revision,updated}):reply({error:'记录已更新，请重新加载'},409)
}
