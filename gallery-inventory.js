/* The deployed image inventory is a single validated config/files snapshot,
   fresh for 120 seconds per gallery path and origin. No expired fallback. */
(function (global) {
  'use strict';
  if (global.GalleryInventory) return;
  const root = new URL('./', document.currentScript.src);
  const owner = root.hostname.split('.')[0];
  const repo = root.pathname.split('/').filter(Boolean).at(-1);
  const KEY = 'gallery:inventory:v1:' + root.pathname;
  const TTL = 120000;
  let memory, pending;

  function valid(cfg, files) {
    if (!cfg?.repositories || typeof cfg.repositories !== 'object'
        || !Array.isArray(files) || !files.length || new Set(files).size !== files.length) return false;
    const repos = cfg.repositories, counts = Object.create(null);
    for (const p of files) {
      if (typeof p !== 'string') return false;
      if (p === '.gitkeep' || p.endsWith('/.gitkeep')) continue;
      if (!/^stash(?:[0-9]+)?\/[^/]+\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(p)) return false;
      const name = p.split('/')[0];
      if (!Object.hasOwn(repos, name)) return false;
      counts[name] = (counts[name] || 0) + 1;
    }
    return Object.keys(counts).length > 0 && Object.entries(repos).every(([name, r]) =>
      r && r.username === owner && r.images === true
      && Number.isSafeInteger(Number(r.issueStartNumber)) && Number(r.issueStartNumber) >= 1
      && Number.isSafeInteger(Number(r.issueEndNumber))
      && (Number(r.issueEndNumber) === 0 && Number(r.issueStartNumber) === 1 && !counts[name]
          || Number(r.issueEndNumber) >= Number(r.issueStartNumber)
             && Number(r.issueEndNumber) <= (counts[name] || 0)));
  }
  function parse(record) {
    if (!record || record.identity !== root.href || typeof record.revision !== 'string'
      || !Number.isFinite(record.checkedAt) || Date.now() < record.checkedAt
      || Date.now() - record.checkedAt >= TTL) return null;
    try {
      const cfg = JSON.parse(record.configText), files = JSON.parse(record.filesText);
      return valid(cfg, files) ? {...record, cfg, files} : null;
    } catch {return null;}
  }
  function warm() {
    let stored;
    try { stored = parse(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch {}
    const mem = parse(memory);
    return stored && (!mem || stored.checkedAt >= mem.checkedAt) ? stored : mem;
  }
  async function refresh() {
    const cached = warm(); if (cached) return cached;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
    const stamp = String(Date.now());
    const url = name => { const u=new URL(name,root); u.searchParams.set('_inventory_check',stamp); return u.href; };
    try {
      const [a,b] = await Promise.all([fetch(url('all.json'),{cache:'no-store',signal:controller.signal}),fetch(url('files.json'),{cache:'no-store',signal:controller.signal})]);
      if(!a.ok || !b.ok) throw Error('HTTP '+a.status+'/'+b.status);
      const [configText,filesText] = await Promise.all([a.text(),b.text()]);
      const cfg=JSON.parse(configText),files=JSON.parse(filesText);
      if(!valid(cfg,files)) throw Error('invalid or mismatched gallery inventory');
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([configText,filesText])));
      const revision=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
      memory={identity:root.href,revision,checkedAt:Date.now(),configText,filesText};
      try{localStorage.setItem(KEY,JSON.stringify(memory));}catch{}
      return {...memory,cfg,files};
    } catch (cause) {
      const e=Error('Latest gallery inventory unavailable; no expired data will be used ('+cause.message+')');
      e.inventoryUnavailable=true;throw e;
    } finally {clearTimeout(timer);}
  }
  async function load() {
    const cached=warm();if(cached)return cached;
    if(!pending){
      const operation=global.navigator?.locks?.request ? global.navigator.locks.request(KEY,refresh) : refresh();
      pending=operation.finally(()=>{pending=null;});
    }
    return pending;
  }
  function oldURLs(cfg) {
    const paths=cfg?.__files, repos=cfg?.repositories;
    if(!Array.isArray(paths)||!repos)return [];
    return paths.flatMap(path=>{
      if(typeof path!=='string'||path==='.gitkeep'||path.endsWith('/.gitkeep'))return [];
      const parts=path.split('/'),info=repos[parts[0]];
      if(parts.length<2||!info||info.username!==owner||info.images&&!/\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(path))return [];
      return ['https://github.com/'+info.username+'/'+repo+'/blob/in7/files/'+parts[0]+'/'+parts[1]];
    });
  }
  const historyKey=key=>KEY+':review:'+key;
  function readHistory(key, urls, previousCfg) {
    let mem={}, legacy=false;
    try{
      const record=localStorage.getItem(historyKey(key));
      legacy=record===null;
      mem=JSON.parse(record ?? localStorage.getItem(key) ?? '{}') || {};
    }catch{}
    if(!Array.isArray(mem.history))return {...mem,history:new Array(urls.length).fill(0),lastSeen:{}};
    let old=Array.isArray(mem.urls)?mem.urls:oldURLs(previousCfg);
    // For the unlabelled legacy arrays, preserve the previous same-length behaviour once;
    // a different-length unlabelled record cannot be assigned to identities reliably.
    if(!old.length&&legacy&&mem.history.length===urls.length) old=urls;
    if(old.length!==mem.history.length)return {...mem,history:new Array(urls.length).fill(0),lastSeen:{}};
    if(old.length===urls.length&&old.every((u,i)=>u===urls[i]))return mem;
    const values=new Map(Object.entries(mem.retired||{}));
    old.forEach((u,i)=>{const count=Number(mem.history[i])||0,seen=mem.lastSeen?.[i];if(count||Number.isFinite(seen))values.set(u,[count,seen??null]);});
    const history=urls.map(u=>Number(values.get(u)?.[0])||0), lastSeen={};
    urls.forEach((u,i)=>{const seen=values.get(u)?.[1];if(Number.isFinite(seen))lastSeen[i]=seen;values.delete(u);});
    return {...mem,history,lastSeen,retired:Object.fromEntries(values)};
  }
  function writeHistory(key,urls,mem) {
    try {localStorage.setItem(historyKey(key),JSON.stringify({...mem,urls}));} catch {}
  }
  global.GalleryInventory=Object.freeze({load,readHistory,writeHistory});
})(window);
