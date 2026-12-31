import {mergeProfile,sameProfile} from './reconcile.js'
let baseline=null,conflict=null
const copy=value=>JSON.parse(JSON.stringify(value))
export function subscribe(update){
 const listener=()=>update(account.data)
 window.addEventListener('soma-merged',listener)
 return ()=>window.removeEventListener('soma-merged',listener)
}
const GUEST='soma.local.1'
let account={state:'guest'},queue=null,sending=null,timer,status='',error=''
const event='soma-sync'
const emit=()=>window.dispatchEvent(new Event(event))
export const member=()=>account.state==='member'
export const read=(demo,key)=>!demo&&member()?account.data:JSON.parse(localStorage.getItem(key)||'null')
const rememberGuest=on=>{document.cookie='soma_guest=1; Path=/; SameSite=Lax; Secure; Max-Age='+(on?31536000:0)}
async function api(method='GET',data){
 const c=new AbortController(),timeout=setTimeout(()=>c.abort(),method==='GET'?6000:15000)
 try{
  const r=await fetch('/api/account',{method,cache:'no-store',credentials:'same-origin',signal:c.signal,
   ...(method==='GET'?{}:{headers:{'Content-Type':'application/json','X-Soma':'account'},body:JSON.stringify({revision:account.revision,data})})})
  if(!r.ok)throw Object.assign(new Error(({401:'登录已过期',409:'云端有新版本，正在核对记录',413:'记录过大，请先导出备份'})[r.status]||'同步失败，请重试'),{status:r.status})
  const result=await r.json()
  if(method!=='GET'&&!result.revision)throw Error('保存未确认')
  return result
 }finally{clearTimeout(timeout)}
}
async function postJson(path,data,kind='auth',method='POST'){
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000)
 try{
  const response=await fetch(path,{method,cache:'no-store',credentials:'same-origin',signal:controller.signal,
   headers:{'Content-Type':'application/json','X-Soma':kind},body:JSON.stringify(data)})
  const result=await response.json().catch(()=>({}))
  if(!response.ok)throw Error(result.error||'请求失败，请重试')
  return result
 }finally{clearTimeout(timeout)}
}
export async function boot(){
 if(navigator.onLine===false){status='离线 · 游客模式';return}
 const authError=new URL(location.href).searchParams.get('auth_error')
 const logoutWarning=sessionStorage.getItem('soma.logout-warning')
 sessionStorage.removeItem('soma.logout-warning')
 if(authError){
  error=({expired:'登录已过期，请重新登录。',oauth:'登录未完成，请重试。',callback:'登录链接无效，请重新开始。'})[authError]||'登录未完成，请重试。'
  history.replaceState(null,'',location.pathname+location.hash)
 }
 if(logoutWarning)error=logoutWarning
 try{
  account=await api()
  if(account.state==='guest'&&!authError)rememberGuest(true)
  if(member()){baseline=copy(account.data);status='已同步'}
 }catch{account={state:'guest'}}
}
export function write(demo,key,data){
 if(demo||!member()){localStorage.setItem(key,JSON.stringify(data));return}
 account.data=data
 queue=data
 status='同步中'
 emit()
 if(!timer&&!sending)timer=setTimeout(()=>{timer=null;flush()},180)
}
function adopt(remote,data){
 baseline=copy(remote.data)
 account={...remote,data}
 queue=data
 window.dispatchEvent(new Event('soma-merged'))
}
function resolveConflict(choice){
 if(!conflict)return
 const remote=conflict
 const merged=mergeProfile(baseline,copy(account.data),remote.data,choice)
 conflict=null;error=''
 adopt(remote,merged.data)
 flush()
}
async function flush(){
 if(conflict)return false
 clearTimeout(timer);timer=null
 if(sending)return sending
 if(!queue)return !error
 sending=(async()=>{
  let retries=0
  while(queue){
   const data=queue
   queue=null
   try{
    const saved=await api('PUT',data)
    baseline=copy(data);account.revision=saved.revision;account.updated=saved.updated
    error=''
   }catch(e){
    if(e.status===409&&retries++<4){
     try{
      const remote=await api()
      if(!sameProfile(account,remote))throw Error('账号已切换或档案已删除，已暂停保存。请返回原账号。')
      const merged=mergeProfile(baseline,copy(account.data),remote.data)
      if(merged.conflicts.length){
       conflict=remote
       throw Error(merged.conflicts.length+' 项内容在两端都有修改，请在账号中选择保留的版本。')
      }
      adopt(remote,merged.data)
      continue
     }catch(problem){e=problem}
    }
    queue=queue||data;error=e.status===409?'云端更新频繁，请重试同步。':e.message;return false
   }
  }
  status='已同步'
  return true
 })()
 try{return await sending}finally{sending=null;emit()}
}
window.addEventListener('beforeunload',e=>{if(queue||sending){e.preventDefault();e.returnValue=''}})
document.addEventListener('visibilitychange',()=>{if(document.hidden&&queue)flush()})
window.addEventListener('online',()=>{if(queue)flush()})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('soma-account'):null
if(channel)channel.onmessage=()=>{if(member()){if(queue||sending){error='登录状态已变化，当前记录尚未同步';emit()}else location.reload()}}
export async function erase(){
 if(!member()){if(confirm('清空此浏览器的游客记录和设置？无法撤销。')){localStorage.removeItem(GUEST);location.reload()}return}
 if(!confirm('永久删除 Soma 云端健康档案、全部健康记录和设置？本机游客数据和登录账号不受影响。'))return
 if(!await flush())return
 try{
  await api('DELETE')
  const result=await postJson('/api/auth/logout',{})
  if(!result.revocationConfirmed)sessionStorage.setItem('soma.logout-warning','已在此设备退出，但无法确认服务端会话已注销。')
  rememberGuest(true);channel?.postMessage('exit');location.reload()
 }catch(e){error=e.message;emit()}
}
function exportPending(){
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([JSON.stringify(account.data)],{type:'application/json'}))
 a.download='soma-unsynced.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
