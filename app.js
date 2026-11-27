// Lieferradar – Restaurants in der Nähe, Preise von Wolt / Lieferando / Uber Eats im Vergleich.
// Läuft komplett im Browser; Daten kommen aus Supabase (Tabellen lr_*), geladen von der MarsiHome-Station im Heimnetz.
const { createClient } = window.supabase;
const sb = createClient('https://obxwqvmmirmbfktjvhxf.supabase.co', 'sb_publishable_z8qJ_vabWK3oWcczXR2YpQ_XVu7kO5s', {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'lieferradar-auth', lock: async (_n, _t, fn) => await fn() },
});

const PLATFORMS = ['wolt', 'lieferando', 'ubereats'];
const PNAME = { wolt: 'Wolt', lieferando: 'Lieferando', ubereats: 'Uber Eats' };
const PSHORT = { wolt: 'W', lieferando: 'L', ubereats: 'U' };
const SECTION_DE = {
  'Popular right now': 'Gerade beliebt', 'Fastest delivery': 'Am schnellsten da', 'Top-rated': 'Am besten bewertet',
  'Local favorites': 'Lieblinge der Nachbarschaft', 'New restaurants on Wolt': 'Neu', 'Dinner near you': 'Abendessen in der Nähe',
  'Vegan & vegetarian friendly': 'Vegan & vegetarisch', 'For burger lovers': 'Burger', 'Wolt+ Specials ⭐️': 'Wolt+ Specials',
};

// ---------- Hilfen ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(String(s ?? ''));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toHtml(v) { if (v == null || v === false) return ''; if (v instanceof Raw) return v.s; if (Array.isArray(v)) return v.map(toHtml).join(''); return esc(String(v)); }
function html(strings, ...values) { let out = ''; strings.forEach((s, i) => { out += s; if (i < values.length) out += toHtml(values[i]); }); return new Raw(out); }
const eur = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const cents = (c) => (c == null ? '–' : eur.format(c / 100));
const safeUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : '#'; } catch { return '#'; } };
const bg = (u) => (u ? raw(`background-image:url('${esc(safeUrl(u))}')`) : '');
const key = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function ago(d) {
  if (!d) return 'noch nie'; const m = (Date.now() - new Date(d)) / 60000;
  return m < 2 ? 'gerade eben' : m < 60 ? `vor ${Math.round(m)} Min.` : m < 1440 ? `vor ${Math.round(m / 60)} Std.` : `vor ${Math.round(m / 1440)} Tagen`;
}
function toast(t) { const el = document.getElementById('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 2600); }
const ICON = {
  back: raw('<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>'),
  heart: raw('<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>'),
  refresh: raw('<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>'),
  search: raw('<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>'),
  gear: raw('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>'),
};

// ---------- Zustand ----------
const view = document.getElementById('view');
const tabs = document.getElementById('tabs');
const cartbar = document.getElementById('cartbar');
let session = null, household = null, delivery = null;
let restaurants = null;          // Map groupId → Restaurant (zusammengeführt über Dienste)
let loadedAt = 0;
let filter = { q: '', cuisine: null };
let cart = (() => { try { return JSON.parse(localStorage.getItem('lr-cart')) || null; } catch { return null; } })();
const saveCart = () => { try { localStorage.setItem('lr-cart', JSON.stringify(cart)); } catch { /* privat */ } updateCartUi(); };

// ---------- Start ----------
if ('serviceWorker' in navigator && !window.lrNative) navigator.serviceWorker.register('sw.js').catch(() => {});
if (window.lrNative?.access_token) {
  // In MarsiHome: Anmeldung der App übernehmen (kein zweites Login)
  await sb.auth.setSession({ access_token: window.lrNative.access_token, refresh_token: window.lrNative.refresh_token }).catch(() => {});
}
session = (await sb.auth.getSession()).data.session;
sb.auth.onAuthStateChange((ev, s) => { if (ev === 'INITIAL_SESSION') return; const was = !!session; session = s; if (!!s !== was) { household = null; route(); } });
window.addEventListener('hashchange', route);
cartbar.onclick = () => { location.hash = '#/cart'; };
route();

function render(c) { view.innerHTML = String(c); }
function setTab(t) { tabs.hidden = false; tabs.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.tab === t)); }
function loading(t = 'Lädt …') { render(html`<div class="loading"><span class="spinner"></span>${t}</div>`); }

async function route() {
  if (!session) { tabs.hidden = true; cartbar.hidden = true; return renderLogin(); }
  if (!household) {
    const { data } = await sb.from('household_members').select('household_id').eq('user_id', session.user.id).limit(1);
    household = data?.[0]?.household_id;
    if (!household) return render(html`<div class="empty">Dieses Konto gehört zu keinem MarsiHome-Haushalt.</div>`);
    watchRequests();
  }
  const h = location.hash || '#/';
  const m = h.match(/^#\/v\/([0-9a-f-]+)/);
  updateCartUi();
  if (m) { setTab('discover'); return renderVenue(m[1]); }
  if (h.startsWith('#/favs')) { setTab('favs'); return renderFavs(); }
  if (h.startsWith('#/cart')) { setTab('cart'); return renderCart(); }
  if (h.startsWith('#/settings')) { setTab('discover'); return renderSettings(); }
  setTab('discover'); return renderDiscover();
}

function renderLogin() {
  render(html`<h1>Lieferradar</h1><p class="muted">Mit deinem MarsiHome-Konto anmelden.</p>
    <form id="login"><input class="field" name="email" type="email" autocomplete="username" placeholder="E-Mail" required>
    <input class="field" name="password" type="password" autocomplete="current-password" placeholder="Passwort" required>
    <button class="btn accent full">Anmelden</button></form>`);
  document.getElementById('login').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    const { error } = await sb.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') });
    if (error) toast('Anmeldung fehlgeschlagen');
  };
}

