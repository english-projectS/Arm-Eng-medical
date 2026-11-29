/* Offline cache for the English–Armenian medical dictionary.
   Pages: network first (4 s timeout), cached copy when offline. Bump VERSION when the file list changes. */
const VERSION="med-dict-v2";
const CORE=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png"];

self.addEventListener("install",e=>{
  e.waitUntil(caches.open(VERSION).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()));
});
self.addEventListener("activate",e=>{
  e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==VERSION).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener("fetch",e=>{
  const req=e.request;
  if(req.method!=="GET")return;
  const url=new URL(req.url);
  if(req.mode==="navigate"){
    e.respondWith(
      new Promise((res,rej)=>{const t=setTimeout(rej,4000);fetch(req).then(r=>{clearTimeout(t);res(r)},err=>{clearTimeout(t);rej(err)})})
        .then(r=>{if(r.ok&&!r.redirected){const copy=r.clone();caches.open(VERSION).then(c=>c.put("index.html",copy))}return r})
        .catch(()=>caches.match("index.html").then(r=>r||caches.match("./")).then(r=>r||Response.error()))
    );
    return;
  }
  if(url.origin===location.origin||/(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)){
    e.respondWith(caches.match(req).then(hit=>{
      const net=fetch(req).then(r=>{if(r&&(r.ok||r.type==="opaque")){const copy=r.clone();caches.open(VERSION).then(c=>c.put(req,copy))}return r}).catch(()=>hit||Response.error());
      return hit||net;
    }));
  }
});
