const origin = "https://soma-daily-move.futurebush256.chatgpt.site";
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const encoder = new TextEncoder();
const valid = (id) => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);
async function vault(env, id, input, blob) {
  const key = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode("Soma ephemeral storage " + env.SOMA_RELAY_TOKEN),
    ),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  if (input !== undefined) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
      key,
      encoder.encode(JSON.stringify(input)),
    );
    return new Blob([iv, body]).arrayBuffer();
  }
  const obj = blob ? null : await env.BUCKET.get(id);
  if (!blob && !obj) return null;
  const bytes = new Uint8Array(blob || await obj.arrayBuffer());
  const raw = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12),
      additionalData: encoder.encode(id),
    },
    key,
    bytes.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(raw));
}
async function api(req, env, path, owner = "") {
  const b = env.BUCKET;
  if (!env.SOMA_RELAY_TOKEN) return json({ ready: false }, 503);
  if (path === "/api/relay") {
    if (
      req.method !== "POST" ||
      req.headers.get("authorization") !== "Bearer " + env.SOMA_RELAY_TOKEN
    )
      return json({}, 403);
    const { action, id, result } = await req.json();
    if (action === "ping") {
      if (result?.available) await b.put("heartbeat", "online");
      else await b.delete("heartbeat");
      const items = (
        await b.list({ prefix: "answer/", limit: 500 })
      ).objects.filter((x) => Date.now() - x.uploaded.getTime() > 900000);
      if (items.length) await b.delete(items.map((x) => x.key));
      await env.DB.prepare("DELETE FROM soma_jobs WHERE expires<=?").bind(Date.now()).run()
      const old=await b.head("pending")
      if(old && Date.now()-old.uploaded.getTime()>120000)await b.delete("pending")
      await b.delete("connector.json");
      return json({ ok: true });
    }
    if (action === "take") {
      // A single atomic statement claims a unique job even for simultaneous consumers.
      for(let tries=0;tries<4;tries++){
        const row=await env.DB.prepare("DELETE FROM soma_jobs WHERE seq=(SELECT seq FROM soma_jobs WHERE expires>? ORDER BY seq LIMIT 1) RETURNING ticket,payload").bind(Date.now()).first()
        if(!row)return json({})
        if(!await b.head("answer/"+row.ticket))continue
        const job=await vault(env,"queue/"+row.ticket,undefined,row.payload)
        if(job?.id===row.ticket)return json(job)
      }
      return json({})
    }
    if (!valid(id)) return json({}, 400);
    const name = "answer/" + id;
    if (action === "update") {
      const previous=await vault(env,name)
      if(!previous)return json({stop:true})
      const next=previous.bound?{bound:true,owner:previous.owner,result}:result
      await b.put(name, await vault(env, name, next));
      return json({ ok: true });
    }
    return json({}, 400);
  }
  if (path !== "/api/soma") return json({}, 404);
  const host = "Soma AI";
  if (req.method === "GET") {
    const beat = await b.head("heartbeat");
    return json({
      ready: !!beat && Date.now() - beat.uploaded.getTime() < 150000,
      host,
    });
  }
  if (
    req.method !== "POST" ||
    req.headers.get("origin") !== origin ||
    !req.headers.get("content-type")?.startsWith("application/json")
  )
    return json({}, 403);
  if (+req.headers.get("content-length") > 350000)
    return json({ error: "分享内容过多" }, 413);
  const raw = await req.text();
  if (raw.length > 350000) return json({ error: "分享内容过多" }, 413);
  const data = JSON.parse(raw);
  if (valid(data.ticket)) {
    const name = "answer/" + data.ticket;
    const current=await vault(env,name)
    if(current?.bound&&current.owner!==owner)return json({error:'请使用原账号继续'},403)
    if (data.cancel) {
      await env.DB.prepare("DELETE FROM soma_jobs WHERE ticket=?").bind(data.ticket).run();
      await b.delete(name);
      return json({ ok: true });
    }
    const result=current?.bound?current.result:current;
    if (!result) return json({ error: "会话已过期" }, 410);
    if (result.done) await b.delete(name);
    return json(result);
  }
  const live = await b.head("heartbeat");
  if (!live || Date.now() - live.uploaded.getTime() > 150000)
    return json({ error: "Mina 暂时离线，请稍后重试。" }, 503);
  const { messages, context } = data;
  if (
    data.host !== host ||
    !Array.isArray(messages) ||
    messages.length < 1 ||
    messages.length > 16 ||
    messages.at(-1).role !== "user" ||
    messages.some(
      (m) =>
        !["assistant", "user"].includes(m?.role) ||
        typeof m.content !== "string" ||
        m.content.length > 20000,
    )
  )
    return json({ error: "消息无效或过长" }, 400);
  const id =
    crypto.randomUUID().replaceAll("-", "") +
    crypto.randomUUID().replaceAll("-", "");
  const name = "answer/" + id;
  const job = {
    id,
    messages,
    context,
    stream: data.stream === true,
    time: Date.now(),
    client: req.headers.get("cf-connecting-ip") || "guest",
  };
  await b.put(name, await vault(env, name, {bound:true,owner,result:{}}));
  try {
    const encrypted=await vault(env,"queue/"+id,job)
    const inserted=await env.DB.prepare("INSERT INTO soma_jobs(ticket,expires,payload) SELECT ?,?,? WHERE (SELECT count(*) FROM soma_jobs WHERE expires>?)<100").bind(id,job.time+540000,encrypted,job.time).run()
    if(inserted.meta.changes!==1){
      await b.delete(name)
      return json({error:"等候人数较多，请稍后重试。"},429)
    }
  }catch(err){await b.delete(name);throw err}
  return json({ ticket: id }, 202);
}
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/api/")) {
      try {
        if (path === "/api/account") return await accountApi(req, env);
        if (path === "/api/account/profile") return await accountProfileApi(req, env);
        if (path.startsWith("/api/auth/")) return await accountAuthApi(req, env, path);
        if (path === "/api/foods") return await foodSearch(req);
        if(path==="/api/soma"){
          const cookies=[]
          const session=await somaSession(req,env,cookies)
          const response=await api(req,env,path,session?.user?.id||"")
          if(!cookies.length)return response
          const headers=new Headers(response.headers)
          for(const cookie of cookies)headers.append("Set-Cookie",cookie)
          return new Response(response.body,{status:response.status,statusText:response.statusText,headers})
        }
        return await api(req, env, path);
      } catch {
        return json({ error: "连接中断，请稍后重试。" }, 502);
      }
    }
    const url = path === "/" ? "/index.html" : path.startsWith(prefix+"/") ? path.slice(prefix.length) : path;
    if (!Object.hasOwn(assets, url))
      return new Response("Not found", { status: 404 });
    const [type, bytes] = assets[url];
    return new Response(
      req.method === "HEAD"
        ? null
        : Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)),
      {
        headers: {
          "Content-Type": type,
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "Cache-Control": url==="/sw.js" || type.startsWith("text/html")
            ? "no-cache"
            : "public,max-age=3600",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  },
};