// ---------- Daten ----------
async function loadRestaurants(force = false) {
  if (restaurants && !force && Date.now() - loadedAt < 60_000) return restaurants;
  const [{ data: venues }, { data: deals }, { data: setting }] = await Promise.all([
    sb.from('lr_venues').select('id,created_at,group_id,platform,slug,url,name,address,cuisine,image_url,rating,rating_count,price_range,eta_min,delivery_fee_cents,min_order_cents,small_order_fee,pricing,promos,badges,sections,online,menu_at,seen_at,lr_groups(id,name,favorite)').eq('household_id', household).limit(2000),
    sb.from('lr_items').select('venue_id,name,price_cents,original_price_cents').eq('household_id', household).not('original_price_cents', 'is', null).limit(2000),
    sb.from('lr_settings').select('address,lat,discover_at,subscriptions,fee_guess').eq('household_id', household).maybeSingle(),
  ]);
  delivery = setting;
  // Nur Restaurants, die beim letzten Umgebungs-Abruf dabei waren (nach Adresswechsel fallen alte weg); Favoriten bleiben
  const lastSeen = Math.max(0, ...(venues || []).filter((v) => v.platform === 'wolt' && v.seen_at).map((v) => new Date(v.seen_at)));
  const dealsBy = {};
  for (const d of deals || []) (dealsBy[d.venue_id] ||= []).push(d);
  const map = new Map();
  for (const v of venues || []) {
    const gid = v.group_id || v.id;
    const r = map.get(gid) || { id: gid, name: v.lr_groups?.name || v.name, favorite: !!v.lr_groups?.favorite, venues: {}, cuisine: [], sections: [], itemDeals: [] };
    r.venues[v.platform] = v;
    r.image ||= v.image_url; r.rating ??= v.rating; r.ratingCount ??= v.rating_count; r.eta ??= v.eta_min;
    r.cuisine = [...new Set([...r.cuisine, ...(v.cuisine || [])])];
    r.sections = [...new Set([...r.sections, ...(v.sections || [])])];
    r.itemDeals.push(...(dealsBy[v.id] || []).map((d) => ({ ...d, platform: v.platform })));
    r.promos = [...(r.promos || []), ...(v.promos || []).map((p) => ({ ...p, platform: v.platform }))];
    r.online = r.online || v.online !== false;
    r.current = r.current || v.platform !== 'wolt' || !v.seen_at || new Date(v.seen_at) >= lastSeen - 2 * 3600_000;
    map.set(gid, r);
  }
  // Neukunden-Aktion (Wolt schreibt „For new users …“ dazu) gilt für euch nicht → nur Hinweis. Ältere Einträge ohne das
  // Feld: gleiche Aktion bei sehr vielen Restaurants = Angebot für Gäste
  const withPromos = (venues || []).filter((v) => v.menu_at && v.platform === 'wolt');
  const count = {};
  for (const v of withPromos) for (const p of v.promos || []) count[p.text] = (count[p.text] || 0) + 1;
  const isGeneral = (p) => p.new_user ?? (withPromos.length >= 2 && count[p.text] >= Math.max(2, withPromos.length * 0.5));
  for (const r of map.values()) for (const p of r.promos || []) p.general = isGeneral(p);
  for (const v of venues || []) for (const p of v.promos || []) p.general = isGeneral(p);
  // Namen der Gerichte zu Aktionen („2 für 1: Big Rösti“)
  const ext = [...new Set((venues || []).flatMap((v) => (v.promos || []).flatMap((p) => p.items || [])))];
  if (ext.length) {
    const { data: named } = await sb.from('lr_items').select('venue_id,ext_id,name').eq('household_id', household).in('ext_id', ext.slice(0, 300));
    const nameOf = new Map((named || []).map((n) => [`${n.venue_id}|${n.ext_id}`, n.name]));
    for (const r of map.values()) for (const p of r.promos || []) {
      const vid = r.venues[p.platform]?.id;
      p.itemNames = (p.items || []).map((x) => nameOf.get(`${vid}|${x}`)).filter(Boolean);
    }
  }
  restaurants = map; loadedAt = Date.now();
  return map;
}
const hasDeal = (r) => (r.promos || []).some((p) => !p.plus && !p.general) || r.itemDeals.length > 0;
function dealText(r) {
  const ok = (r.promos || []).filter((x) => !x.plus && !x.general);
  const p = ok.find((x) => x.kind === 'free_items') || ok.find((x) => x.kind === 'item') || ok.find((x) => x.kind === 'basket') || ok[0];
  if (p) return promoShort(p);
  if (r.itemDeals.length) return `${r.itemDeals.length} Gericht${r.itemDeals.length > 1 ? 'e' : ''} reduziert`;
  return null;
}
function promoShort(p) {
  const names = p.itemNames?.length ? `: ${p.itemNames.slice(0, 3).join(', ')}${p.itemNames.length > 3 ? ' …' : ''}` : '';
  if (p.kind === 'free_items') return `${(p.buy || 1) + (p.get || 1)} für ${p.buy || 1}${names}${p.max_uses === 1 ? ' (1× je Bestellung)' : ''}`;
  if (p.kind === 'item') return `${p.percent ? `−${Math.round(p.percent)} %` : p.amount_cents != null ? `−${cents(p.amount_cents)}` : p.text}${names || ' auf ausgewählte Gerichte'}`;
  const what = p.kind === 'delivery' ? 'Lieferung' : '';
  const val = p.amount_cents != null ? (p.kind === 'delivery' && p.amount_cents === 0 ? '0 €' : `−${cents(p.amount_cents)}`) : p.percent ? `−${Math.round(p.percent)} %` : '';
  const min = p.min_cents ? ` ab ${cents(p.min_cents)}` : '';
  return val ? `${val}${what ? ' ' + what : ''}${min}` : p.text;
}

async function request(kind, platform, target) {
  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  const { data: recent } = await sb.from('lr_requests').select('id,status,created_at').eq('household_id', household).eq('kind', kind)
    .eq('target', target ?? '').or(`status.in.(open,running),created_at.gte.${since}`).limit(1);
  if (recent?.length) return;
  await sb.from('lr_requests').insert({ household_id: household, kind, platform, target: target ?? '' });
}
let channel = null;
function watchRequests() {
  channel?.unsubscribe();
  channel = sb.channel('lr-req').on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'lr_requests', filter: `household_id=eq.${household}` }, (p) => {
    const s = p.new?.status;
    if (s === 'done' || s === 'error') {
      if (s === 'error' && p.new.error && !/Auswertung folgt/.test(p.new.error)) toast(p.new.error);
      menuCache = {};
      loadRestaurants(true).then(() => route());
    }
  }).subscribe();
}