async function profileImageFromFile(file,width,height,maxLength,label){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024*1024)throw Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 图片')
 return new Promise((resolve,reject)=>{
  const url=URL.createObjectURL(file),image=new Image()
  image.onerror=()=>{URL.revokeObjectURL(url);reject(Error('无法读取这张照片'))}
  image.onload=()=>{
   try{
    const canvas=document.createElement('canvas')
    const scale=Math.max(width/image.naturalWidth,height/image.naturalHeight)
    const cropWidth=width/scale,cropHeight=height/scale
    canvas.width=width;canvas.height=height
    canvas.getContext('2d').drawImage(image,(image.naturalWidth-cropWidth)/2,(image.naturalHeight-cropHeight)/2,cropWidth,cropHeight,0,0,width,height)
    let data=canvas.toDataURL('image/jpeg',.82)
    if(data.length>maxLength)data=canvas.toDataURL('image/jpeg',.62)
    if(data.length>maxLength)throw Error(label+'无法压缩到合适大小，请换一张')
    resolve(data)
   }catch(e){reject(e)}finally{URL.revokeObjectURL(url)}
  }
  image.src=url
 })
}
const avatarFromFile=file=>profileImageFromFile(file,256,256,140000,'头像')
const wallpaperFromFile=file=>profileImageFromFile(file,1200,500,300000,'壁纸')
export function Account({react:R,blank,demo}){
 const h=R.createElement,[busy,setBusy]=R.useState(false),[,refresh]=R.useState(0),
  [showAuth,setShowAuth]=R.useState(false),[showEmail,setShowEmail]=R.useState(false),[authMode,setAuthMode]=R.useState('signin'),
  [email,setEmail]=R.useState(''),[password,setPassword]=R.useState(''),[notice,setNotice]=R.useState(''),
  [username,setUsername]=R.useState(account.profile?.username||''),[displayName,setDisplayName]=R.useState(account.profile?.display_name||''),
  [avatar,setAvatar]=R.useState(account.profile?.avatar||''),[bio,setBio]=R.useState(account.profile?.bio||''),
  [wallpaper,setWallpaper]=R.useState(account.profile?.wallpaper||''),[view,setView]=R.useState('home'),
  [settingsField,setSettingsField]=R.useState(''),[screenDirection,setScreenDirection]=R.useState('forward')
 const isMember=member(),signedIn=isMember||account.state==='new',needsProfile=signedIn&&account.needsProfile!==false&&!account.profile
 const openProfileSettings=()=>{setScreenDirection('forward');setSettingsField('');setView('profile-settings')}
 const openProfileField=field=>{setScreenDirection('forward');setSettingsField(field)}
 const backProfileSettings=()=>{
  setScreenDirection('back')
  if(settingsField)setSettingsField('')
  else setView('home')
 }
 const guest=localStorage.getItem(GUEST),authAvailable=account.authAvailable===true,authUnavailable=account.authAvailable===false
 R.useEffect(()=>{
  const sync=()=>refresh(n=>n+1)
  window.addEventListener(event,sync)
  return ()=>window.removeEventListener(event,sync)
 },[])
 R.useEffect(()=>{
  if(account.profile){
   setUsername(account.profile.username);setDisplayName(account.profile.display_name||'')
   setAvatar(account.profile.avatar);setBio(account.profile.bio||'');setWallpaper(account.profile.wallpaper||'')
  }
 },[account.profile?.username,account.profile?.display_name,account.profile?.avatar,account.profile?.bio,account.profile?.wallpaper])
 R.useEffect(()=>{
  if(!showAuth&&!needsProfile)return
  const modal=document.querySelector('.account-modal-backdrop .account-modal')
  if(!modal)return
  const previous=document.activeElement,overflow=document.body.style.overflow
  const focusTarget=modal.querySelector('.account-field input:not([readonly])')||modal.querySelector('button:not(:disabled)')
  document.body.style.overflow='hidden'
  focusTarget?.focus()
  const closeOnEscape=e=>{if(e.key==='Escape'&&showAuth){setShowAuth(false);setShowEmail(false)}}
  document.addEventListener('keydown',closeOnEscape)
  return()=>{
   document.body.style.overflow=overflow
   document.removeEventListener('keydown',closeOnEscape)
   previous?.focus?.()
  }
 },[showAuth,needsProfile])
 const btn=(label,click,primary=false)=>h('button',{type:'button',className:'account-action'+(primary?' primary':'') ,disabled:busy,onClick:click},label)
 async function emailAuth(e){
  e.preventDefault()
  if(busy)return
  setBusy(true);error='';setNotice('')
  try{
   const result=await postJson('/api/auth/email',{action:authMode,email,password})
   setPassword('')
   if(result.confirmationRequired){setNotice('验证邮件已发送，请打开邮件中的链接完成注册。');setBusy(false);return}
   rememberGuest(false);location.reload()
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function startOAuth(provider){
  if(busy||!authAvailable)return
  setBusy(true);error='';setNotice('')
  try{
   const result=await postJson('/api/auth/oauth',{provider})
   if(typeof result.url!=='string')throw Error('无法启动登录，请重试')
   rememberGuest(false);location.assign(result.url)
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function register(importLocal){
  if(busy)return
  if(importLocal&&!confirm('将此浏览器的游客记录、健康信息和设置复制到当前账号？原始记录仍会留在本机。'))return
  setBusy(true);error=''
  try{
   const data=importLocal?{...blank(),...JSON.parse(guest)}:blank()
   await api('POST',data)
   rememberGuest(false);location.reload()
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function saveProfile(importLocal){
  if(busy)return
  if(importLocal&&!confirm('将此浏览器的游客记录、健康信息和设置复制到当前账号？原始记录仍会留在本机。'))return
  setBusy(true);error=''
  try{
   const result=await postJson('/api/account/profile',{username,avatar},'account')
   account.profile=result.profile;account.needsProfile=false
   if(account.state==='new'){
    const data=importLocal?{...blank(),...JSON.parse(guest)}:blank()
    await api('POST',data)
   }
   rememberGuest(false);location.reload()
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function saveProfileField(field,value){
  if(busy)return
  setBusy(true);error=''
  try{
   const result=await postJson('/api/account/profile',{[field]:value},'account','PUT')
   account.profile=result.profile
   setUsername(result.profile.username);setDisplayName(result.profile.display_name)
   setAvatar(result.profile.avatar);setBio(result.profile.bio||'');setWallpaper(result.profile.wallpaper||'')
   setScreenDirection('back');setSettingsField('');setBusy(false);refresh(n=>n+1)
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function signout(){
  if(busy)return
  if((queue||sending)&&!await flush())return
  setBusy(true);error=''
  try{
   const result=await postJson('/api/auth/logout',{})
   if(!result.revocationConfirmed)sessionStorage.setItem('soma.logout-warning','已在此设备退出，但无法确认服务端会话已注销。')
   rememberGuest(true);channel?.postMessage('exit');location.reload()
  }catch(e){error=e.message;setBusy(false);emit()}
 }
 async function chooseAvatar(e){
  const input=e.currentTarget,file=input.files?.[0]
  if(!file)return
  try{setAvatar(await avatarFromFile(file));error=''}
  catch(problem){error=problem.message;emit()}
  input.value=''
 }
 async function chooseWallpaper(e){
  const input=e.currentTarget,file=input.files?.[0]
  if(!file)return
  try{setWallpaper(await wallpaperFromFile(file));error=''}
  catch(problem){error=problem.message;emit()}
  input.value=''
 }
 const avatarPicker=h('div',{className:'account-avatar-picker'},
  avatar?h('img',{src:avatar,alt:'头像预览',className:'account-avatar'}):h('div',{className:'account-avatar account-avatar-empty','aria-hidden':true},'S'),
  h('label',{className:'account-action account-photo-button'},avatar?'更换照片':'选择头像照片',
   h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',disabled:busy,onChange:chooseAvatar,'aria-label':'选择头像照片'})),
  h('p',null,'照片会裁切为正方形并压缩后保存。'))
 const wallpaperPicker=h('div',{className:'account-wallpaper-picker'},
  wallpaper?h('img',{src:wallpaper,alt:'主页壁纸预览',className:'account-wallpaper-preview'}):h('div',{className:'account-wallpaper-preview account-wallpaper-default','aria-hidden':true},'默认背景'),
  h('label',{className:'account-action account-photo-button'},wallpaper?'更换壁纸':'选择壁纸图片',
   h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',disabled:busy,onChange:chooseWallpaper,'aria-label':'选择主页壁纸'})),
  wallpaper&&h('button',{type:'button',className:'account-action',disabled:busy,onClick:()=>setWallpaper('')},'恢复默认壁纸'),
  h('p',null,'图片会裁切并压缩后保存到你的账号。'))
 const profileForm=h(R.Fragment,null,
  h('p',null,'选一张头像并设置用户名。Soma 会为你生成一个中文昵称，你之后可以在个人资料设置里修改。'),
  avatarPicker,
  h('label',{className:'account-field'},'用户名',h('input',{type:'text',autoComplete:'username',maxLength:24,value:username,required:true,autoFocus:true,onChange:e=>setUsername(e.currentTarget.value),placeholder:'2–24 个字符'})),
  btn(isMember?'保存资料':'保存资料并开始使用',()=>saveProfile(false),true),
  guest&&btn('导入游客记录并开始',()=>saveProfile(true)))
 const signoutButton=btn('退出登录',signout)
 const providerName=({google:'Google',apple:'Apple',email:'Soma 邮箱'})[account.provider]||'Soma 账号'
 const joined=account.createdAt?new Date(account.createdAt).toLocaleDateString('zh-CN',{year:'numeric',month:'long'}):'—'
 const lastSync=account.updated?new Date(account.updated).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'刚刚创建'
 const infoCard=(title,rows)=>h('section',{className:'account-info-card'},
  h('h2',null,title),
  h('dl',null,rows.map(([label,value])=>h('div',{className:'account-info-row',key:label},h('dt',null,label),h('dd',null,value)))))
 const profileHero=(name,handle,photo,editable=false,guestProfile=false,bioText='',wallpaperImage='')=>h('div',{className:'account-profile-shell'},
  h('div',{className:'account-cover'+(wallpaperImage?' account-cover-custom':''),'aria-hidden':true},
   wallpaperImage&&h('img',{src:wallpaperImage,alt:'',className:'account-cover-image'})),
  h('div',{className:'account-identity-card'},
   photo?h('img',{src:photo,alt:'个人头像',className:'account-avatar account-profile-avatar'}):h('div',{className:'account-avatar account-avatar-empty account-profile-avatar','aria-hidden':true},'S'),
   h('div',{className:'account-identity-copy'},
    h('div',{className:'account-name-row'},
     h('strong',null,name),
     guestProfile&&h('button',{type:'button',className:'account-signin-cta',onClick:()=>setShowAuth(true)},
      h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round','aria-hidden':true},
       h('circle',{cx:12,cy:8,r:4}),h('path',{d:'M4 21a8 7 0 0 1 16 0'})),
      '登录'),
     editable&&h('button',{type:'button',className:'account-signin-cta account-profile-cta',onClick:openProfileSettings},
      h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
       h('circle',{cx:12,cy:12,r:10}),h('circle',{cx:12,cy:9, r:3}),h('path',{d:'M6.5 18a5.5 5.5 0 0 1 11 0'})),
      '资料')),
    h('span',null,handle),
    editable&&h('p',{className:'account-profile-bio'},bioText||'添加一句简介'))))
 const memberInfo=infoCard('账号资料',[['邮箱',account.email||'未关联邮箱'],['登录方式',providerName],['加入时间',joined]])
 const settingRows=[
  ['avatar','头像',avatar?'已设置':'选择一张照片'],
  ['wallpaper','背景壁纸',wallpaper?'自定义壁纸':'默认背景'],
  ['displayName','显示名称',displayName||'设置显示名称'],
  ['username','用户名','@'+username],
  ['bio','简介',bio||'添加个人简介']
 ]
 const settingsList=h('div',{className:'account-profile-settings-list'},
  settingRows.map(([field,label,value])=>h('button',{type:'button',className:'account-setting-row',key:field,onClick:()=>openProfileField(field)},
   h('span',{className:'account-setting-copy'},h('strong',null,label),h('small',null,value)),
   h('span',{className:'account-setting-chevron','aria-hidden':true},'›'))))
 const editorTitles={avatar:'头像',wallpaper:'背景壁纸',displayName:'显示名称',username:'用户名',bio:'简介'}
 const editorDescriptions={
  avatar:'更新显示在个人资料中的头像。',
  wallpaper:'选择个人主页顶部显示的背景图片。',
  displayName:'此名称会显示在你的个人主页中。',
  username:'用户名用于识别你的资料，需为 2–24 个中英文字符、数字或空格。',
  bio:'用一句话介绍自己，最多 120 个字符。'
 }
 const editorControl=()=>{
  if(settingsField==='avatar')return avatarPicker
  if(settingsField==='wallpaper')return wallpaperPicker
  if(settingsField==='displayName')return h('label',{className:'account-field'},'显示名称',h('input',{type:'text',minLength:2,maxLength:24,value:displayName,required:true,onChange:e=>setDisplayName(e.currentTarget.value),placeholder:'输入显示名称'}))
  if(settingsField==='username')return h('label',{className:'account-field'},'用户名',h('input',{type:'text',autoComplete:'username',minLength:2,maxLength:24,value:username,required:true,onChange:e=>setUsername(e.currentTarget.value),placeholder:'2–24 个字符'}))
  if(settingsField==='bio')return h(R.Fragment,null,
   h('label',{className:'account-field'},'简介',h('textarea',{maxLength:120,value:bio,onChange:e=>setBio(e.currentTarget.value),placeholder:'写一句简短的自我介绍'})),
   h('small',{className:'account-bio-count'},Array.from(bio).length+' / 120'))
  return null
 }
 const editorValue=()=>({avatar,wallpaper,displayName,username,bio})[settingsField]
 const editorContent=settingsField?h('div',{className:'account-profile-editor'},
  h('p',null,editorDescriptions[settingsField]),
  editorControl(),
  h('div',{className:'account-profile-editor-actions'},
   h('button',{type:'button',className:'account-action primary',disabled:busy,onClick:()=>saveProfileField(settingsField,editorValue())},busy?'保存中…':'保存'),
   h('button',{type:'button',className:'account-action',disabled:busy,onClick:backProfileSettings},'取消'))):settingsList
 const profileSettingsPage=h('div',{className:'account-settings-screen account-settings-screen-'+screenDirection,key:'settings-'+(settingsField||'list')},
  h('header',{className:'account-page-header'},
   h('button',{type:'button',className:'account-back',onClick:backProfileSettings,'aria-label':settingsField?'返回资料设置':'返回我的主页'},'‹'),
   h('h1',null,settingsField?editorTitles[settingsField]:'个人资料')),
  error&&h('p',{role:'alert'},error),
  h('div',{className:'account-page-content'},settingsField?editorContent:settingsList))
 const syncCard=h('section',{className:'account-sync-card'},
  h('div',null,h('strong',null,demo?'演示档案':'云端健康档案'),h('span',null,demo?'演示数据仅保存在本机':'个人账号与健康记录分开管理')),
  h('span',{className:'account-sync-status'},demo?'演示模式':error?'同步受阻':status||'已同步'),
  h('small',null,demo?'不会修改云端档案':'最近更新 · '+lastSync))
 const authDialog=showAuth&&h('div',{className:'account-modal-backdrop',onClick:e=>{if(e.target===e.currentTarget){setShowAuth(false);setShowEmail(false)}}},
  h('section',{className:'account-modal',role:'dialog','aria-modal':true,'aria-labelledby':'account-auth-title'},
   h('button',{type:'button',className:'account-modal-close','aria-label':'关闭登录窗口',onClick:()=>{setShowAuth(false);setShowEmail(false)}},
    h('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round','aria-hidden':true},
     h('path',{d:'M6 6l12 12M18 6L6 18'}))),
   h('h2',{id:'account-auth-title'},'登录或创建账号'),
   h('p',null,'登录后可在其他设备同步你的 Soma 资料。'),
   h('div',{className:'account-auth-options'},
    h('button',{type:'button',className:'account-action account-provider',disabled:busy||!authAvailable,onClick:()=>startOAuth('google')},'使用 Google 继续'),
    h('button',{type:'button',className:'account-action account-provider',disabled:busy||!authAvailable,onClick:()=>startOAuth('apple')},'使用 Apple 继续'),
    h('button',{type:'button',className:'account-action account-provider account-soma',disabled:busy,onClick:()=>setShowEmail(!showEmail)},'使用 Soma 邮箱账号')),
   !authAvailable&&h('p',{className:'account-service-note'},authUnavailable?'登录服务尚未配置；游客记录仍可正常使用。':'登录服务暂不可用，请检查网络后重试。'),
   notice&&h('p',{role:'status'},notice),
   showEmail&&h(R.Fragment,null,
    h('div',{className:'account-auth-switch'},btn('登录',()=>{setAuthMode('signin');setNotice('')},authMode==='signin'),btn('创建 Soma 账号',()=>{setAuthMode('signup');setNotice('')},authMode==='signup')),
    h('form',{className:'account-form',onSubmit:emailAuth},
     h('label',{className:'account-field'},'邮箱',h('input',{type:'email',autoComplete:'email',required:true,value:email,onChange:e=>setEmail(e.currentTarget.value),placeholder:'name@example.com'})),
     h('label',{className:'account-field'},'密码',h('input',{type:'password',autoComplete:authMode==='signup'?'new-password':'current-password',minLength:8,required:true,value:password,onChange:e=>setPassword(e.currentTarget.value),placeholder:'至少 8 位'})),
     h('button',{type:'submit',className:'account-action primary',disabled:busy||!authAvailable},busy?'请稍候…':authMode==='signup'?'创建 Soma 账号':'登录'))),
   error&&h('p',{role:'alert'},error)))
 return h('section',{className:'account-page'+(view==='profile-settings'?' account-page-settings':' account-page-home'),'aria-label':view==='profile-settings'?'个人资料设置':'我的主页'},
  view==='profile-settings'&&signedIn&&account.profile?profileSettingsPage:
  h('div',{className:'account-page-content'},
   error&&h('p',{role:'alert'},error),
   !signedIn?h(R.Fragment,null,
    profileHero('本机游客','@local','',false,true),
    h('p',{className:'account-guest-note'},'健康记录和设置保存在此浏览器。创建账号后可开启跨设备同步。'),
    error&&btn('重试连接',()=>location.reload())):
   needsProfile?h(R.Fragment,null,
    profileHero('欢迎加入 Soma',account.email||'个人资料待完善',''),
    infoCard('账号已连接',[['登录方式',providerName],['下一步','完善个人资料']]),
    h('div',{className:'account-modal-backdrop account-onboarding-backdrop'},
     h('section',{className:'account-modal account-onboarding-modal',role:'dialog','aria-modal':true,'aria-labelledby':'profile-setup-title'},
      h('h2',{id:'profile-setup-title'},'完善你的个人资料'),
      account.email&&h('p',{className:'account-email'},account.email),
      profileForm))):
   account.state==='new'?h(R.Fragment,null,
    h('h2',null,'准备好开始使用'),
    profileHero(account.profile?.display_name||'新朋友','@'+account.profile?.username,account.profile?.avatar,true,false,account.profile?.bio||'',account.profile?.wallpaper||''),
    memberInfo,
    h('p',null,'健康记录、收藏与设置将同步到此账号。'),
    guest&&btn('导入游客记录并开始',()=>register(true),true),
    btn('创建空白档案',()=>register(false),!guest),
    signoutButton):
   h(R.Fragment,null,
    profileHero(account.profile?.display_name||'Soma 朋友','@'+account.profile?.username,account.profile?.avatar,true,false,account.profile?.bio||'',account.profile?.wallpaper||''),
    h('div',{className:'account-personal-grid'},memberInfo,syncCard),
    conflict&&h('p',null,'只处理冲突项，其他记录自动合并。选择后会同步至当前账号。'),
    conflict&&btn('冲突项保留本页版本',()=>resolveConflict('local'),true),
    conflict&&btn('冲突项保留云端版本',()=>resolveConflict('remote')),
    error&&!conflict&&btn('重试同步',()=>flush(),true),
    error&&btn('导出本页记录',exportPending),
    h('div',{className:'account-utility-actions'},
     btn('重新加载云端记录',()=>location.reload()),
     btn('导出本页记录',exportPending),
     signoutButton,
      btn('删除云端档案',erase))))
  ,authDialog)
}
