/* supabase-shim.js
   Keeps the app's Firebase-style XMLHttpRequest calls while using both
   Supabase and the original Firebase Realtime Database. Reads are merged;
   writes are mirrored. ES5-compatible for old Kobo browsers. */
(function () {
  var cfg = window.LEAFSONG_SUPABASE || {};
  var SB_URL = String(cfg.url || "").replace(/\/$/, "");
  var SB_KEY = String(cfg.anonKey || "");
  var FB_URL = String(cfg.firebaseUrl || "").replace(/\/$/, "");
  var NativeXHR = window.XMLHttpRequest;
  var SV = "__SV_TS__";
  var PUSH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function join(a, b) { return a ? a + "/" + b : b; }
  function isSv(v) { return v && typeof v === "object" && !(v instanceof Array) && v[".sv"] === "timestamp"; }
  function flatten(path, v, out) {
    var k;
    if (v === null || v === undefined) return;
    if (typeof v === "object") {
      if (isSv(v)) { out.push({path:path, value:SV}); return; }
      for (k in v) if (hasOwn(v, k)) flatten(join(path, k), v[k], out);
      return;
    }
    out.push({path:path, value:v});
  }
  function arrayify(node) {
    var keys=[],k,i,n,max=-1,numeric=true,arr;
    if (node === null || typeof node !== "object") return node;
    for (k in node) if (hasOwn(node,k)) { keys.push(k); node[k]=arrayify(node[k]); }
    if (!keys.length) return node;
    for (i=0;i<keys.length;i++) { n=parseInt(keys[i],10); if (isNaN(n)||String(n)!==keys[i]||n<0) {numeric=false;break;} if(n>max)max=n; }
    if (numeric && keys.length*2 >= max+1) { arr=[]; for(i=0;i<=max;i++) arr.push(hasOwn(node,String(i))?node[String(i)]:null); return arr; }
    return node;
  }
  function build(rows, prefix) {
    var root={},found=false,i,j,r,rel,parts,node,p;
    prefix=prefix||"";
    for(i=0;i<rows.length;i++) {
      r=rows[i]; rel=prefix?r.path.substring(prefix.length):r.path;
      if(prefix && rel === "") return r.value;
      if(prefix) rel=rel.substring(1);
      parts=rel.split("/"); node=root;
      for(j=0;j<parts.length-1;j++) { p=parts[j]; if(!hasOwn(node,p)||node[p]===null||typeof node[p]!=="object") node[p]={}; node=node[p]; }
      node[parts[parts.length-1]]=r.value; found=true;
    }
    return found?arrayify(root):null;
  }
  function merge(a,b) {
    var out,k,i;
    if (a === null || a === undefined) return b;
    if (b === null || b === undefined) return a;
    if (a instanceof Array && b instanceof Array) {
      out=[];
      for(i=0;i<a.length;i++) if(a[i]!==null && a[i]!==undefined) out.push(a[i]);
      for(i=0;i<b.length;i++) if(b[i]!==null && b[i]!==undefined) {
        var duplicate=false;
        for(k=0;k<out.length;k++) if(JSON.stringify(out[k])===JSON.stringify(b[i])) { duplicate=true; break; }
        if(!duplicate) out.push(b[i]);
      }
      return out;
    }
    /* Firebase is the legacy/source-of-truth side for existing accounts.
       If a scalar differs, prefer its value so an older Supabase username
       cannot hide a newer Firebase username change. */
    if (typeof a !== "object" || typeof b !== "object" || a instanceof Array || b instanceof Array) return b;
    out={}; for(k in b) if(hasOwn(b,k)) out[k]=b[k];
    for(k in a) if(hasOwn(a,k)) out[k]=hasOwn(out,k)?merge(a[k],out[k]):a[k];
    return out;
  }
  var lastT=0,lastRand=[];
  function pushId() {
    var t=new Date().getTime(),dup=t===lastT,ts=[],i,id; lastT=t;
    for(i=7;i>=0;i--){ts[i]=PUSH.charAt(t%64);t=Math.floor(t/64);}
    id=ts.join("");
    if(!dup) for(i=0;i<12;i++) lastRand[i]=Math.floor(Math.random()*64);
    else { for(i=11;i>=0&&lastRand[i]===63;i--) lastRand[i]=0; if(i>=0) lastRand[i]++; }
    for(i=0;i<12;i++) id+=PUSH.charAt(lastRand[i]);
    return id;
  }
  function rpc(name,args,timeout,cb) {
    var x=new NativeXHR(),done=false;
    function fin(s,t,k){if(done)return;done=true;cb(s,t,k);}
    x.open("POST",SB_URL+"/rest/v1/rpc/"+name,true);
    x.setRequestHeader("Content-Type","application/json"); x.setRequestHeader("apikey",SB_KEY);
    if(/^eyJ/.test(SB_KEY)) x.setRequestHeader("Authorization","Bearer "+SB_KEY);
    try{x.timeout=timeout||15000;}catch(e){}
    x.ontimeout=function(){fin(0,"","timeout")}; x.onerror=function(){fin(0,"","error")};
    x.onreadystatechange=function(){if(x.readyState===4) fin(x.status,x.responseText,"");};
    x.send(JSON.stringify(args));
  }
  function parseQuery(qs) {
    var q={},parts=qs?qs.split("&"):[],i,kv;
    for(i=0;i<parts.length;i++){kv=parts[i].split("=");try{q[decodeURIComponent(kv[0])]=decodeURIComponent(kv.slice(1).join("="));}catch(e){q[kv[0]]=kv.slice(1).join("=");}}
    return q;
  }
  function firebasePath(p) {
    var a=p?p.split("/"):[],i; for(i=0;i<a.length;i++) a[i]=encodeURIComponent(a[i]); return a.join("/");
  }
  function fbRequest(method,p,qs,obj,timeout,cb) {
    var x=new NativeXHR(),url=FB_URL+"/"+firebasePath(p)+".json"+(qs?"?"+qs:"");
    var done=false; function fin(s,t){if(done)return;done=true;cb(s,t);}
    x.open(method,url,true); x.setRequestHeader("Content-Type","application/json");
    try{x.timeout=timeout||15000;}catch(e){}
    x.ontimeout=function(){fin(0,"")}; x.onerror=function(){fin(0,"")};
    x.onreadystatechange=function(){if(x.readyState===4)fin(x.status,x.responseText||"");};
    x.send(method==="DELETE"?null:JSON.stringify(obj));
  }
  function dbRequest(method,url,bodyStr,timeout,cb) {
    var base=url.indexOf(SB_URL+"/")===0?SB_URL:FB_URL;
    var rest=url.substring(base.length+1),qi=rest.indexOf("?"),p=qi<0?rest:rest.substring(0,qi),qs=qi<0?"":rest.substring(qi+1);
    var q=parseQuery(qs),obj=null,rows=[],dels=[],k,c,id,i,done=0,good=0,need=FB_URL?2:1,sbDone=false,fbDone=false,sbText="",fbText="";
    try{p=decodeURIComponent(p);}catch(e0){} p=p.replace(/\.json$/," ").replace(/^\/+|\/+$/g,"").replace(/\s+$/,"");
    if(method==="GET") {
      var sbGet=function(){rpc(q.limitToLast&&q.orderBy==='"$key"'?"rtdb_query":"rtdb_get",q.limitToLast&&q.orderBy==='"$key"'?{p_path:p,p_limit:parseInt(q.limitToLast,10)||30,p_end:q.endAt?q.endAt.replace(/^"|"$/g,""):null}:{p_path:p},timeout,function(s,t){if(s>=200&&s<300){var r=[];try{r=JSON.parse(t)||[]}catch(e){cb(500,'{"error":"bad response"}',"");return} sbText=JSON.stringify(build(r,p));good++;} finishGet();});};
      var fbGet=function(){fbRequest("GET",p,qs,null,timeout,function(s,t){if(s>=200&&s<300){var v=null;try{v=JSON.parse(t);}catch(e){} fbText=JSON.stringify(v);good++;} finishGet();});};
      function finishGet(){done++;if(done<need)return;if(good){var a=sbText?JSON.parse(sbText):null,b=fbText?JSON.parse(fbText):null,tree=merge(a,b);if(q.shallow==="true"&&tree&&typeof tree==="object"){var sh={},key;for(key in tree)if(hasOwn(tree,key))sh[key]=true;tree=sh;}cb(200,JSON.stringify(tree),"");}else cb(502,"","");}
      if(SB_URL)sbGet();
      if(FB_URL)fbGet();
      if(!SB_URL&&!FB_URL)cb(503,"","");
      return;
    }
    if(!p){cb(400,'{"error":"refusing to write at database root"}',"");return;}
    if(method!=="DELETE"&&bodyStr!==null&&bodyStr!==undefined&&bodyStr!==""){try{obj=JSON.parse(bodyStr);}catch(e3){cb(400,'{"error":"bad json"}',"");return;}}
    if(method==="PUT"){dels.push(p);flatten(p,obj,rows);}
    else if(method==="PATCH"){if(obj&&typeof obj==="object")for(k in obj)if(hasOwn(obj,k)){c=join(p,k);dels.push(c);flatten(c,obj[k],rows);}}
    else if(method==="POST"){id=pushId();flatten(join(p,id),obj,rows);}
    else if(method==="DELETE")dels.push(p);
    function finishWrite(){done++;if(done<need)return;cb(good===need?200:(good?207:502),method==="POST"?'{"name":"'+id+'"}':(bodyStr||"null"),"");}
    if(SB_URL)rpc("rtdb_write",{p_deletes:dels,p_rows:rows},timeout,function(s,t){if(s>=200&&s<300)good++;finishWrite();});
    if(FB_URL){var fp=method==="POST"?join(p,id):p;fbRequest(method==="POST"?"PUT":method,fp,qs,obj,timeout,function(s,t){if(s>=200&&s<300)good++;finishWrite();});}
  }
  function isDbUrl(u){u=String(u||"");return (SB_URL&&u.indexOf(SB_URL+"/")===0)||(FB_URL&&u.indexOf(FB_URL+"/")===0);}
  function FakeXHR(){this.readyState=0;this.status=0;this.statusText="";this.responseText="";this.response="";this.timeout=0;this.responseType="";this.withCredentials=false;this.onreadystatechange=null;this.onload=null;this.onerror=null;this.ontimeout=null;this.onabort=null;this._l={};this._n=null;this._db=false;this._method="GET";this._url="";this._aborted=false;}
  FakeXHR.UNSENT=0;FakeXHR.OPENED=1;FakeXHR.HEADERS_RECEIVED=2;FakeXHR.LOADING=3;FakeXHR.DONE=4;
  FakeXHR.prototype._fire=function(type){var self=this,h=this["on"+type],ls=this._l[type],i,ev={type:type,target:this,currentTarget:this};function run(fn){try{fn.call(self,ev);}catch(err){setTimeout(function(){throw err;},0);}}if(typeof h==="function")run(h);if(ls)for(i=0;i<ls.length;i++)run(ls[i]);};
  FakeXHR.prototype.addEventListener=function(t,f){(this._l[t]=this._l[t]||[]).push(f);};
  FakeXHR.prototype.removeEventListener=function(t,f){var a=this._l[t],i;if(!a)return;for(i=0;i<a.length;i++)if(a[i]===f){a.splice(i,1);break;}};
  FakeXHR.prototype.open=function(method,url,async,user,pass){var self=this,n;this._method=String(method||"GET").toUpperCase();this._url=String(url||"");this._db=isDbUrl(this._url);if(this._db){this.readyState=1;return;}n=this._n=new NativeXHR();n.onreadystatechange=function(){self.readyState=n.readyState;try{self.status=n.status;self.statusText=n.statusText;}catch(e){}if(n.readyState===4){try{self.responseText=n.responseText;self.response=n.response;}catch(e2){}}self._fire("readystatechange");};n.onload=function(){self._fire("load")};n.onerror=function(){self._fire("error")};n.ontimeout=function(){self._fire("timeout")};n.onabort=function(){self._fire("abort")};if(arguments.length>=5)n.open(method,url,async!==false,user,pass);else n.open(method,url,async!==false);this.readyState=n.readyState;};
  FakeXHR.prototype.setRequestHeader=function(k,v){if(this._n)this._n.setRequestHeader(k,v);};FakeXHR.prototype.getResponseHeader=function(k){return this._n?this._n.getResponseHeader(k):null;};FakeXHR.prototype.getAllResponseHeaders=function(){return this._n?this._n.getAllResponseHeaders():"";};FakeXHR.prototype.overrideMimeType=function(m){if(this._n&&this._n.overrideMimeType)this._n.overrideMimeType(m);};FakeXHR.prototype.abort=function(){this._aborted=true;if(this._n)this._n.abort();};
  FakeXHR.prototype.send=function(body){var self=this;if(!this._db){try{if(this.timeout)this._n.timeout=this.timeout;if(this.responseType)this._n.responseType=this.responseType;this._n.withCredentials=this.withCredentials;}catch(e){}this._n.send(body===undefined?null:body);return;}dbRequest(this._method,this._url,body,this.timeout,function(status,text,kind){if(self._aborted)return;self.status=status;self.statusText=status===200?"OK":"";self.responseText=text||"";self.response=self.responseText;self.readyState=4;self._fire("readystatechange");if(status===0||status>=500)self._fire(kind==="timeout"?"timeout":"error");else self._fire("load");});};
  window.XMLHttpRequest=FakeXHR;
  window.__sbShim={flatten:flatten,build:build,pushId:pushId};
})();