// ---------- Entdecken ----------
function venueCard(r) {
  const deal = dealText(r);
  return html`<a class="venue" href="#/v/${r.id}">
    <div class="img" style="${bg(r.image)}"></div>
    <div class="badges">${deal ? html`<span class="badge">${deal}</span>` : ''}</div>
    <button class="heart fav ${r.favorite ? 'on' : ''}" data-fav="${r.id}" aria-label="Favorit">${ICON.heart}</button>
    <div class="body"><div class="name">${r.name}</div>
      <div class="meta">${r.rating ? html`<span>★ ${(Number(r.rating) / 2).toFixed(1).replace('.', ',')}</span><span class="dot"></span>` : ''}
        ${r.eta ? html`<span>${r.eta} Min.</span><span class="dot"></span>` : ''}
        <span>${r.cuisine.slice(0, 2).join(', ')}</span><span class="spacer"></span>${platBadges(r)}</div></div></a>`;
}
const platBadges = (r) => html`<span class="plats">${PLATFORMS.map((p) => html`<span class="plat ${r.venues[p] ? p : 'off'}" title="${PNAME[p]}">${PSHORT[p]}</span>`)}</span>`;

function bindFavs() {
  view.querySelectorAll('[data-fav]').forEach((b) => { b.onclick = async (e) => {
    e.preventDefault(); e.stopPropagation();
    const r = restaurants.get(b.dataset.fav); if (!r) return;
    r.favorite = !r.favorite; b.classList.toggle('on', r.favorite);
    const gid = Object.values(r.venues)[0]?.group_id;
    if (gid) await sb.from('lr_groups').update({ favorite: r.favorite }).eq('id', gid);
    toast(r.favorite ? 'Zu Favoriten hinzugefügt – Angebote werden gemeldet' : 'Aus Favoriten entfernt');
  }; });
}

let dishHits = null;   // Restaurants (Gruppen-IDs) mit passendem Gericht zur aktuellen Suche
async function renderDiscover() {
  if (!restaurants) loading('Restaurants laden …');
  const map = await loadRestaurants();
  const all = [...map.values()].filter((r) => r.online !== false && (r.current || r.favorite));
  if (!all.length) {
    await request('discover', 'wolt', '');
    return render(html`<h1>Entdecken</h1><div class="empty"><div class="spinner" style="margin:0 auto 12px"></div>
      Die MarsiHome-Station lädt gerade die Restaurants in deiner Umgebung.<br>Das dauert ca. eine Minute.</div>
      <button class="btn ghost full" id="addlink">Restaurant per Link hinzufügen</button>`), document.getElementById('addlink').onclick = addByLink;
  }
  const counts = {};
  for (const r of all) for (const c of r.cuisine) counts[c] = (counts[c] || 0) + 1;
  const cuisines = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([c]) => c);
  // Kopf (Suche, Küchen) nur einmal aufbauen – sonst schließt das iPhone bei jedem Buchstaben die Tastatur
  render(html`
    <div class="top"><div><button class="where" id="addr" style="padding:0;text-align:left">Liefern nach <b>${delivery?.address || 'Zuhause'}</b> ›</button><h1 style="margin:0">Entdecken</h1></div><span class="spacer"></span>
      <button class="iconbtn" id="refresh" aria-label="Neu laden">${ICON.refresh}</button>
      <a class="iconbtn" href="#/settings" aria-label="Einstellungen">${ICON.gear}</a></div>
    <label class="search">${ICON.search}<input id="q" type="search" placeholder="Restaurant, Küche oder Gericht" value="${filter.q}" autocomplete="off" enterkeyhint="search"></label>
    <div class="chips">${cuisines.map((c) => html`<button class="chip ${filter.cuisine === c ? 'on' : ''}" data-c="${c}">${c}</button>`)}</div>
    <div id="results"></div>`);
  const qi = document.getElementById('q');
  qi.oninput = () => {
    filter.q = qi.value; dishHits = null; showResults(all);
    clearTimeout(qi.t);
    qi.t = setTimeout(() => searchDishes(filter.q).then(() => showResults(all)), 350);
  };
  qi.onkeydown = (e) => { if (e.key === 'Enter') qi.blur(); };
  view.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => {
    filter.cuisine = filter.cuisine === b.dataset.c ? null : b.dataset.c;
    view.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x.dataset.c === filter.cuisine));
    showResults(all);
  }; });
  document.getElementById('refresh').onclick = async () => { await request('discover', 'wolt', ''); toast('Station lädt die Umgebung neu …'); };
  document.getElementById('addr').onclick = () => { location.hash = '#/settings'; };
  if (filter.q && !dishHits) await searchDishes(filter.q);
  showResults(all);
}

/** Gerichte in allen schon geladenen Speisekarten durchsuchen (ab 3 Zeichen) */
async function searchDishes(q) {
  const t = q.trim();
  if (t.length < 3) { dishHits = null; return; }
  const { data } = await sb.from('lr_items').select('venue_id').eq('household_id', household).ilike('name', `%${t.replace(/[%_,()]/g, ' ')}%`).limit(500);
  if (filter.q !== q) return;   // inzwischen weitergetippt
  const venueGroup = new Map();
  for (const r of restaurants.values()) for (const v of Object.values(r.venues)) venueGroup.set(v.id, r.id);
  dishHits = new Set((data || []).map((d) => venueGroup.get(d.venue_id)).filter(Boolean));
}

