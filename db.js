// Cloudflare Pages Function: /api/kc/db
// Server-side Supabase RPC bridge. Requires SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY and the same KC_SESSION_SECRET as auth.js.
// Deliberately narrow: reads only the signed-in user's own account/status,
// and group/private chat data after membership verification. Only new chat
// message POSTs are writable; arbitrary account/admin writes are rejected.
const H = {"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"};
function reply(status,data){return new Response(JSON.stringify(data),{status,headers:H});}
function b64decode(s){s=s.replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
async function verifyToken(env,token){
  const secret=String(env.KC_SESSION_SECRET||""); if(secret.length<32) return null;
  const p=String(token||"").split("."); if(p.length!==2)return null;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  let ok=false; try{ok=await crypto.subtle.verify("HMAC",key,b64decode(p[1]),new TextEncoder().encode(p[0]));}catch(e){return null;}
  if(!ok)return null;
  let data;try{data=JSON.parse(new TextDecoder().decode(b64decode(p[0])));}catch(e){return null;}
  if(!data.sub||!data.exp||data.exp<Math.floor(Date.now()/1000)||!/^[^@\s]+@chat\.com$/i.test(data.sub))return null;
  return {email:String(data.sub).toLowerCase(),username:String(data.username||"")};
}
async function rpc(env,name,args){
  const base=String(env.SUPABASE_URL||"").replace(/\/+$/,""),key=env.SUPABASE_SERVICE_ROLE_KEY;
  if(!base||!key)throw new Error("Missing server database configuration");
  const r=await fetch(base+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:key,authorization:"Bearer "+key,"content-type":"application/json",accept:"application/json"},body:JSON.stringify(args)});
  const t=await r.text(); if(!r.ok)throw new Error("Database RPC failed: "+r.status+" "+t.slice(0,200));
  try{return JSON.parse(t);}catch(e){return t;}
}
function cleanEmail(e){return String(e||"").replace(/[.#$\[\]]/g,"_");}
function validPath(p){return typeof p==="string"&&p.length>0&&p.length<1000&&!p.split("/").some(x=>!x||x==="."||x===".."||/[.#$\[\]]/.test(x));}
function getLeaf(rows,path){if(!Array.isArray(rows))return null;for(const r of rows){if(r&&r.path===path)return r.value;}return null;}
async function chatMember(env,chatId,email){
  if(chatId==="group")return true;
  if(!/^[A-Za-z0-9_-]{1,160}$/.test(chatId))return false;
  const rows=await rpc(env,"rtdb_get",{p_path:"chatinfo/"+chatId});
  const users=getLeaf(rows,"chatinfo/"+chatId+"/users");
  if(Array.isArray(users))return users.some(x=>String(x).toLowerCase()===email);
  if(users&&typeof users==="object")return Object.keys(users).some(k=>String(k).toLowerCase()===email&&!!users[k]);
  return false;
}
async function allowedRead(env,user,path){
  if(path==="users/"+cleanEmail(user.email)||path.startsWith("users/"+cleanEmail(user.email)+"/"))return true;
  if(path==="upgrades/me/"+cleanEmail(user.email)||path.startsWith("upgrades/me/"+cleanEmail(user.email)+"/"))return true;
  let m=path.match(/^(messages|chatinfo)\/([^/]+)(?:\/.*)?$/);
  if(m)return await chatMember(env,m[2],user.email);
  return false;
}
function allowedMessageWrite(user,args){
  if(!args||!Array.isArray(args.p_deletes)||!Array.isArray(args.p_rows)||args.p_deletes.length!==0||!args.p_rows.length)return false;
  const paths=args.p_rows.map(r=>String(r&&r.path||""));
  const m=paths[0].match(/^messages\/([^/]+)\/([A-Za-z0-9_-]{8,40})\/(.+)$/);
  if(!m)return false;
  const chatId=m[1],messageId=m[2];
  if(!paths.every(p=>p.startsWith("messages/"+chatId+"/"+messageId+"/")))return false;
  const fields={};for(const r of args.p_rows){const f=String(r.path).slice(("messages/"+chatId+"/"+messageId+"/").length);if(f.includes("/"))return false;fields[f]=r.value;}
  return !!fields.text && String(fields.email||"").toLowerCase()===user.email && String(fields.name||"")===user.username && !!fields.time;
}
export async function onRequestGet(){return reply(405,{ok:false,error:"POST required"});}
export async function onRequestPost({request,env}){
  if(request.headers.get("Origin")){try{const o=new URL(request.headers.get("Origin"));if(o.hostname!=="leafcities.pages.dev"&&!o.hostname.endsWith(".leafcities.pages.dev"))return reply(403,{error:"Forbidden origin"});}catch(e){return reply(403,{error:"Forbidden origin"});}}
  const auth=String(request.headers.get("Authorization")||"");const user=await verifyToken(env,auth.replace(/^Bearer\s+/i,""));if(!user)return reply(401,{error:"Session expired"});
  let body;try{body=await request.json();}catch(e){return reply(400,{error:"Invalid JSON"});}
  const name=String(body.rpc||""),args=body.args||{};
  try{
    if(name==="rtdb_get"||name==="rtdb_query"){
      const path=String(args.p_path||"");if(!validPath(path)||!(await allowedRead(env,user,path)))return reply(403,{error:"Read not permitted"});
      if(name==="rtdb_get")return reply(200,await rpc(env,name,{p_path:path}));
      const limit=Math.max(1,Math.min(300,parseInt(args.p_limit,10)||30));const end=args.p_end==null?null:String(args.p_end);
      return reply(200,await rpc(env,name,{p_path:path,p_limit:limit,p_end:end}));
    }
    if(name==="rtdb_write"){
      if(!allowedMessageWrite(user,args))return reply(403,{error:"Write not permitted"});
      const match=String(args.p_rows[0].path).match(/^messages\/([^/]+)\//);
      if(!(await chatMember(env,match[1],user.email)))return reply(403,{error:"Not a member of this chat"});
      return reply(200,await rpc(env,"rtdb_write",{p_deletes:[],p_rows:args.p_rows}));
    }
    return reply(400,{error:"Unsupported database operation"});
  }catch(error){console.error("KC DB bridge:",error);return reply(502,{error:"Database service unavailable"});}
}
