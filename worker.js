import { engine } from './engine.js';   // the quote builder's own compute(), run server-side for staff margin checks (costs never leave the server)
// Prime Theatres back-office — serves the static app (ASSETS) and a small sync API backed by D1 (DB).
// Every request already passes Cloudflare Access; /api/* additionally verifies the Access JWT so the
// data stays private even if Access were ever switched off by mistake.
const TEAM = 'https://dark-dawn-f682.cloudflareaccess.com';
let JWKS = null, JWKS_AT = 0;

const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const OWNERS=['primetheatres@gmail.com'];   // everyone else who passes Cloudflare Access is staff: no costs, no settings writes
const isOwner=w=>!!w&&OWNERS.includes(String(w).toLowerCase());
function z(a,i){ if(Array.isArray(a)&&a.length>i&&typeof a[i]==='number') a[i]=0; }
function stripSettings(o){ if(!o||typeof o!=='object') return o; o.pin=''; if(typeof o.installCost==='number') o.installCost=0;
  const I=o.instc; if(I){ (I.tiers||[]).forEach(t=>{z(t,1);z(t,2);}); z(I.extra,0); z(I.extra,1); (I.hdmi||[]).forEach(h=>z(h,1)); (I.mounts||[]).forEach(m=>z(m,1)); if(typeof I.sub==='number') I.sub=0; z(I.fire,1); }
  const M=o.mat; if(M){ for(const key of Object.keys(M)){ const v=M[key]; if(key==='labCost'){ (v||[]).forEach(r=>{z(r,1);z(r,2);}); continue; } if(key==='travel'){ z(v,1); continue; } if(key==='labour'||key==='labour2') continue;
    if(Array.isArray(v)){ if(typeof v[0]==='string') z(v,2); else v.forEach(r=>{ if(Array.isArray(r)&&typeof r[0]==='string') z(r,2); }); } } }
  return o; }
function stripItem(it){ if(it&&typeof it==='object'&&it.k!=null) it.k=0; return it; }
function stripDoc(d){ if(!d||!d.v) return d; try{ const o=JSON.parse(d.v);
  if(d.k==='s:settings') stripSettings(o); else if(d.k==='s:custom') (Array.isArray(o)?o:[]).forEach(stripItem); else if(d.k==='s:over') Object.values(o||{}).forEach(stripItem);
  else if(d.k==='s:pkgs') JSON.stringify(o,(k,v)=>v); else if(d.k.startsWith('q:')){ (o.extras||[]).forEach(x=>{ if(x&&x.cost!=null&&x.cost!=='') x.cost=0; }); ((o.install&&o.install.custom)||[]).forEach(x=>{ if(x&&x.cost!=null) x.cost=0; }); }
  return Object.assign({},d,{v:JSON.stringify(o)}); }catch(e){ return Object.assign({},d,{v:null}); } }
async function verifyAccess(req) {
  const tok = req.headers.get('Cf-Access-Jwt-Assertion'); if (!tok) return null;
  const [h, p, s] = tok.split('.'); if (!s) return null;
  const head = JSON.parse(new TextDecoder().decode(b64u(h))), pay = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (pay.iss !== TEAM || !(pay.exp * 1000 > Date.now())) return null;
  if (!JWKS || Date.now() - JWKS_AT > 3600e3) { JWKS = (await (await fetch(TEAM + '/cdn-cgi/access/certs')).json()).keys; JWKS_AT = Date.now(); }
  const jwk = JWKS.find(k => k.kid === head.kid); if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p));
  return ok ? (pay.email || 'user') : null;
}