function showResults(all) {
  const box = document.getElementById('results');
  if (!box) return;
  const q = key(filter.q);
  const byName = (r) => !q || key(r.name).includes(q) || r.cuisine.some((c) => key(c).includes(q)) || dishHits?.has(r.id);
  const list = all.filter((r) => byName(r) && (!filter.cuisine || r.cuisine.includes(filter.cuisine)));
  const byRating = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  const browsing = !q && !filter.cuisine;
  const favs = list.filter((r) => r.favorite);
  const deals = list.filter(hasDeal);
  const sections = {};
  if (browsing) for (const r of list) for (const s of r.sections) (sections[s] ||= []).push(r);
  const lastSeen = Math.max(...all.map((r) => new Date(Object.values(r.venues)[0]?.seen_at || 0)));
  box.innerHTML = String(html`
    ${browsing && favs.length ? html`<h2>Deine Favoriten</h2><div class="rail">${favs.map(venueCard)}</div>` : ''}
    ${browsing && deals.length ? html`<h2>Angebote</h2><div class="rail">${deals.map(venueCard)}</div>` : ''}
    ${Object.entries(sections).filter(([, rs]) => rs.length >= 3).slice(0, 5).map(([s, rs]) => html`<h2>${SECTION_DE[s] || s}</h2><div class="rail">${rs.slice(0, 12).map(venueCard)}</div>`)}
    <h2>${browsing ? 'Alle Restaurants' : `${list.length} Treffer`}</h2>
    <div class="grid">${byRating.map(venueCard)}</div>
    ${!list.length ? html`<div class="empty">Nichts gefunden${q.length >= 3 && !dishHits ? ' (Gerichte werden gesucht …)' : ''}.<br>Nicht bei Wolt? Dann per Link hinzufügen.</div>` : ''}
    <button class="btn ghost full" id="addlink">Restaurant nicht dabei? Per Link hinzufügen</button>
    <p class="note">Stand der Restaurantliste: ${ago(lastSeen)}. Gerichte findet die Suche bei Restaurants, deren Speisekarte schon geladen ist.</p>`);
  document.getElementById('addlink').onclick = addByLink;
  bindFavs();
}

// ---------- Restaurant ----------
let menuCache = {};
async function loadMenu(r) {
  const ids = Object.values(r.venues).map((v) => v.id);
  const { data } = await sb.from('lr_items').select('venue_id,ext_id,name,key,description,category,position,price_cents,original_price_cents,plus_only,image_url').in('venue_id', ids).order('position').limit(3000);
  const byVenue = Object.fromEntries(Object.entries(r.venues).map(([p, v]) => [v.id, p]));
  const items = new Map();
  for (const it of data || []) {
    const p = byVenue[it.venue_id];
    const e = items.get(it.key) || { key: it.key, name: it.name, description: it.description, category: it.category, position: it.position, image: it.image_url, prices: {} };
    e.prices[p] = { price: it.price_cents, orig: it.original_price_cents, plus: it.plus_only, ext: it.ext_id };
    if (p === 'wolt' || !e.category) { e.category = it.category || e.category; e.position = Math.min(e.position, it.position ?? 9999); }
    e.image ||= it.image_url; e.description ||= it.description;
    items.set(it.key, e);
  }
  menuCache[r.id] = [...items.values()].sort((a, b) => (a.position ?? 9999) - (b.position ?? 9999));
  return menuCache[r.id];
}

async function renderVenue(gid) {
  const map = await loadRestaurants();
  const r = map.get(gid);
  if (!r) return render(html`<div class="empty">Restaurant nicht gefunden.</div>`);
  const stale = Object.values(r.venues).filter((v) => !v.menu_at || Date.now() - new Date(v.menu_at) > 3 * 3600_000);
  const loadingMenu = stale.filter((v) => v.platform === 'wolt' || v.menu_at || Date.now() - new Date(v.created_at) < 10 * 60_000);
  for (const v of stale) await request('menu', v.platform, v.platform === 'wolt' ? v.slug : v.url);
  const menu = menuCache[gid]?.length ? menuCache[gid] : await loadMenu(r);
  // Angebote zuerst: reduzierte Gerichte und Gerichte mit Aktion (2 für 1, % …) als eigene Rubrik ganz oben
  const DEALS = '🔥 Angebote';
  const isDeal = (it) => PLATFORMS.some((p) => it.prices[p] && (it.prices[p].orig
    || (r.promos || []).some((x) => x.platform === p && !x.general && x.items?.includes(it.prices[p].ext))));
  const dealItems = menu.filter(isDeal);
  const cats = [...(dealItems.length ? [DEALS] : []), ...new Set(menu.map((i) => i.category || 'Weitere'))];
  const inCat = (c) => c === DEALS ? dealItems : menu.filter((it) => (it.category || 'Weitere') === c);
  const inCart = cart?.group === gid ? cart.lines : {};
  const priceRow = (it) => {
    const avail = PLATFORMS.filter((p) => it.prices[p]);
    const best = Math.min(...avail.map((p) => it.prices[p].price));
    const tags = avail.flatMap((p) => (r.promos || []).filter((x) => x.platform === p && !x.general && x.items?.includes(it.prices[p].ext))
      .map((x) => `${PSHORT[p]}: ${x.kind === 'free_items' ? `${(x.buy || 1) + (x.get || 1)} für ${x.buy || 1}` : x.percent ? `−${Math.round(x.percent)} %` : 'Aktion'}`));
    return html`<div class="prices">${avail.map((p) => { const x = it.prices[p]; return html`<span class="pp ${p} ${avail.length > 1 && x.price === best ? 'best' : ''}"><i>${PSHORT[p]}</i>${cents(x.price)}${x.orig ? html`<s>${cents(x.orig)}</s>` : ''}${x.plus ? ' (Wolt+)' : ''}</span>`; })}${tags.map((t) => html`<span class="badge">${t}</span>`)}</div>`;
  };
  render(html`
    <div class="hero" style="${bg(r.image)}"><a class="back" href="#/">${ICON.back}</a><button class="heart ${r.favorite ? 'on' : ''}" data-fav="${r.id}">${ICON.heart}</button></div>
    <h1 style="margin-top:14px">${r.name}</h1>
    <div class="muted small">${r.rating ? `★ ${(Number(r.rating) / 2).toFixed(1).replace('.', ',')} (${r.ratingCount || 0}) · ` : ''}${r.cuisine.join(', ')}</div>
    <div class="compare">${PLATFORMS.map((p) => compareCol(r, p))}</div>
    ${promoChips(r, dealItems.length)}
    ${loadingMenu.length ? html`<div class="note"><span class="spinner" style="display:inline-block;vertical-align:middle;margin-right:6px"></span>Station holt gerade aktuelle Preise …</div>` : ''}
    ${menu.length ? html`<div class="cats">${cats.map((c, i) => html`<a class="chip" href="#cat${i}" data-jump="cat${i}">${c}</a>`)}</div>
      ${cats.map((c, i) => html`<h3 id="cat${i}">${c}</h3>${inCat(c).map((it) => html`
        <div class="item"><div class="txt"><div class="n">${it.name}</div>${it.description ? html`<div class="d">${it.description}</div>` : ''}${priceRow(it)}</div>
          ${it.image ? html`<div class="pic" style="${bg(it.image)}">${inCart[it.key] ? html`<span class="qty">${inCart[it.key]}</span>` : ''}<button class="add" data-add="${it.key}" aria-label="Hinzufügen">+</button></div>`
            : html`<div style="position:relative">${inCart[it.key] ? html`<span class="qty">${inCart[it.key]}</span>` : ''}<button class="add" data-add="${it.key}" aria-label="Hinzufügen">+</button></div>`}
        </div>`)}`)}`
      : html`<div class="empty">${loadingMenu.length ? 'Speisekarte wird geladen …' : 'Keine Speisekarte vorhanden.'}</div>`}`);
  bindFavs();
  view.querySelectorAll('[data-jump]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: 'smooth' }); }; });
  view.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => addToCart(r, b.dataset.add); });
  view.querySelectorAll('[data-info]').forEach((b) => { b.onclick = () => toast(b.dataset.info); });
  view.querySelectorAll('[data-link]').forEach((b) => { b.onclick = () => addLink(r, b.dataset.link); });
}

/** Aktionen als kompakte Chips: Gerichts-Aktionen stehen als Gerichte unter „Angebote“ (Chip springt dorthin),
 *  Warenkorb-/Liefer-Aktionen als Hinweis; Neukunden-Gutscheine nur als ein grauer Sammel-Chip */
function promoChips(r, hasDealItems) {
  const seen = new Set();
  const list = (r.promos || []).filter((p) => !p.general && p.text !== 'Stempelkarte').filter((p) => {
    const k = `${p.platform}|${promoShort(p)}`; if (seen.has(k)) return false; seen.add(k); return true;
  });
  const general = (r.promos || []).filter((p) => p.general).length;
  if (!list.length && !general && !r.itemDeals.length) return '';
  const chip = (p) => {
    const itemDeal = (p.kind === 'free_items' || p.kind === 'item');
    const label = p.kind === 'delivery' ? promoShort(p).replace(' Lieferung', '') + ' Liefergebühr'.replace(/^/, '') : promoShort(p);
    return html`<button class="chip dealchip" ${itemDeal && hasDealItems ? raw('data-jump="cat0"') : raw(`data-info="${esc(p.text)}"`)}>
      <b class="plat ${p.platform}">${PSHORT[p.platform]}</b> ${p.kind === 'delivery' ? `Lieferung ${promoShort(p).replace(' Lieferung', '')}` : label}${p.plus ? ' · Wolt+' : ''}</button>`;
  };
  return html`<div class="chips dealchips">
    ${r.itemDeals.length && hasDealItems ? html`<button class="chip dealchip" data-jump="cat0">🔥 ${r.itemDeals.length} Gericht${r.itemDeals.length > 1 ? 'e' : ''} reduziert</button>` : ''}
    ${list.map(chip)}
    ${general ? html`<button class="chip dealchip muted" data-info="Gutscheine für Neukunden – gelten für euch nicht und sind nicht eingerechnet.">+${general} Neukunden-Gutschein${general > 1 ? 'e' : ''}</button>` : ''}
  </div>`;
}

function compareCol(r, p) {
  const v = r.venues[p];
  if (!v) return html`<div class="pcol ${p}"><div class="t">${PNAME[p]}</div><div class="l">nicht verknüpft</div><button class="link" data-link="${p}">Link einfügen</button></div>`;
  const fee = v.pricing ? feeFor(v, v.min_order_cents || 1500) : v.delivery_fee_cents;
  return html`<div class="pcol ${p}"><div class="t">${PNAME[p]}</div>
    ${v.menu_at ? html`<div>${v.eta_min ? `${v.eta_min} Min.` : ''}</div>
      <div class="l">Min. ${cents(v.min_order_cents)}</div><div class="l">Gebühr ${fee != null ? `ab ${cents(fee)}` : '–'}</div>`
      : html`<div class="l">${p === 'wolt' ? 'lädt …' : 'Auswertung folgt'}</div>`}
    ${v.address ? html`<div class="l" style="font-size:12px;margin-top:2px">${v.address}</div>` : ''}
    <a class="link small" style="color:var(--accent);font-weight:600" href="${safeUrl(v.url)}" target="_blank" rel="noopener">Öffnen</a></div>`;
}

async function addLink(r, p) {
  const u = prompt(`${PNAME[p]}-Link zu „${r.name}“ einfügen (in der App: Teilen › Link kopieren):`);
  if (!u) return;
  let url; try { url = new URL(u.trim()); } catch { return toast('Kein gültiger Link'); }
  const host = url.hostname.toLowerCase();
  const ok = p === 'lieferando' ? host.endsWith('lieferando.de') : p === 'ubereats' ? host.endsWith('ubereats.com') : host.endsWith('wolt.com');
  if (!ok) return toast(`Das ist kein ${PNAME[p]}-Link`);
  const slug = url.pathname.split('/').filter(Boolean).pop();
  const gid = Object.values(r.venues)[0]?.group_id;
  const { error } = await sb.from('lr_venues').upsert({ household_id: household, group_id: gid, platform: p, slug, url: url.origin + url.pathname, name: r.name }, { onConflict: 'household_id,platform,slug' });
  if (error) return toast('Speichern fehlgeschlagen');
  await request('menu', p, p === 'wolt' ? slug : url.origin + url.pathname);
  toast('Verknüpft – Station lädt die Seite');
  await loadRestaurants(true); renderVenue(r.id);
}

// ---------- Warenkorb ----------
function addToCart(r, k) {
  if (cart && cart.group !== r.id && Object.keys(cart.lines).length) {
    if (!confirm(`Warenkorb von „${cart.name}“ leeren und bei „${r.name}“ neu anfangen?`)) return;
    cart = null;
  }
  cart ||= { group: r.id, name: r.name, lines: {} };
  cart.lines[k] = (cart.lines[k] || 0) + 1;
  saveCart(); renderVenue(r.id);
}