// =================== COMPETITOR PRICE-WATCH (CHT · DDAVI · Melbourne Hi-Fi · The Audio Tailor · Klapp AV · West Coast Hi-Fi; Clef disabled) ===================
// Runs on a cron (every 15 min) and fetches only 3 public listing pages per run — very gentle on their sites.
// A full sweep of the brands below takes a few hours and repeats daily. Results land in D1 table `comp`.
const PW_UA = 'Mozilla/5.0 (compatible; PrimeTheatresPriceCheck/1.0; +https://primetheatres.com.au)';
const PW_BRANDS = /monitor audio|\bsvs\b|denon|marantz|rotel|polk|klipsch|definitive|bowers|b&w|epson|benq|\bjvc\b|yamaha|onkyo|xgimi|ascendo|kordz/i;   // whole-catalogue feeds keep only brands we quote
const PW_SRC = {
  cht:   { brands: ['monitor-audio','svs-sound','denon','marantz','rotel','rotel-michi','epson','benq','jvc-projectors'],
           url: (b,p) => `https://www.customht.com.au/collections/${b}/products.json?limit=30&page=${p}`, per: 30 },
  // clef: blocked by a Cloudflare bot challenge (we do not bypass bot protection) — kept here, disabled.
  _clef: { brands: ['161-monitor-audio','123-svs','129-klipsch','116-denon','13-marantz','151-onkyo','61-rotel','14-yamaha','75-epson'],
           url: (b,p) => `https://clefhifi.com.au/brand/${b}${p>1?'?page='+p:''}`, per: 12 },
  ddavi: { brands: ['34','11','39','35','44','42','30','14','32','40'],
           url: (b,p) => `https://ddavi.com.au/index.php?route=product/manufacturer/info&manufacturer_id=${b}&limit=100${p>1?'&page='+p:''}`, per: 100 },
  // ---- wider market (added 5 Dec 2026): whole public catalogues, paged gently; only brands we quote are kept ----
  mhf:   { kind: 'shopify', base: 'https://www.melbournehifi.com.au', brands: ['all'], url: (b,p) => `https://www.melbournehifi.com.au/products.json?limit=250&page=${p}`, per: 250 },
  tat:   { kind: 'shopify', base: 'https://theaudiotailor.com.au', brands: ['all'], url: (b,p) => `https://theaudiotailor.com.au/products.json?limit=250&page=${p}`, per: 250 },
  klapp: { kind: 'woo', brands: ['all'], url: (b,p) => `https://www.klappav.com.au/wp-json/wc/store/v1/products?per_page=100&page=${p}`, per: 100 },
  wchf:  { kind: 'woo', brands: ['all'], url: (b,p) => `https://www.westcoasthifi.com.au/wp-json/wc/store/v1/products?per_page=100&page=${p}`, per: 100 },
};
const PW_SKIP = /ex[\s-]?demo|pre[\s-]?owned|refurb|b[\s-]?stock|second[\s-]?hand|trade[\s-]?in|gift voucher/i;
const pwNum = s => { const n = parseFloat(String(s||'').replace(/[^0-9.]/g,'')); return isFinite(n) && n > 0 ? n : null; };
const pwTxt = s => String(s||'').replace(/<[^>]+>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#0?39;|&rsquo;/g,"'").replace(/&nbsp;/g,' ').replace(/&#(\d+);/g,(m,n)=>String.fromCharCode(Number(n))).replace(/\s+/g,' ').trim();
function pwParse(site, brand, body) {
  const out = [];
  if (site === 'cht' || (PW_SRC[site]||{}).kind === 'shopify') {
    let j; try { j = JSON.parse(body); } catch (e) { return { items: out, n: 0 }; }
    const prods = j.products || [];
    for (const pr of prods) {
      if (PW_SKIP.test(pr.title) || (pr.tags||[]).some(t => PW_SKIP.test(t))) continue;
      if ((PW_SRC[site]||{}).kind === 'shopify' && !PW_BRANDS.test((pr.vendor || '') + ' ' + pr.title)) continue;
      for (const v of pr.variants || []) {
        const title = pr.title + (v.title && v.title !== 'Default Title' ? ' - ' + v.title : '');
        out.push({ key: v.sku || ('v' + v.id), sku: v.sku || '', brand: pr.vendor || brand, title, price: pwNum(v.price), was: pwNum(v.compare_at_price), url: ((PW_SRC[site]||{}).base || 'https://www.customht.com.au') + '/products/' + pr.handle, avail: v.available ? 1 : 0 });
      }
    }
    return { items: out, n: prods.length };
  }
  if (site === 'clef') {   // PrestaShop listing: product title link, then price (+ optional regular price)
    const re = /<h[2-4][^>]*product-title[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]{0,1600}?)(?=<h[2-4][^>]*product-title|$)/gi; let m, n = 0;
    while ((m = re.exec(body))) { n++; const title = pwTxt(m[2]), blk = m[3];
      const pm = blk.match(/class="[^"]*\bprice\b[^"]*"[^>]*>\s*([^<]+)/i), rm = blk.match(/class="[^"]*regular-price[^"]*"[^>]*>\s*([^<]+)/i);
      if (!pm || PW_SKIP.test(title)) continue;
      out.push({ key: m[1].replace(/^https?:\/\/[^/]+/,''), sku: '', brand, title, price: pwNum(pm[1]), was: rm ? pwNum(rm[1]) : null, url: m[1], avail: 1 }); }
    return { items: out, n };
  }
  if (site === 'ddavi') {  // OpenCart grid: div.product-thumb > .caption > h4 > a TITLE ; p.price (span.price-new / span.price-old)
    const chunks = body.split(/class="product-thumb"/).slice(1); let n = 0;
    for (const c of chunks) { n++;
      const t = c.match(/<h4[^>]*>[\s\S]*?<a[^>]*href="([^"]*product_id=(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/i); if (!t) continue;
      const pr = (c.match(/class="price"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '';
      const pnew = pr.match(/price-new[^>]*>\s*([^<]+)/i), pold = pr.match(/price-old[^>]*>\s*([^<]+)/i), plain = pwTxt(pr).match(/\$\s?([\d,]+(?:\.\d\d)?)/);
      const price = pwNum(pnew ? pnew[1] : plain && plain[1]); const title = pwTxt(t[3]);
      if (!price || PW_SKIP.test(title)) continue;
      out.push({ key: 'p' + t[2], sku: '', brand, title, price, was: pold ? pwNum(pold[1]) : null, url: 'https://ddavi.com.au/index.php?route=product/product&product_id=' + t[2], avail: 1 }); }
    return { items: out, n };
  }
  if ((PW_SRC[site]||{}).kind === 'woo') {   // WooCommerce Store API: prices are strings in minor units
    let j; try { j = JSON.parse(body); } catch (e) { return { items: out, n: 0 }; }
    if (!Array.isArray(j)) return { items: out, n: 0 };
    for (const pr of j) { const title = pwTxt(pr.name); if (!title || PW_SKIP.test(title)) continue;
      const bn = pwTxt(((pr.brands || [])[0] || {}).name || ''); if (!PW_BRANDS.test(bn + ' ' + title)) continue;
      const P = pr.prices || {}, d = Math.pow(10, Number(P.currency_minor_unit ?? 2)), price = pwNum(P.price) && pwNum(P.price) / d, reg = pwNum(P.regular_price) && pwNum(P.regular_price) / d;
      if (!price) continue;
      out.push({ key: 'w' + pr.id, sku: pr.sku || '', brand: bn || brand, title, price, was: reg && reg > price ? reg : null, url: pr.permalink || '', avail: pr.is_in_stock === false ? 0 : 1 }); }
    return { items: out, n: j.length };
  }
  return { items: out, n: 0 };
}
async function pwSchema(env) {
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS comp(site TEXT, key TEXT, sku TEXT, brand TEXT, title TEXT, price REAL, was REAL, url TEXT, avail INTEGER, seen INTEGER, PRIMARY KEY(site,key))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cw_jobs(site TEXT, brand TEXT, page INTEGER, state TEXT, tries INTEGER DEFAULT 0, at INTEGER, msg TEXT, PRIMARY KEY(site,brand,page))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS cw_meta(k TEXT PRIMARY KEY, v TEXT)')]);
}
async function pwRun(env, maxJobs = 3) {
  await pwSchema(env); const now = Date.now();
  const meta = await env.DB.prepare("SELECT v FROM cw_meta WHERE k='cycle'").first(); const last = meta ? Number(meta.v) : 0;
  const todo = await env.DB.prepare("SELECT COUNT(*) n FROM cw_jobs WHERE state='todo'").first();
  if ((!todo || !todo.n) && now - last > 20 * 3600e3) {          // start a fresh daily sweep
    const st = [env.DB.prepare("DELETE FROM cw_jobs"), env.DB.prepare("INSERT OR REPLACE INTO cw_meta(k,v) VALUES('cycle',?)").bind(String(now))];
    for (const [site, cfg] of Object.entries(PW_SRC)) if (!site.startsWith('_')) for (const b of cfg.brands) st.push(env.DB.prepare("INSERT OR IGNORE INTO cw_jobs(site,brand,page,state,at) VALUES(?,?,1,'todo',?)").bind(site, b, now));
    await env.DB.batch(st);
  }
  // one page per site per run (spreads load); a site that rate-limits us cools down for an hour
  const cool = {}; (await env.DB.prepare("SELECT k,v FROM cw_meta WHERE k LIKE 'cool_%'").all()).results.forEach(r => cool[r.k.slice(5)] = Number(r.v));
  const jobs = [];
  for (const site of Object.keys(PW_SRC)) { if (site.startsWith('_') || (cool[site] || 0) > now || jobs.length >= maxJobs) continue;
    const j = await env.DB.prepare("SELECT site,brand,page,tries FROM cw_jobs WHERE state='todo' AND site=? ORDER BY page, brand LIMIT 1").bind(site).first(); if (j) jobs.push(j); }
  const log = [];
  for (const jb of jobs) {
    const cfg = PW_SRC[jb.site]; const url = cfg.url(jb.brand, jb.page); let res;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': PW_UA, 'Accept': (jb.site === 'cht' || cfg.kind) ? 'application/json' : 'text/html' }, cf: { cacheTtl: 3600 } });
      if (r.status === 429 || r.status === 403 || r.status === 503) {   // they asked us to slow down — back off, don't count as a failure
        await env.DB.prepare("INSERT OR REPLACE INTO cw_meta(k,v) VALUES(?,?)").bind('cool_' + jb.site, String(now + 60 * 60e3)).run();
        await env.DB.prepare("UPDATE cw_jobs SET at=?, msg=? WHERE site=? AND brand=? AND page=?").bind(now, 'rate-limited, retrying later', jb.site, jb.brand, jb.page).run();
        log.push(`${jb.site}: rate-limited (${r.status}), cooling 60 min`); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      res = pwParse(jb.site, jb.brand, await r.text());
      const st = res.items.filter(x => x.price).slice(0, 400).map(x => env.DB.prepare('INSERT OR REPLACE INTO comp(site,key,sku,brand,title,price,was,url,avail,seen) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .bind(jb.site, x.key, x.sku, x.brand, x.title.slice(0, 200), x.price, x.was, x.url.slice(0, 400), x.avail, now));
      st.push(env.DB.prepare("UPDATE cw_jobs SET state='done',at=?,msg=? WHERE site=? AND brand=? AND page=?").bind(now, `${res.items.length} items`, jb.site, jb.brand, jb.page));
      if (res.n >= cfg.per && jb.page < 40) st.push(env.DB.prepare("INSERT OR IGNORE INTO cw_jobs(site,brand,page,state,at) VALUES(?,?,?,'todo',?)").bind(jb.site, jb.brand, jb.page + 1, now));
      await env.DB.batch(st); log.push(`${jb.site}/${jb.brand}/p${jb.page}: ${res.items.length}`);
    } catch (e) {
      await env.DB.prepare("UPDATE cw_jobs SET tries=tries+1, state=CASE WHEN tries>=2 THEN 'err' ELSE 'todo' END, at=?, msg=? WHERE site=? AND brand=? AND page=?").bind(now, String(e.message || e).slice(0, 200), jb.site, jb.brand, jb.page).run();
      log.push(`${jb.site}/${jb.brand}/p${jb.page}: ERR ${e.message || e}`);
    }
  }
  // forget prices not seen for 4 days (discontinued / removed)
  await env.DB.prepare('DELETE FROM comp WHERE seen<?').bind(now - 4 * 86400e3).run();
  return log;
}

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function api(req, env, url, who) {
  const p = url.pathname;
  if (p === '/api/check' && req.method === 'POST') {   // margin check: staff only learn low/ok, never the figure
    const body = await req.json(); const q = body && body.q; if (!q || typeof q !== 'object') return J({ error: 'no quote' }, 400);
    const rows = (await env.DB.prepare("SELECT k,v FROM docs WHERE k IN ('s:settings','s:custom','s:over','s:presets','s:pkgs')").all()).results;
    const g = k => { const r = rows.find(x => x.k === k); try { return r && r.v ? JSON.parse(r.v) : null; } catch (e) { return null; } };
    const data = { s: g('s:settings') || {}, custom: g('s:custom'), over: g('s:over') || {}, presets: g('s:presets'), pkgs: g('s:pkgs') };
    if (q.id) { const ex = await env.DB.prepare('SELECT v FROM docs WHERE k=?').bind('q:' + q.id).first(); try { const old = ex && ex.v ? JSON.parse(ex.v) : null; if (old && Array.isArray(q.extras)) q.extras.forEach((x, i) => { const ox = (old.extras || []).find(y => y && x && ((x.id && y.id === x.id) || (!x.id && y.name === x.name))) || (old.extras || [])[i]; if (ox && ox.cost != null) x.cost = ox.cost; }); if (old && q.install && Array.isArray(q.install.custom)) q.install.custom.forEach((x, i) => { const ox = ((old.install && old.install.custom) || [])[i]; if (x && ox && ox.cost != null) x.cost = ox.cost; }); } catch (e) {} }
    const E = engine(data); E.setData(data.s, data.custom, data.over); const c = E.compute(q);
    const floor = Number(data.s.staffMinMargin || 25); const low = !(c.margin > floor);
    return J(isOwner(who) ? { ok: true, low, margin: c.margin } : { ok: true, low });
  }
  if (p === '/api/ping') return J({ ok: true, who, role: isOwner(who) ? 'owner' : 'staff', now: Date.now() });
  if (p === '/api/sync' && req.method === 'GET') {           // everything changed since ?since=
    const since = Number(url.searchParams.get('since') || 0);
    const { results } = await env.DB.prepare('SELECT k,v,updated,deleted,stamp FROM docs WHERE stamp>? ORDER BY stamp').bind(since).all();
    return J({ now: Date.now(), docs: isOwner(who) ? results : results.map(stripDoc) });
  }
  if (p === '/api/sync' && req.method === 'POST') {          // last-write-wins per document
    let { docs = [] } = await req.json(); const now = Date.now(); const stmts = [];
    if (!isOwner(who)) {   // staff: quotes only, never settings/catalogue; restore stripped extra-line costs; no deletes
      const keep = [];
      for (const d of docs.slice(0, 2000)) { if (typeof d.k !== 'string' || !d.k.startsWith('q:') || d.deleted || !d.v) continue;
        try { const o = JSON.parse(d.v); const ex = await env.DB.prepare('SELECT v FROM docs WHERE k=?').bind(d.k).first(); const old = ex && ex.v ? JSON.parse(ex.v) : null;
          if (old && Array.isArray(o.extras)) o.extras.forEach((x, i) => { const ox = (old.extras || []).find(y => y && x && ((x.id && y.id === x.id) || (!x.id && y.name === x.name))) || (old.extras || [])[i]; if (ox && ox.cost != null) x.cost = ox.cost; });
          if (old && o.install && Array.isArray(o.install.custom)) o.install.custom.forEach((x, i) => { const ox = ((old.install && old.install.custom) || [])[i]; if (x && ox && ox.cost != null) x.cost = ox.cost; });   // restore owner-entered install item costs
          const oa = old && old.approval; if (o.approval && o.approval.state === 'approved' && !(oa && oa.state === 'approved' && oa.final === o.approval.final)) o.approval = (oa && oa.state === 'approved') ? oa : { state: 'pending', by: who, at: new Date().toISOString(), final: o.approval.final };   // only the owner can approve
          d.v = JSON.stringify(o); keep.push(d); } catch (e) {} }
      docs = keep;
    }
    for (const d of docs.slice(0, 2000)) {
      if (typeof d.k !== 'string' || d.k.length > 120) continue;
      const v = d.deleted ? null : String(d.v ?? ''); if (v && v.length > 900000) continue;
      const up = Math.min(Number(d.updated) || now, now + 60000);
      stmts.push(env.DB.prepare('INSERT INTO docs(k,v,updated,deleted,by,stamp) VALUES(?,?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,updated=excluded.updated,deleted=excluded.deleted,by=excluded.by,stamp=excluded.stamp WHERE excluded.updated>docs.updated')
        .bind(d.k, v, up, d.deleted ? 1 : 0, who, now));
    }
    if (stmts.length) await env.DB.batch(stmts);
    return J({ ok: true, n: stmts.length, now: Date.now() });
  }
  const m = p.match(/^\/api\/counter\/(invoice|quote)$/);
  if (m && req.method === 'POST') {                          // atomic next number (never repeats across devices)
    const { min = 0 } = await req.json().catch(() => ({}));
    const r = await env.DB.prepare('INSERT INTO counters(name,val) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET val=MAX(counters.val+1,excluded.val) RETURNING val')
      .bind(m[1], Math.max(1, Number(min) || 1)).first();
    return J({ value: r.val });
  }
  if (p === '/api/comp' && req.method === 'GET') {           // all competitor prices (compact)
    await pwSchema(env);
    const { results } = await env.DB.prepare('SELECT site,sku,brand,title,price,was,url,avail,seen FROM comp').all();
    const st = await env.DB.prepare("SELECT state,COUNT(*) n,MAX(at) at FROM cw_jobs GROUP BY state").all();
    return J({ now: Date.now(), status: st.results, rows: results.map(r => [r.site, r.sku, r.brand, r.title, r.price, r.was, r.url, r.avail, r.seen]) });
  }
  if (p === '/api/comp/run' && !isOwner(who)) return J({ error: 'owner only' }, 403);
  if (p === '/api/comp/run' && req.method === 'POST') return J({ log: await pwRun(env, 6) });   // manual nudge from the app
  return J({ error: 'not found' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const who = await verifyAccess(req).catch(() => null);
      if (!who) return J({ error: 'not signed in' }, 401);
      try { return await api(req, env, url, who); } catch (e) { return J({ error: String(e && e.message || e) }, 500); }
    }
    if (env.PW_TEST && url.pathname === '/pwtest') {             // test-only worker: parse one page, no database
      const site = url.searchParams.get('site'), b = url.searchParams.get('b'), pg = Number(url.searchParams.get('p') || 1);
      const r = await fetch(PW_SRC[site].url(b, pg), { headers: { 'User-Agent': PW_UA } }); const body = await r.text(); const t0 = Date.now(); const res = pwParse(site, b, body);
      return J({ status: r.status, bytes: body.length, n: res.n, items: res.items.length, ms: Date.now() - t0, sample: res.items.slice(0, 6), head: res.items.length ? undefined : body.slice(0, 3000) });
    }
    if (/^\/quotes(\.html)?\/?$/i.test(url.pathname)) {   // staff get the build with costs stripped
      const w = await verifyAccess(req).catch(() => null);
      if (!isOwner(w)) { const u = new URL(req.url); u.pathname = '/quotes-staff'; u.search = ''; return env.ASSETS.fetch(new Request(u.toString(), req)); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(evt, env, ctx) {   // daily sweep 10–11am Melbourne time (cron fires 23:00–00:59 UTC; only the Melbourne 10am hour runs, so daylight saving is handled)
    const h = Number(new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', hour: 'numeric', hourCycle: 'h23' }).format(new Date(evt.scheduledTime || Date.now())));
    if (h !== 10) return;
    ctx.waitUntil(pwRun(env, 6).catch(e => console.error('pricewatch', e)));
  }
};