/** Gebühren für einen Warenkorbwert; Wolt: Liefergebühr (base) + Service/Kleinbestellung je Bereich (a + b·Warenkorb).
 *  Aktion „Lieferung gratis/günstiger“ wirkt nur auf die Liefergebühr. */
const SUBS = { wolt: 'wolt_plus', ubereats: 'uber_one', lieferando: 'lieferando_plus' };
const SUB_NAME = { wolt_plus: 'Wolt+', uber_one: 'Uber One', lieferando_plus: 'Lieferando Plus / Amazon Prime' };
const SUB_MIN = 1500;   // Gratis-Lieferung mit Abo ab 15 € Bestellwert (bei allen drei üblich)
const hasSub = (p) => (delivery?.subscriptions || []).includes(SUBS[p]);

/** Gebühren für einen Warenkorbwert → { delivery, service } in Cent (null = unbekannt).
 *  Wolt: Liefergebühr = base, Service/Kleinbestellung je Bereich (a + b·Warenkorb). Aktion „Lieferung gratis“ und Abo
 *  (ab 15 €) wirken nur auf die Liefergebühr. */
function feeParts(v, subtotal, deliveryPromo = null) {
  const pr = v.pricing;
  if (!pr) return { delivery: v.delivery_fee_cents ?? null, service: null };
  // base null = Liefergebühr unbekannt (Uber Eats ohne Adresse im Konto), Servicegebühr trotzdem
  let base = pr.base == null ? (v.delivery_fee_cents ?? null) : pr.base;
  if (deliveryPromo && base != null) base = deliveryPromo.percent ? Math.round(base * (1 - deliveryPromo.percent / 100)) : Math.max(0, base - (deliveryPromo.amount_cents || 0));
  if (hasSub(v.platform) && subtotal >= SUB_MIN) base = 0;
  const rg = (pr.ranges || []).find((x) => subtotal >= x.min && (x.max === 0 || subtotal < x.max));
  return { delivery: base, service: rg ? Math.max(0, rg.a + (rg.b === -1 ? -subtotal : Math.round(rg.b * subtotal))) : 0 };
}
/** Eigene Schätzung für Gebühren, die der Dienst ohne Konto nicht zeigt (Uber Eats: Service + Lieferung; Lieferando: Service) */
const extraFee = (p) => (p === 'wolt' ? 0 : Number(delivery?.fee_guess?.[p] || 0));
function feeFor(v, subtotal, deliveryPromo = null) {
  const f = feeParts(v, subtotal, deliveryPromo);
  if (extraFee(v.platform)) return (f.delivery || 0) + (f.service || 0) + extraFee(v.platform);
  if (f.delivery == null && f.service == null) return hasSub(v.platform) && subtotal >= SUB_MIN ? 0 : null;
  return (f.delivery || 0) + (f.service || 0);   // unbekannte Liefergebühr zählt 0 – wird im Warenkorb extra genannt
}

function offerFor(r, p, menu) {
  const v = r.venues[p];
  if (!v) return null;
  let subtotal = 0, count = 0; const missing = [];
  for (const [k, q] of Object.entries(cart.lines)) {
    const it = menu.find((i) => i.key === k); const x = it?.prices[p];
    if (!x) { missing.push(it?.name || k); continue; }
    subtotal += x.price * q; count += q;
  }
  if (!count) return { p, v, missing, empty: true };
  const promos = (v.promos || []).filter((x) => !x.plus && !x.general && subtotal >= (x.min_cents || 0));
  let discount = 0, label = null;
  for (const x of promos.filter((x) => x.kind === 'basket')) {
    const d = x.amount_cents ?? Math.round((x.percent || 0) / 100 * subtotal);
    if (d > discount) { discount = d; label = promoShort(x); }
  }
  // Gerichts-Aktionen: „x für y“ (je volle Gruppe y gratis, höchstens max_uses) und Rabatt auf bestimmte Gerichte
  const itemDeals = [];
  for (const x of promos.filter((x) => (x.kind === 'free_items' || x.kind === 'item') && x.items?.length)) {
    let d = 0;
    for (const [k, q] of Object.entries(cart.lines)) {
      const pr = menu.find((i) => i.key === k)?.prices[p];
      if (!pr || !x.items.includes(pr.ext)) continue;
      if (x.kind === 'free_items') {
        const groups = Math.floor(q / ((x.buy || 1) + (x.get || 1)));
        d += Math.min(groups, x.max_uses || groups) * (x.get || 1) * pr.price;
      } else d += (x.percent ? Math.round(pr.price * x.percent / 100) : Math.min(pr.price, x.amount_cents || 0)) * q;
    }
    if (d > 0) itemDeals.push({ label: promoShort(x), amount: d });
  }
  const itemDiscount = itemDeals.reduce((a, b) => a + b.amount, 0);
  const dpromo = promos.find((x) => x.kind === 'delivery');
  const parts = feeParts(v, subtotal, dpromo);
  const fee = feeFor(v, subtotal, dpromo);
  const belowMin = !v.small_order_fee && v.min_order_cents && subtotal < v.min_order_cents;
  const savedItems = Object.entries(cart.lines).reduce((s, [k, q]) => { const x = menu.find((i) => i.key === k)?.prices[p]; return s + (x?.orig ? (x.orig - x.price) * q : 0); }, 0);
  return { p, v, subtotal, fee, parts, sub: hasSub(p) && subtotal >= SUB_MIN, discount, label, itemDeals, missing, belowMin, savedItems, total: subtotal + (fee || 0) - discount - itemDiscount, feeUnknown: fee == null };
}

async function renderCart() {
  if (!cart || !Object.keys(cart.lines).length) return render(html`<h1>Warenkorb</h1><div class="empty">Noch leer. Öffne ein Restaurant und tippe auf +.</div>`);
  const map = await loadRestaurants();
  const r = map.get(cart.group);
  if (!r) { cart = null; saveCart(); return renderCart(); }
  const menu = menuCache[r.id]?.length ? menuCache[r.id] : await loadMenu(r);
  const offers = PLATFORMS.map((p) => offerFor(r, p, menu)).filter(Boolean);
  const valid = offers.filter((o) => !o.empty && !o.missing.length && !o.belowMin);
  const best = valid.sort((a, b) => a.total - b.total)[0];
  const lines = Object.entries(cart.lines).map(([k, q]) => ({ k, q, it: menu.find((i) => i.key === k) }));
  render(html`
    <h1>Warenkorb</h1><a class="muted" href="#/v/${r.id}">${r.name} ›</a>
    <div class="panel" style="margin-top:12px">${lines.map(({ k, q, it }) => html`<div class="cline"><div class="n">${it?.name || k}</div>
      <div class="stepper"><button data-dec="${k}">−</button><b>${q}</b><button data-inc="${k}">+</button></div></div>`)}</div>
    <h2>Wo lohnt es sich?</h2>
    <div class="grid">${PLATFORMS.map((p) => offers.find((o) => o.p === p)).map((o, i) => !o ? html`<div class="offer ${PLATFORMS[i]}"><div class="head"><b>${PNAME[PLATFORMS[i]]}</b></div><div class="muted small">Nicht verknüpft – im Restaurant „Link einfügen“.</div></div>`
      : o.empty ? html`<div class="offer ${o.p}"><div class="head"><b>${PNAME[o.p]}</b></div><div class="muted small">${o.v.menu_at ? 'Keins der Gerichte gefunden.' : 'Speisekarte noch nicht ausgewertet.'}</div></div>`
      : html`<div class="offer ${o.p} ${best === o ? 'best' : ''}">
        <div class="head"><b>${PNAME[o.p]}</b>${best === o ? html`<span class="badge good">Am günstigsten</span>` : ''}<span class="spacer"></span><span class="total">${cents(o.total)}</span></div>
        <table><tr><td>Gerichte</td><td>${cents(o.subtotal)}</td></tr>
          ${o.savedItems ? html`<tr><td class="minus">davon schon reduziert</td><td class="minus">−${cents(o.savedItems)}</td></tr>` : ''}
          ${(o.itemDeals || []).map((d) => html`<tr><td class="minus">Aktion ${d.label}</td><td class="minus">−${cents(d.amount)}</td></tr>`)}
          ${o.parts?.service != null ? html`<tr><td>Liefergebühr${o.sub ? html` <span class="minus">(${SUB_NAME[SUBS[o.p]]})</span>` : ''}</td><td>${o.parts.delivery == null ? 'unbekannt (+)' : cents(o.parts.delivery)}</td></tr>
            <tr><td>Service-/Kleinbestellgebühr</td><td>${cents(o.parts.service)}</td></tr>`
            : html`<tr><td>Gebühren${o.sub ? html` <span class="minus">(${SUB_NAME[SUBS[o.p]]}: Lieferung 0 €)</span>` : ''}</td><td>${o.feeUnknown ? 'unbekannt' : cents(o.fee)}</td></tr>`}
          ${o.discount ? html`<tr><td class="minus">Aktion ${o.label}</td><td class="minus">−${cents(o.discount)}</td></tr>` : ''}</table>
        ${extraFee(o.p) ? html`<div class="muted small">inkl. ${cents(extraFee(o.p))} geschätzte Gebühren (Einstellungen)</div>`
          : o.p !== 'wolt' ? html`<div class="note">${o.p === 'ubereats' ? 'Ohne Service- und Liefergebühr' : 'Ohne Servicegebühr'} – ${PNAME[o.p]} zeigt sie nur mit eurem Konto. Unter Einstellungen könnt ihr eure üblichen Gebühren eintragen.</div>` : ''}
        ${o.missing.length ? html`<div class="note">Nicht im Angebot: ${o.missing.join(', ')}</div>` : ''}
        ${o.belowMin ? html`<div class="note">Mindestbestellwert ${cents(o.v.min_order_cents)} nicht erreicht</div>` : ''}
        ${best && best !== o && !o.missing.length ? html`<div class="muted small" style="margin-top:6px">${cents(o.total - best.total)} teurer</div>` : ''}
        <a class="btn ${best === o ? 'accent' : 'ghost'} full" href="${safeUrl(o.v.url)}" target="_blank" rel="noopener">Bei ${PNAME[o.p]} bestellen</a></div>`)}</div>
    <p class="note">Persönliche Gutscheine und Abos (Wolt+, Uber One, Prime) sind nicht eingerechnet. Den Warenkorb stellst du in der App des Dienstes noch einmal zusammen.</p>
    <button class="btn ghost full" id="clear">Warenkorb leeren</button>`);
  view.querySelectorAll('[data-inc]').forEach((b) => { b.onclick = () => { cart.lines[b.dataset.inc]++; saveCart(); renderCart(); }; });
  view.querySelectorAll('[data-dec]').forEach((b) => { b.onclick = () => { const k = b.dataset.dec; if (--cart.lines[k] <= 0) delete cart.lines[k]; saveCart(); renderCart(); }; });
  document.getElementById('clear').onclick = () => { cart = null; saveCart(); renderCart(); };
}

function updateCartUi() {
  const n = cart ? Object.values(cart.lines).reduce((a, b) => a + b, 0) : 0;
  const badge = document.getElementById('cartBadge');
  badge.hidden = !n; badge.textContent = n;
  const onCart = (location.hash || '').startsWith('#/cart');
  cartbar.hidden = !n || onCart || !session;
  if (n) cartbar.innerHTML = String(html`<span class="c">${n}</span><span>Warenkorb · ${cart.name}</span><span class="spacer"></span><span>Preise vergleichen ›</span>`);
}

// ---------- Favoriten ----------
async function renderFavs() {
  const map = await loadRestaurants();
  const favs = [...map.values()].filter((r) => r.favorite).sort((a, b) => Number(hasDeal(b)) - Number(hasDeal(a)));
  render(html`<h1>Favoriten</h1>
    ${favs.length ? html`<div class="grid">${favs.map(venueCard)}</div>
      <p class="note">Die Station prüft deine Favoriten zweimal am Tag auf Aktionen und reduzierte Gerichte.</p>`
      : html`<div class="empty">Noch keine Favoriten. Tippe bei einem Restaurant auf das Herz.</div>`}`);
  bindFavs();
}


// ---------- Einstellungen ----------
async function renderSettings() {
  await loadRestaurants(true);
  const subs = new Set(delivery?.subscriptions || []);
  render(html`<div class="top"><a class="back" href="#/" style="background:var(--card)">${ICON.back}</a><h1 style="margin:0">Einstellungen</h1></div>
    <h2>Lieferadresse</h2>
    <div class="panel"><div>${delivery?.address || 'Zuhause (Ort aus MarsiHome)'}</div>
      <button class="btn ghost full" id="addr2">Adresse ändern</button></div>
    <h2>Eure Abos</h2>
    <div class="panel">${Object.entries(SUB_NAME).map(([k, n]) => html`<label class="cline" style="cursor:pointer"><span class="n">${n}</span>
      <input type="checkbox" data-sub="${k}" ${subs.has(k) ? raw('checked') : ''} style="width:22px;height:22px;accent-color:var(--accent)"></label>`)}</div>
    <h2>Gebühren, die nur mit Konto sichtbar sind</h2>
    <div class="panel">${['ubereats', 'lieferando'].map((p) => html`<label class="cline"><span class="n">${PNAME[p]}<br><span class="muted small">${p === 'ubereats' ? 'Service + Lieferung pro Bestellung' : 'Servicegebühr pro Bestellung'}</span></span>
      <input type="text" inputmode="decimal" data-fee="${p}" value="${delivery?.fee_guess?.[p] ? (delivery.fee_guess[p] / 100).toFixed(2).replace('.', ',') : ''}" placeholder="0,00 €" style="width:90px;height:38px;border:1px solid var(--line);border-radius:10px;background:var(--bg);padding:0 10px;text-align:right"></label>`)}</div>
    <p class="note">Schau in eurer App an der Kasse, was zusätzlich zu den Gerichten anfällt, und trag es hier ein – der Vergleich rechnet es dann immer mit.</p>
    <p class="note">Mit Abo rechnet der Vergleich ab ${cents(SUB_MIN)} Bestellwert ohne Liefergebühr. Service- und Kleinbestellgebühr bleiben. Persönliche Gutscheine sieht die Station nicht, weil sie ohne eure Konten lädt.</p>
    <button class="btn ghost full" id="logout">Abmelden</button>`);
  view.querySelectorAll('[data-sub]').forEach((c) => { c.onchange = async () => {
    const next = new Set(delivery?.subscriptions || []);
    c.checked ? next.add(c.dataset.sub) : next.delete(c.dataset.sub);
    const { error } = await sb.from('lr_settings').upsert({ household_id: household, subscriptions: [...next] });
    if (error) { toast('Speichern fehlgeschlagen'); c.checked = !c.checked; return; }
    delivery = { ...(delivery || {}), subscriptions: [...next] };
    toast('Gespeichert');
  }; });
  view.querySelectorAll('[data-fee]').forEach((inp) => { inp.onchange = async () => {
    const v = Math.round(parseFloat(inp.value.replace(',', '.').replace(/[^0-9.]/g, '')) * 100);
    const next = { ...(delivery?.fee_guess || {}) };
    if (v > 0 && v < 3000) next[inp.dataset.fee] = v; else delete next[inp.dataset.fee];
    const { error } = await sb.from('lr_settings').upsert({ household_id: household, fee_guess: next });
    if (error) return toast('Speichern fehlgeschlagen');
    delivery = { ...(delivery || {}), fee_guess: next };
    toast('Gespeichert');
  }; });
  document.getElementById('addr2').onclick = async () => {
    const a = prompt('Lieferadresse (Straße Nr., PLZ Ort):', delivery?.address || '');
    if (!a || a.trim() === delivery?.address) return;
    const { error } = await sb.from('lr_settings').upsert({ household_id: household, address: a.trim(), lat: null, lon: null });
    if (error) return toast('Speichern fehlgeschlagen');
    await sb.from('lr_requests').insert({ household_id: household, kind: 'discover', platform: 'wolt', target: 'adresse' });
    toast('Adresse gespeichert – Station lädt die Restaurants dort');
    loadRestaurants(true).then(renderSettings);
  };
  document.getElementById('logout').onclick = async () => { await sb.auth.signOut(); location.hash = '#/'; };
}


/** Restaurant, das es (noch) nicht bei Wolt gibt: Link aus Lieferando/Uber Eats/Wolt → eigenes Restaurant, Station lädt die Karte */
function platformOf(url) {
  const h = url.hostname.toLowerCase();
  return h.endsWith('lieferando.de') ? 'lieferando' : h.endsWith('ubereats.com') ? 'ubereats' : h.endsWith('wolt.com') ? 'wolt' : null;
}
async function addByLink() {
  const u = prompt('Link zum Restaurant einfügen (Lieferando, Uber Eats oder Wolt – in der App: Teilen › Link kopieren):');
  if (!u) return;
  let url; try { url = new URL(u.trim().match(/https?:\/\/\S+/)?.[0] || u.trim()); } catch { return toast('Kein gültiger Link'); }
  const p = platformOf(url);
  if (!p) return toast('Nur Links von Lieferando, Uber Eats oder Wolt');
  const parts = url.pathname.split('/').filter(Boolean);
  const slug = parts[parts.length - 1];
  // Vorläufiger Name aus dem Link (Uber Eats: …/store/<name>/<id>), die Station übernimmt den echten Namen von der Seite
  const nameSlug = p === 'ubereats' && parts.length >= 2 ? parts[parts.length - 2] : slug;
  const name = decodeURIComponent(nameSlug).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const clean = url.origin + url.pathname;
  const { data: g, error: e1 } = await sb.from('lr_groups').upsert({ household_id: household, name, key: key(name) }, { onConflict: 'household_id,key' }).select('id').single();
  if (e1 || !g) return toast('Speichern fehlgeschlagen');
  const { error: e2 } = await sb.from('lr_venues').upsert({ household_id: household, group_id: g.id, platform: p, slug, url: clean, name }, { onConflict: 'household_id,platform,slug' });
  if (e2) return toast('Speichern fehlgeschlagen');
  await sb.from('lr_requests').insert({ household_id: household, kind: 'menu', platform: p, target: p === 'wolt' ? slug : clean });
  toast('Hinzugefügt – Station lädt die Speisekarte');
  await loadRestaurants(true);
  location.hash = `#/v/${g.id}`;
}
