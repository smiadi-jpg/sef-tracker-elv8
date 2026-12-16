/* SEF Tracker × elv8 — front-end (no framework). Arabic-first, English toggle. */
(() => {
'use strict';

// ---------------------------------------------------------------- state & utils
const S = {
  me: null, games: {}, lang: store('lang') || 'ar', theme: 'dark',
  timer: null, route: '', calDay: null, filter: 'all',
};
function store(k, v) { try { if (v === undefined) return localStorage.getItem('sef.' + k); localStorage.setItem('sef.' + k, v); } catch { return null; } }
const L = (ar, en) => (S.lang === 'ar' ? ar : en);
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = () => $('#app');

async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'), credentials: 'same-origin',
    headers: opts.body ? { 'content-type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('/api/auth') && path !== '/api/me') { S.me = null; render(); throw new Error('signin'); }
  if (!r.ok) { const e = new Error(data.error || 'error'); e.status = r.status; throw e; }
  return data;
}

const ERR = {
  bad_credentials: ['البريد أو كلمة المرور غير صحيحة', 'Wrong email or password'],
  pending_approval: ['حسابك بانتظار موافقة الإدارة', 'Your account is waiting for admin approval'],
  account_disabled: ['هذا الحساب غير مفعّل', 'This account is disabled'],
  email_taken: ['البريد مسجّل مسبقًا', 'This email is already registered'],
  weak_password: ['كلمة المرور يجب أن تكون 8 أحرف على الأقل', 'Password must be at least 8 characters'],
  bad_email: ['صيغة البريد غير صحيحة', 'Invalid email'],
  setup_code_required: ['هذا البريد مخصص لمدير المنصة — أدخل رمز الإعداد', 'This is the admin email — enter the setup code'],
  too_many_attempts: ['محاولات كثيرة، حاول بعد ربع ساعة', 'Too many attempts, try again in 15 minutes'],
  required: ['حقل مطلوب ناقص', 'A required field is missing'], bad_date: ['تاريخ غير صحيح', 'Invalid date'], bad_url: ['رابط غير صحيح', 'Invalid link'],
  bad_tracking_id: ['صيغة المعرّف غير صحيحة', 'Invalid tracking id'],
};
const errText = e => (ERR[e.message] ? L(...ERR[e.message]) : L('حدث خطأ، حاول مرة أخرى', 'Something went wrong, please retry') + ` (${e.message})`);

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), 2600);
}

// ---------------------------------------------------------------- time (always Riyadh)
const TZ = 'Asia/Riyadh';
const loc = () => (S.lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB');
const fmt = (d, o) => new Intl.DateTimeFormat(loc(), { timeZone: TZ, ...o }).format(new Date(d));
const hhmm = d => fmt(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const dayKey = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d)); // YYYY-MM-DD in Riyadh
const longDay = d => fmt(d, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDate = d => (d && d !== '-' ? fmt(d + 'T12:00:00Z', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const range = (a, b) => (a && a !== '-' ? (b && b !== a ? `${shortDate(a)} – ${shortDate(b)}` : shortDate(a)) : '');
function relDay(d) {
  const k = dayKey(d), today = dayKey(Date.now()), tmr = dayKey(Date.now() + 864e5), yst = dayKey(Date.now() - 864e5);
  if (k === today) return L('اليوم', 'Today'); if (k === tmr) return L('غدًا', 'Tomorrow'); if (k === yst) return L('أمس', 'Yesterday');
  return fmt(d, { weekday: 'short', day: 'numeric', month: 'short' });
}

// ---------------------------------------------------------------- small components
const proxied = u => (!u ? '' : u.startsWith('/') ? u : '/img?u=' + encodeURIComponent(u));
function logo(url, name, size = 40) {
  const init = String(name || '?').replace(/^(team|al)\s+/i, '').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  if (!url) return `<span class="logo ph" style="--s:${size}px">${esc(init)}</span>`;
  return `<img class="logo" style="--s:${size}px" src="${esc(proxied(url))}" alt="" loading="lazy" data-init="${esc(init)}">`;
}
// replace broken images with initials (inline handlers are blocked by CSP)
document.addEventListener('error', e => {
  const im = e.target;
  if (im.tagName === 'IMG' && im.classList.contains('flagimg')) { im.remove(); return; }
  // only the big photo itself hides its card; a broken logo or flag inside the card never does
  if (im.tagName === 'IMG' && im.parentElement?.matches('.pt-ph')) { im.remove(); return; }
  if (im.tagName === 'IMG' && im.parentElement && (im.parentElement.matches('.pcard .ph') || im.parentElement.matches('.star'))) { const box = im.parentElement; im.remove(); box.classList.add('nophoto'); return; }
  if (im.tagName === 'IMG' && im.classList.contains('ologo')) { const s = document.createElement('span'); s.className = 'ophl'; s.style.setProperty('--s', im.style.height); s.textContent = '•'; im.replaceWith(s); return; }
  if (im.tagName === 'IMG' && im.classList.contains('pphoto')) { const s = document.createElement('span'); s.className = 'pphoto ph'; s.style.cssText = im.style.cssText; s.textContent = im.dataset.init || '?'; im.replaceWith(s); return; }
  if (im.tagName === 'IMG' && im.classList.contains('logo')) {
    const s = document.createElement('span'); s.className = 'logo ph'; s.style.cssText = im.style.cssText; s.textContent = im.dataset.init || '?'; im.replaceWith(s);
  } else if (im.tagName === 'IMG' && im.classList.contains('bg')) im.remove();
}, true);

const bigFlag = (cc, s = 40) => `<img class="flagimg" style="width:${s}px;height:${Math.round(s * .68)}px;border-radius:6px" src="/img?u=${encodeURIComponent(`https://flagcdn.com/w160/${String(cc).toLowerCase()}.png`)}" alt="${esc(String(cc).toUpperCase())}">`;
const flag = cc => (cc && /^[a-z]{2}$/i.test(cc) ? `<img class="flagimg" src="/img?u=${encodeURIComponent(`https://flagcdn.com/w40/${cc.toLowerCase()}.png`)}" alt="${esc(cc.toUpperCase())}" title="${esc(cc.toUpperCase())}" loading="lazy">` : '');
function avatar(p, size = 44) {
  const init = String(p.handle || '?').slice(0, 2).toUpperCase();
  return p.photo ? `<img class="pphoto" style="--s:${size}px" src="${esc(proxied(p.photo))}" alt="" loading="lazy" data-init="${esc(init)}">` : `<span class="pphoto ph" style="--s:${size}px">${esc(init)}</span>`;
}
function crest(url, name, size = 140, ring = '') {
  return `<span class="crest" style="--s:${size}px${ring ? `;--ring:${ring}` : ''}">${logo(url, name, Math.round(size * .72))}</span>`;
}
const RAYS = `<svg class="rays" aria-hidden="true" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice"><path d="M-50 520 L260 0 L330 0 L20 520 Z" fill="#6f00ff" opacity=".35"/><path d="M80 520 L390 0 L420 0 L110 520 Z" fill="#8b3dff" opacity=".25"/><path d="M600 520 L790 200 L820 200 L630 520 Z" fill="#18d2a0" opacity=".18"/></svg>`;
// tournament cover: its own photo, else an esports-event photo of the same game
const coverOf = t => t.image || S.gameCovers?.[t.game] || '';
function gameIcon(id, cls = 'gicon') { const u = S.gameIcons?.[id]; return u ? `<img class="${cls}" src="${esc(u)}" alt="${esc(S.games[id]?.name || '')}" title="${esc(S.games[id]?.name || '')}" loading="lazy">` : ''; }
function game(id) {
  const g = S.games[id]; if (!g || id === 'other') return '';
  const ic = gameIcon(id);
  return `<span class="game" style="--c:${g.color}">${ic || '<i></i>'}${esc(S.lang === 'ar' ? g.ar || g.name : g.name)}</span>`;
}
const STATUS = { live: ['مباشر', 'Live'], done: ['انتهت', 'Final'], upcoming: ['قادمة', 'Upcoming'], postponed: ['مؤجلة', 'Postponed'], cancelled: ['ملغاة', 'Cancelled'] };
const TSTATUS = { live: ['جارية', 'Ongoing'], done: ['منتهية', 'Finished'], upcoming: ['قادمة', 'Upcoming'] };
const pill = (s, map = STATUS) => `<span class="pill ${s}">${esc(L(...(map[s] || [s, s])))}</span>`;
const teamName = t => (S.lang === 'ar' && t.ar ? t.ar : t.name);
const sourceName = s => ({ pandascore: 'PandaScore', liquipedia: 'Liquipedia', startgg: 'start.gg', faceit: 'FACEIT', opendota: 'OpenDota', manual: L('إدخال يدوي', 'Manual') }[s] || s);

function scoreBlock(m) {
  if (m.status === 'upcoming') return `<div class="when">${hhmm(m.at)}</div>`;
  if (m.a.score == null && m.b.score == null) return m.status === 'live' ? pill('live') : `<div class="muted">—</div>`;
  return `<div class="score ${m.status === 'live' ? 'live' : ''}">${pair(m)}</div>`;
}
// score digits follow the page direction so each number sits beside its own team
const pair = m => `<b>${m.a.score ?? 0}</b><i>:</i><b>${m.b.score ?? 0}</b>`;
function liveMap(m) {
  const lv = m.maps?.find(x => x.live)?.live;
  return lv ? `<div class="mapline">${L('الخريطة الحالية', 'Current map')}: ${esc(lv.radiant)} <b class="num">${lv.kills[0]} – ${lv.kills[1]}</b> ${esc(lv.dire)} · ${lv.minute}′ <span class="src">OpenDota</span></div>` : '';
}
function matchRow(m, { showDay = false } = {}) {
  const side = (t, cls) => {
    const inner = `${t.solo && !t.logo && t.flag ? `<span class="crest" style="--s:40px">${bigFlag(t.flag, 40)}</span>` : crest(t.logo, t.name, 40)}<span>${t.solo ? flag(t.flag) + ' ' : ''}${esc(teamName(t))}</span>`;
    return t.club ? `<a class="side ${cls} saudi" href="#/club/${t.club}">${inner}</a>` : `<div class="side ${cls}">${inner}</div>`;
  };
  return `<div class="mrow">
    <div class="head"><div class="row" style="min-width:0">${game(m.game)}${m.tournament ? `<a class="t row" style="gap:8px" href="#/tournament/${m.tournament.id}">${m.tournament.logo ? `<img class="tlg" src="${esc(proxied(m.tournament.logo))}" alt="" loading="lazy">` : ''}<span class="t">${esc(m.tournament.name)}</span></a>` : ''}${m.stage ? `<span class="t">· ${esc(m.stage)}</span>` : ''}</div>
      <div class="row">${showDay ? `<span class="num">${relDay(m.at)}</span>` : ''}${m.status !== 'upcoming' ? pill(m.status) : ''}</div></div>
    ${side(m.a, 'a')}<div class="mid">${scoreBlock(m)}${m.bestOf ? `<div class="src">Bo${m.bestOf}</div>` : ''}</div>${side(m.b, 'b')}
    ${liveMap(m)}
  </div>`;
}
function mapsStrip(m) {
  const maps = (m.maps || []).filter(x => x.map || x.a != null);
  if (!maps.length) return '';
  const slots = m.bestOf && m.bestOf > maps.length ? [...maps, ...Array(Math.min(m.bestOf - maps.length, 5)).fill(null)] : maps;
  return `<div class="maps">${slots.map((x, i) => {
    if (!x) return `<div style="background:transparent;border:1px dashed #2f2470"><small>${L('الخريطة', 'Map')} ${i + 1}</small><b style="color:#4a3d99">—</b></div>`;
    const now = m.status === 'live' && !x.winner && i === maps.length - 1;
    return `<div class="${now ? 'now' : x.winner === 'b' ? 'lost' : ''}"><small>${esc(x.map || `${L('الخريطة', 'Map')} ${i + 1}`)}${now ? ` · ${L('الآن', 'now')}` : ''}</small><b>${x.a ?? '–'} – ${x.b ?? '–'}</b></div>`;
  }).join('')}</div>`;
}
function hero(m) {
  const upcoming = m.status === 'upcoming';
  const t = (x, ring) => `<div class="team">${x.solo && !x.logo && x.flag ? `<span class="crest" style="--s:140px">${bigFlag(x.flag, 130)}</span>` : crest(x.logo, x.name, 140, ring)}<span>${esc(teamName(x))}${S.lang === 'ar' && x.ar ? `<small>${esc(x.name)}</small>` : ''}</span></div>`;
  const sa = m.a.score ?? 0, sb = m.b.score ?? 0;
  const mid = upcoming
    ? `<div class="big" style="font-size:72px;letter-spacing:-1px">${hhmm(m.at)}</div><div class="stage">${relDay(m.at)}</div>`
    : `<div class="big"><b class="${sa < sb ? 'lose' : ''}">${sa}</b><i>:</i><b class="${sb < sa ? 'lose' : ''}">${sb}</b></div>`;
  return `<div class="hero">${RAYS}
    <div class="meta"><div class="row">${upcoming ? `<span class="pill upcoming">${L('المباراة القادمة', 'Next up')}</span>` : pill(m.status)}${m.tournament?.logo ? `<img class="tlg" style="height:30px;max-width:60px" src="${esc(proxied(m.tournament.logo))}" alt="">` : ''}<span style="color:#c9b8ff">${m.tournament ? esc(m.tournament.name) : ''}${m.stage ? ` · ${esc(m.stage)}` : ''}</span></div>
      <span class="row num" style="color:#a59cd6;font-size:14px;gap:8px">${gameIcon(m.game, 'gicon') || esc(S.games[m.game]?.short || '')}${m.bestOf ? ` · BO${m.bestOf}` : ''}</span></div>
    <div class="vs">${t(m.a, m.a.club ? '#f05a28' : '#2f2470')}<div style="text-align:center">${mid}</div>${t(m.b, m.b.club ? '#18d2a0' : '#2f2470')}</div>
    ${mapsStrip(m)}${liveMap(m)}
    <div class="foot">${m.stream ? `<a class="watch primary" href="${esc(m.stream)}" target="_blank" rel="noopener">▶ ${L('شاهد البث', 'Watch')}</a>` : ''}${m.tournament ? `<a class="watch" href="#/tournament/${m.tournament.id}">${L('تفاصيل البطولة', 'Tournament')}</a>` : ''}${m.url ? `<a class="watch" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(sourceName(m.source))} ↗</a>` : ''}</div>
  </div>`;
}
const empty = (title, text = '') => `<div class="card empty"><b>${esc(title)}</b>${esc(text)}</div>`;
const footNote = () => `<div class="foot-note"><span>🕒 ${L('جميع الأوقات بتوقيت الرياض', 'All times in Riyadh time (AST)')}</span>
  <span>${L('المصادر', 'Sources')}: PandaScore · <a href="https://liquipedia.net" target="_blank" rel="noopener">Liquipedia</a> (CC-BY-SA 3.0) · start.gg · FACEIT · OpenDota</span></div>`;

const ICONS = {
  home: '<path d="M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  cup: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-3.5 3.2-5.5 6.5-5.5s6 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.2 2.5 3.5 5.5"/>',
  medal: '<circle cx="12" cy="15" r="5"/><path d="m8.5 10.5-3-7.5h4l2.5 6M15.5 10.5l3-7.5h-4L12 9"/>',
};
const icon = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>`;

// ---------------------------------------------------------------- shell
const NAV_OFFICE = ['office', 'home', ['شاشة المقر', 'Office screen']];
const NAV = [
  ['', 'home', ['المباريات', 'Matches']], ['calendar', 'cal', ['التقويم', 'Calendar']], ['tournaments', 'cup', ['البطولات', 'Tournaments']],
  ['clubs', 'shield', ['الأندية', 'Clubs']], ['players', 'users', ['اللاعبون', 'Players']], ['achievements', 'medal', ['الإنجازات', 'Achievements']],
];
const PAGE_OF = { office: 'office', '': 'matches', calendar: 'calendar', tournaments: 'tournaments', clubs: 'clubs', players: 'players', achievements: 'achievements' };
const can = page => !S.me?.perms || S.me.perms.pages.includes(page);
function shell(content) {
  const cur = S.route.split('/')[0];
  const NAVV = [...NAV, NAV_OFFICE].filter(([r]) => can(PAGE_OF[r]));
  const isAdmin = S.me && (S.me.role === 'admin' || S.me.perms?.edit);
  const initials = S.me.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return `<div class="ticker"><div class="ticker-in" id="ticker">${tickerHtml()}</div></div>
  <header class="top"><div class="top-in">
      <a class="brand" href="#/" aria-label="SEF × elv8"><span class="sef"></span><span class="sep"></span><span class="elv"></span></a>
      <nav class="nav pills">${NAVV.map(([r, , l]) => `<a href="#/${r}" class="${cur === r || (r === 'tournaments' && cur === 'tournament') || (r === 'clubs' && cur === 'club') || (r === 'players' && cur === 'player') ? 'on' : ''}">${L(...l)}</a>`).join('')}
      ${isAdmin ? `<a href="#/admin" class="${cur === 'admin' ? 'on' : ''}">${L('الإدارة', 'Admin')}</a>` : ''}</nav>
      <div class="search"><button class="icon-btn" data-act="search" title="${L('بحث', 'Search')}" aria-label="${L('بحث', 'Search')}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></button><div class="search-box"><input id="q" type="search" placeholder="${L('ابحث عن نادٍ أو لاعب أو بطولة', 'Search clubs, players, tournaments')}" autocomplete="off"><div class="search-pop" id="qpop"></div></div></div>
      <button class="icon-btn" data-act="lang" title="Language">${S.lang === 'ar' ? 'EN' : 'ع'}</button>
      <button class="avatar" data-act="menu" title="${esc(S.me.name)}">${esc(initials)}</button>
    </div>
  </header>
  <main id="main">${content}</main>
  <nav class="bottom">${NAVV.filter(n => n[0] !== 'calendar').slice(0, 5).map(([r, ic, l]) => `<a href="#/${r}" class="${cur === r ? 'on' : ''}">${icon(ic)}<span>${L(...l)}</span></a>`).join('')}</nav>`;
}

function tickerHtml() {
  const t = S.ticker; if (!t) return '&nbsp;';
  const nm = x => esc(teamName(x));
  const items = [
    ...t.live.map(m => `<a class="tk" href="${m.tournament ? `#/tournament/${m.tournament.id}` : '#/'}">${logo(m.a.logo, m.a.name, 20)}${nm(m.a)} <b>${m.a.score ?? 0} – ${m.b.score ?? 0}</b> ${nm(m.b)}${logo(m.b.logo, m.b.name, 20)}<small>${esc(S.games[m.game]?.short || '')}</small></a>`),
    ...t.upcoming.slice(0, 6).map(m => `<span class="up tk">${logo(m.a.logo, m.a.name, 18)}${nm(m.a)} × ${nm(m.b)}${logo(m.b.logo, m.b.name, 18)} · ${relDay(m.at) === L('اليوم', 'Today') ? '' : relDay(m.at) + ' '}<b class="num">${hhmm(m.at)}</b></span>`),
  ];
  if (!items.length) return `<span class="up">${L('لا توجد مباريات للأندية السعودية الآن', 'No Saudi club matches right now')}</span>`;
  return (t.live.length ? `<span class="lv">${L('مباشر', 'Live')}</span>` : '') + items.join('<span class="sep">|</span>');
}
async function refreshTicker() {
  try { const d = await api('/api/overview'); S.ticker = d; const el = $('#ticker'); if (el) el.innerHTML = tickerHtml(); } catch {}
}
setInterval(() => { if (S.me && !document.hidden) refreshTicker(); }, 60000);

// ---------------------------------------------------------------- pages
const PAGES = {};

PAGES[''] = async () => {
  const [d, cl] = await Promise.all([api('/api/overview'), S.clubsCache ? Promise.resolve(S.clubsCache) : api('/api/clubs').then(r => (S.clubsCache = r))]);
  S.ticker = d;
  const f = S.filter;
  const lead = d.live[0] || d.upcoming[0];
  const otherLive = d.live.slice(1, 3);
  const today = d.upcoming.filter(m => dayKey(m.at) === dayKey(Date.now()) && m !== lead).slice(0, 5);
  const next = today.length ? today : d.upcoming.filter(m => m !== lead).slice(0, 5);
  const list = f === 'live' ? d.live : f === 'upcoming' ? d.upcoming : f === 'done' ? d.recent : [...d.live, ...d.upcoming.slice(0, 15), ...d.recent.slice(0, 15)];
  // upcoming / also-live card: tournament + game on top, both teams with logos, time in the middle
  const mini = m => {
    const side = t => `<div class="up-team">${t.flag && !t.logo ? `<span class="crest" style="--s:44px">${bigFlag(t.flag, 44)}</span>` : logo(t.logo, teamName(t), 44)}<b>${esc(teamName(t))}</b></div>`;
    const mid = m.status === 'live' ? `<span class="up-score num">${m.a.score ?? 0}<i>:</i>${m.b.score ?? 0}</span><span class="pill live">${L('مباشر', 'LIVE')}</span>`
      : `<span class="up-time num">${hhmm(m.at)}</span><small>${dayKey(m.at) === dayKey(Date.now()) ? L('اليوم', 'Today') : relDay(m.at)}</small>`;
    return `<a class="upcard" href="${m.tournament?.id ? `#/tournament/${m.tournament.id}` : '#/matches'}">
      <div class="up-top">${m.tournament?.logo ? `<img class="up-tlogo" src="${esc(proxied(m.tournament.logo))}" alt="">` : ''}<span class="up-tname">${esc([m.tournament?.name, m.stage].filter(Boolean).join(' · '))}</span>${gameIcon(m.game, "up-gicon") || `<span class="up-gshort">${esc(S.games[m.game]?.short || "")}</span>`}</div>
      <div class="up-mid">${side(m.a)}<div class="up-c">${mid}</div>${side(m.b)}</div></a>`;
  };
  return `<section class="arena">
      ${lead ? hero(lead) : `<div class="hero-empty"><b>${L('لا توجد مباريات مباشرة الآن', 'No live matches right now')}</b><span class="muted">${L('تتحدث المنصة تلقائيًا كل دقيقة من المصادر.', 'The platform refreshes from sources every minute.')}</span></div>`}
      <aside>
        ${otherLive.length ? `<div class="side-card"><h3>${L('مباشر أيضًا', 'Also live')}<span style="font-size:13px;color:var(--live)">${otherLive.length}</span></h3>${otherLive.map(mini).join('')}</div>` : ''}
        <div class="side-card" style="flex:1"><h3>${today.length ? L('القادمة اليوم', 'Later today') : L('القادمة', 'Coming up')}</h3>${next.length ? next.map(mini).join('') : `<div class="muted">${L('لا توجد مباريات مجدولة', 'Nothing scheduled')}</div>`}</div>
      </aside>
    </section>
    <div class="sec-head"><h2 class="big">${L('كل المباريات', 'All matches')}</h2></div>
    <div class="tabs">${[['all', 'الكل', 'All'], ['live', 'مباشر', 'Live'], ['upcoming', 'القادمة', 'Upcoming'], ['done', 'المنتهية', 'Results']]
      .map(([k, a, e]) => `<button class="tab ${f === k ? 'on' : ''}" data-act="filter" data-v="${k}">${L(a, e)}</button>`).join('')}</div>
    ${list.length ? `<div class="card mlist">${list.map(m => matchRow(m, { showDay: true })).join('')}</div>`
      : empty(L('لا توجد مباريات هنا الآن', 'Nothing here right now'), L('ستظهر المباريات تلقائيًا عند تحديث المصادر.', 'Matches appear automatically as sources update.'))}
    ${(() => { const lb = (d.lobbies || []).filter(l => f === 'all' || l.status === f); return lb.length ? `<div class="sec-head"><h2 class="big">${L('باتل رويال', 'Battle royale')}</h2></div>${lobbyGrid(lb.slice(0, 6))}` : ''; })()}
    <div class="sec-head"><h2 class="big">${L('الأندية السعودية', 'Saudi clubs')}</h2><a href="#/clubs">${L('كل الأندية', 'All clubs')} ←</a></div>
    <div class="rail">${cl.clubs.slice(0, 8).map(clubCard).join('')}</div>
    ${d.tournaments.length ? `<div class="sec-head"><h2 class="big">${L('بطولات بمشاركة سعودية', 'Tournaments with Saudi clubs')}</h2><a href="#/tournaments">${L('كل البطولات', 'All tournaments')} ←</a></div><div class="grid g3">${d.tournaments.slice(0, 6).map(tcard).join('')}</div>` : ''}
    ${footNote()}`;
};
function clubCard(c) {
  return `<a class="card ccard" href="#/club/${c.id}">${crest(c.logo, c.name, 72, c.live ? 'var(--live)' : '#2f2470')}<h3>${esc(S.lang === 'ar' && c.ar ? c.ar : c.name)}</h3>
    ${c.live ? pill('live') : ''}</a>`;
}
PAGES[''].live = true;

PAGES.calendar = async () => {
  const todayK = dayKey(Date.now());
  const month = S.calMonth || todayK.slice(0, 7);
  const [y, mo] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, mo - 1, 1) - 3 * 3600e3);          // Riyadh midnight, 1st of month
  const next = new Date(Date.UTC(y, mo, 1) - 3 * 3600e3);
  const d = await api(`/api/matches?from=${first.toISOString()}&to=${next.toISOString()}`);
  const byDay = {};
  for (const m of d.matches) (byDay[dayKey(m.at)] ||= []).push(m);
  const brDay = {};
  for (const l of d.lobbies || []) (brDay[dayKey(l.at)] ||= []).push(l);
  const sel = S.calDay && S.calDay.startsWith(month) ? S.calDay : (todayK.startsWith(month) ? todayK : `${month}-01`);
  const lead = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();             // 0 = Sunday (Saudi week starts Sunday)
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const names = S.lang === 'ar' ? ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="mday empty"></div>');
  for (let n = 1; n <= days; n++) {
    const k = `${month}-${String(n).padStart(2, '0')}`, ms = [...(byDay[k] || []), ...(brDay[k] || [])];
    const live = ms.some(m => m.status === 'live');
    const dots = [...new Map(ms.map(m => [m.game, S.games[m.game]?.color || '#8b3dff'])).values()].slice(0, 4);
    cells.push(`<button class="mday ${k === sel ? 'on' : ''} ${k === todayK ? 'today' : ''} ${ms.length ? 'has' : ''}" data-act="day" data-v="${k}">
      <span class="n num">${n}</span>${live ? '<span class="lvdot"></span>' : ''}
      <span class="dots">${dots.map(c => `<i style="background:${c}"></i>`).join('')}</span>${ms.length ? `<span class="cnt num">${ms.length}</span>` : ''}</button>`);
  }
  const list = (byDay[sel] || []).sort((a, b) => a.at.localeCompare(b.at));
  const monthName = fmt(new Date(Date.UTC(y, mo - 1, 15)), { month: 'long', year: 'numeric' });
  return `<div class="page-head"><h1>${L('التقويم', 'Calendar')}</h1>
      <div class="row"><button class="btn ghost small" data-act="mon" data-v="-1" aria-label="${L('الشهر السابق', 'Previous month')}">${S.lang === 'ar' ? '→' : '←'}</button><b class="mname">${esc(monthName)}</b><button class="btn ghost small" data-act="mon" data-v="1" aria-label="${L('الشهر التالي', 'Next month')}">${S.lang === 'ar' ? '←' : '→'}</button><button class="btn ghost small" data-act="mon" data-v="0">${L('اليوم', 'Today')}</button></div></div>
    <div class="cal">
      <div class="card month"><div class="wk">${names.map(n => `<span>${n}</span>`).join('')}</div><div class="mgrid">${cells.join('')}</div></div>
      <div class="dayside"><h2 style="margin:0 0 12px">${longDay(sel + 'T12:00:00+03:00')}</h2>
        ${list.length ? `<div class="card mlist">${list.map(m => matchRow(m)).join('')}</div>` : (brDay[sel] || []).length ? '' : empty(L('لا توجد مباريات لأندية سعودية في هذا اليوم', 'No Saudi club matches on this day'))}
        ${(brDay[sel] || []).length ? `<h3 style="margin:18px 0 10px">${L('باتل رويال', 'Battle royale')}</h3>${lobbyGrid(brDay[sel])}` : ''}</div>
    </div>${footNote()}`;
};
PAGES.calendar.live = true;

function tcard(t) {
  return `<a class="card tcard" href="#/tournament/${t.id}">
    <div class="banner">${coverOf(t) ? `<img class="bg" src="${esc(proxied(coverOf(t)))}" alt="" loading="lazy">` : RAYS}${logo(t.logo, t.name, 56)}</div>
    <div class="body"><div class="row between"><span class="st ${t.status}">${esc(L(...TSTATUS[t.status] || ['', '']))} · ${esc(S.games[t.game]?.short || '')}</span><span class="src">${esc(t.tier || '')}</span></div><h3>${esc(S.lang === 'ar' && t.ar ? t.ar : t.name)}</h3>
      <div class="muted num" style="font-size:13px">${range(t.start_date, t.end_date)}${t.venue ? ` · ${esc(t.venue)}` : ''}</div>
      ${Array.isArray(t.clubs) && t.clubs.length ? `<div class="row"><div class="clubs-mini">${t.clubs.slice(0, 6).map(c => logo(c.logo, c.name, 28)).join('')}</div><span class="muted" style="font-size:13px;margin-inline-start:10px">${t.clubs.length} ${L('نادٍ سعودي', 'Saudi clubs')}</span></div>` : ''}
      ${t.prize ? `<div class="pill gold" style="justify-self:start">🏆 ${esc(t.prize)}</div>` : ''}</div></a>`;
}

PAGES.tournaments = async () => {
  const f = S.tfilter || 'live';
  const d = await api('/api/tournaments' + (f === 'all' ? '' : `?status=${f}`));
  return `<div class="page-head"><h1>${L('البطولات', 'Tournaments')}</h1><span class="sub">${L('كل بطولة يشارك فيها نادٍ سعودي', 'Every tournament with a Saudi club')}</span></div>
    <div class="tabs">${[['live', 'جارية', 'Ongoing'], ['upcoming', 'قادمة', 'Upcoming'], ['done', 'منتهية', 'Finished'], ['all', 'الكل', 'All']]
      .map(([k, a, e]) => `<button class="tab ${f === k ? 'on' : ''}" data-act="tfilter" data-v="${k}">${L(a, e)}</button>`).join('')}</div>
    ${d.tournaments.length ? `<div class="grid g3">${d.tournaments.map(tcard).join('')}</div>` : empty(L('لا توجد بطولات في هذا القسم', 'No tournaments here'))}${footNote()}`;
};


// tournament roster: every player; tap to open photo, flag, name and socials; the name opens the player page
const SOCIAL = [[/x\.com|twitter/, 'X'], [/instagram/, 'Instagram'], [/youtube|youtu\.be/, 'YouTube'], [/tiktok/, 'TikTok'], [/twitch/, 'Twitch'], [/kick\.com/, 'Kick'], [/liquipedia/, 'Liquipedia'], [/facebook/, 'Facebook'], [/snapchat/, 'Snapchat']];
const socialLabel = u => (SOCIAL.find(([re]) => re.test(u)) || [null, (() => { try { return new URL(u).hostname.replace('www.', ''); } catch { return u; } })()])[1];
function rosterItem(p) {
  const face = p.photo ? `<img class="rp-photo" src="${esc(proxied(p.photo))}" alt="" loading="lazy">` : `<span class="rp-photo ph">${esc((p.handle || '?').slice(0, 2).toUpperCase())}</span>`;
  return `<details class="rp${p.nationality === 'SA' ? ' sa' : ''}"><summary>${face}<span class="rp-name">${esc(p.handle)}</span>${p.nationality ? flag(p.nationality) : ''}<span class="rp-caret">⌄</span></summary>
    <div class="rp-body">${p.photo ? `<img class="rp-big" src="${esc(proxied(p.photo))}" alt="">` : `<span class="rp-big ph">${esc((p.handle || '?').slice(0, 2).toUpperCase())}</span>`}
      <div class="rp-info"><b>${esc(p.handle)}</b>${p.name ? `<small>${esc(p.name)}</small>` : ''}
        ${p.nationality ? `<div class="rp-nat">${flag(p.nationality)} <span>${esc(countryName(p.nationality))}</span></div>` : ''}
        ${(p.links || []).length ? `<div class="rp-social">${p.links.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(socialLabel(u))}</a>`).join('')}</div>` : ''}
        ${p.id ? `<a class="btn small" href="#/player/${esc(p.id)}">${L('صفحة اللاعب ←', 'Player page →')}</a>` : ''}</div></div></details>`;
}
const countryName = cc => { try { return new Intl.DisplayNames([S.lang === 'ar' ? 'ar' : 'en'], { type: 'region' }).of(cc.toUpperCase()); } catch { return cc; } };

// battle royale lobby card: Saudi team rank / points / kills, per-game placements, lobby top 3
function lobbyCard(l, { showTour = true } = {}) {
  const when = l.status === 'live' ? `<span class="pill live">● ${L('مباشر', 'LIVE')} · ${l.played}/${l.games}</span>`
    : l.status === 'done' ? `<span class="pill">${L('انتهت', 'Final')}</span>` : `<span class="pill upcoming num">${relDay(l.at)} ${hhmm(l.at)}</span>`;
  const chip = g => !g ? `<i class="brg na">–</i>` : `<i class="brg ${g.p === 1 ? 'win' : g.p <= 3 ? 'top' : g.p <= 8 ? 'mid' : ''}" title="${L('المركز', 'Place')} ${g.p} · ${g.k} ${L('قتلة', 'kills')}">${g.p}</i>`;
  const side = x => `<div class="br-side">
      <div class="br-team">${logo(x.logo, x.name, 52)}<div><b>${esc(x.name)}</b><small>${l.status === 'upcoming' ? L('في اللوبي', 'In the lobby') : L('الترتيب في اللوبي', 'Lobby rank')}</small></div></div>
      ${l.status === 'upcoming' ? '' : `<div class="br-stats"><div class="br-rank ${x.rank === 1 ? 'win' : x.rank <= 3 ? 'top' : ''}"><b class="num">#${x.rank}</b><small>${L('من', 'of')} <span class="num">${l.teams}</span></small></div>
        <div class="br-num"><b class="num">${x.points}</b><small>${L('نقطة', 'pts')}</small></div><div class="br-num"><b class="num">${x.kills}</b><small>${L('قتلة', 'kills')}</small></div></div>
      <div class="br-games">${(x.games || []).map(chip).join('')}</div>`}</div>`;
  const top = l.status === 'upcoming' ? '' : `<div class="br-top">${(l.top || []).map((x, i) => `<span class="${(l.saudi || []).some(s => s.name === x.name) ? 'me' : ''}"><em class="num">${i + 1}</em>${logo(x.logo, x.name, 22)}${esc(x.name)} <b class="num">${x.points}</b></span>`).join('')}</div>`;
  return `<div class="card brcard">
    <div class="br-head">${showTour && l.tournament?.logo ? `<img class="up-tlogo" src="${esc(proxied(l.tournament.logo))}" alt="">` : ''}
      <div class="br-title">${showTour && l.tournament ? `<a href="#/tournament/${l.tournament.id}">${esc(l.tournament.name)}</a>` : ''}<span>${esc(l.title)} · <span class="num">${l.games}</span> ${L('جولات', 'games')} · <span class="num">${l.teams}</span> ${L('فريق', 'teams')}</span></div>
      ${gameIcon(l.game, 'up-gicon') || `<span class="up-gshort">${esc(S.games[l.game]?.short || '')}</span>`}${when}</div>
    ${(l.saudi || []).map(side).join('')}${top}
    ${l.url ? `<a class="br-src" href="${esc(l.url)}" target="_blank" rel="noopener">Liquipedia ↗</a>` : ''}</div>`;
}
const lobbyGrid = (list, o) => `<div class="brgrid">${list.map(l => lobbyCard(l, o)).join('')}</div>`;

PAGES.tournament = async id => {
  const { tournament: t, clubs, matches, lobbies = [] } = await api('/api/tournaments/' + id);
  const tab = S.ttab === 'br' && !lobbies.length ? 'clubs' : S.ttab || (lobbies.length && !matches.length ? 'br' : 'clubs');
  const saudi = new Set(clubs.map(c => c.id));
  const body = {
    clubs: clubs.length ? `<div class="tclubs">${clubs.map(c => `<div class="card tclub">
        <a class="tclub-head" href="#/club/${c.id}">${logo(c.logo, c.name, 56)}<div><h3>${esc(S.lang === 'ar' && c.ar ? c.ar : c.name)}</h3>
        ${c.placement ? `<span class="pill ${+c.placement <= 3 ? 'gold' : 'upcoming'}">${L('المركز', 'Place')} <span class="num">${esc(c.placement)}</span></span>` : `<span class="pill upcoming">${L('مشارك', 'Competing')}</span>`}</div></a>
        ${c.roster.length ? `${c.lineup ? '' : `<div class="muted" style="font-size:12px">${L('التشكيلة الحالية للنادي — تشكيلة البطولة غير منشورة', 'Current club roster — event lineup not published')}</div>`}<div class="troster">${c.roster.map(rosterItem).join('')}</div>` : `<div class="muted" style="font-size:13px">${L('التشكيلة غير معلنة بعد', 'Roster not announced yet')}</div>`}
      </div>`).join('')}</div>` : empty(L('لا توجد أندية سعودية مسجلة بعد', 'No Saudi clubs recorded yet')),
    matches: matches.length ? `<div class="card mlist">${matches.map(m => matchRow(m, { showDay: true })).join('')}</div>` : empty(L('لم تُجدول مباريات بعد', 'No matches scheduled yet')),
    br: lobbyGrid(lobbies, { showTour: false }),
    standings: t.standings.length ? `<div class="card" style="overflow-x:auto"><table class="standings"><thead><tr><th>#</th><th>${L('الفريق', 'Team')}</th><th>${L('النقاط', 'Points')}</th><th>${L('القتلات', 'Kills')}</th></tr></thead><tbody>
        ${t.standings.map(r => `<tr class="${r.club_id && saudi.has(r.club_id) ? 'saudi' : ''}"><td class="num">${esc(r.rank ?? '')}</td><td>${esc(r.name)}</td><td class="num">${esc(r.points ?? '')}</td><td class="num">${esc(r.kills ?? '')}</td></tr>`).join('')}</tbody></table></div>`
      : empty(L('لا يوجد ترتيب منشور', 'No standings published')),
    details: `<div class="card pad"><div class="form-grid">
        ${[[L('اللعبة', 'Game'), S.games[t.game]?.[S.lang === 'ar' ? 'ar' : 'name'] || t.game], [L('المستوى', 'Tier'), t.tier], [L('التاريخ', 'Dates'), range(t.start_date, t.end_date)], [L('المكان', 'Venue'), t.venue], [L('الجوائز', 'Prize pool'), t.prize], [L('النظام', 'Format'), t.format], [L('المصدر', 'Source'), sourceName(t.source)]]
          .filter(x => x[1]).map(([k, v]) => `<div style="margin-bottom:12px"><div class="muted" style="font-size:13px">${k}</div><b>${esc(v)}</b></div>`).join('')}</div>
        ${t.description ? `<p style="white-space:pre-line">${esc(t.description)}</p>` : ''}
        <div class="links">${t.stream ? `<a href="${esc(t.stream)}" target="_blank" rel="noopener">▶ ${L('البث', 'Stream')}</a>` : ''}${t.source_url ? `<a href="${esc(t.source_url)}" target="_blank" rel="noopener">${esc(sourceName(t.source))} ↗</a>` : ''}</div></div>`,
  };
  return `<div class="thero">${coverOf(t) ? `<img class="bg" src="${esc(proxied(coverOf(t)))}" alt="">` : ''}<div style="width:100%">
      <div class="row between wrap">${pill(t.status, TSTATUS)}${game(t.game)}</div>
      <div class="row" style="margin-top:14px;gap:14px">${logo(t.logo, t.name, 64)}<h1>${esc(S.lang === 'ar' && t.ar ? t.ar : t.name)}</h1></div>
      <div class="facts"><span class="num">📅 ${range(t.start_date, t.end_date)}</span>${t.venue ? `<span>📍 ${esc(t.venue)}</span>` : ''}${t.prize ? `<span>🏆 ${esc(t.prize)}</span>` : ''}</div></div></div>
    <div class="tabs">${[['clubs', 'الأندية السعودية', 'Saudi clubs'], ...(lobbies.length ? [['br', 'باتل رويال', 'Battle royale']] : []), ...(matches.length || !lobbies.length ? [['matches', 'المباريات', 'Matches']] : []), ['standings', 'الترتيب', 'Standings'], ['details', 'التفاصيل', 'Details']]
      .map(([k, a, e]) => `<button class="tab ${tab === k ? 'on' : ''}" data-act="ttab" data-v="${k}">${L(a, e)}</button>`).join('')}
      ${canEdit() ? `<button class="tab" data-act="edit" data-kind="tournaments" data-id="${t.id}">✎ ${L('تعديل', 'Edit')}</button>` : ''}</div>
    ${body[tab]}${footNote()}`;
};
PAGES.tournament.live = true;

const CSTATE = { active: ['شغال', 'Active'], unknown: ['غير معروف', 'Unknown'], inactive: ['متوقف', 'Inactive'] };
PAGES.clubs = async () => {
  const { clubs } = await api('/api/clubs');
  S.clubsCache = { clubs };
  const q = (S.cq || '').toLowerCase(), st = S.cst || 'all';
  const list = clubs.filter(c => (!q || c.name.toLowerCase().includes(q) || (c.ar || '').includes(q)) && (st === 'all' || (st === 'live' ? c.live : c.state === st)));
  const n = k => clubs.filter(c => (k === 'live' ? c.live : c.state === k)).length;
  return `<div class="page-head"><div><h1>${L('الأندية السعودية', 'Saudi clubs')}</h1><div class="sub">${clubs.length} ${L('نادٍ', 'clubs')}</div></div>
      <input style="max-width:280px" id="cq" type="search" value="${esc(S.cq || '')}" placeholder="${L('ابحث عن نادٍ', 'Find a club')}"></div>
    <div class="tabs">${[['all', 'الكل', 'All', clubs.length], ['live', 'يلعب الآن', 'Playing now', n('live')], ['active', 'شغال', 'Active', n('active')], ['unknown', 'غير معروف', 'Unknown', n('unknown')], ['inactive', 'متوقف', 'Inactive', n('inactive')]]
      .map(([k, a, e, c]) => `<button class="tab ${st === k ? 'on' : ''}" data-act="cst" data-v="${k}">${L(a, e)} <span class="num" style="opacity:.6">${c}</span></button>`).join('')}</div>
    ${list.length ? `<div class="rail">${list.map(clubCard).join('')}</div>` : empty(L('لا توجد أندية هنا', 'No clubs here'))}${footNote()}`;
};
function clubCard(c) {
  const stt = c.live ? pill('live') : `<span class="cstate ${c.state}">${esc(L(...(CSTATE[c.state] || CSTATE.unknown)))}</span>`;
  return `<a class="card ccard" href="#/club/${c.id}">${crest(c.logo, c.name, 84)}<h3>${esc(S.lang === 'ar' && c.ar ? c.ar : c.name)}</h3>${stt}</a>`;
}

PAGES.club = async id => {
  const { club: c, players, matches, tournaments, achievements, lobbies = [] } = await api('/api/clubs/' + id);
  const tab = S.ctab || 'players';
  const live = matches.filter(m => m.status === 'live'), up = matches.filter(m => m.status === 'upcoming').reverse(), done = matches.filter(m => m.status === 'done');
  const titles = achievements.filter(a => /^1/.test(a.placement));
  const games = [...new Set(players.map(p => p.game).filter(Boolean))];
  const pg = S.cpg || '', pn = S.cpn || 'all';
  const plist = players.filter(p => (!pg || p.game === pg) && (pn === 'all' || (pn === 'sa' ? p.nationality === 'SA' : p.nationality !== 'SA')));
  const socials = l => parseLinks(l).map(u => `<a class="soc" href="${esc(u)}" target="_blank" rel="noopener" aria-label="${esc(host(u))}">${socIcon(u)}</a>`).join('');
  // player tile: same size with or without a photo; without one, a game-coloured card with initials and the club crest
  const pcard = p => { const g = S.games[p.game] || {};
    return `<a class="ptile" href="#/player/${p.id}" style="--gc:${g.color || '#7c3aed'}">
      <div class="pt-ph"><div class="pt-fb"><span class="pt-ini">${esc((p.handle || '?').slice(0, 2).toUpperCase())}</span><span class="pt-crest">${crest(c.logo, c.name, 34)}</span></div>
        ${p.photo ? `<img src="${esc(proxied(p.photo))}" alt="" loading="lazy">` : ''}
        ${p.role ? `<span class="pt-role">${esc(p.role)}</span>` : ''}</div>
      <div class="pt-info"><div class="pt-name">${flag(p.nationality)}<b>${esc(p.handle)}</b></div>${p.name ? `<small>${esc(p.name)}</small>` : ''}
        ${parseLinks(p.links).length ? `<div class="socs">${socials(p.links)}</div>` : ''}</div></a>`; };
  // grouped by game, each with its icon and player count
  const byGame = Object.entries(Object.groupBy(plist, p => p.game || 'other')).sort((a, b) => b[1].length - a[1].length);
  const pgroups = byGame.map(([gid, list]) => `<section class="pgroup"><div class="pg-head">${gameIcon(gid, 'pg-icon')}<h3>${esc(S.games[gid]?.[S.lang === 'ar' ? 'ar' : 'name'] || L('أخرى', 'Other'))}</h3><span class="num">${list.length}</span></div>
      <div class="ptgrid">${list.sort((a, b) => (b.nationality === 'SA') - (a.nationality === 'SA') || (!!b.photo - !!a.photo)).map(pcard).join('')}</div></section>`).join('');
  const tsec = (title, list) => list.length ? `<h2>${title}</h2><div class="card">${list.map(t => `<a class="prow" href="#/tournament/${t.id}">${logo(t.logo, t.name, 44)}<div class="who"><b>${esc(t.name)}</b><span class="muted num" style="font-size:13px">${range(t.start_date, t.end_date)}${t.prize ? ` · ${esc(t.prize)}` : ''}</span></div>${game(t.game)}${t.placement ? `<span class="pill ${parseInt(t.placement) <= 3 ? 'gold' : 'upcoming'} num">#${esc(t.placement)}</span>` : ''}</a>`).join('')}</div>` : '';
  const body = {
    players: `<div class="filters"><select id="cpn"><option value="all">${L('كل اللاعبين', 'All players')}</option><option value="sa" ${pn === 'sa' ? 'selected' : ''}>${L('السعوديون', 'Saudi')}</option><option value="int" ${pn === 'int' ? 'selected' : ''}>${L('غير السعوديين', 'Non-Saudi')}</option></select>
      <select id="cpg"><option value="">${L('كل الألعاب', 'All games')}</option>${games.map(g => `<option value="${g}" ${g === pg ? 'selected' : ''}>${esc(S.games[g]?.[S.lang === 'ar' ? 'ar' : 'name'] || g)}</option>`).join('')}</select></div>
      ${plist.length ? pgroups : empty(L('لا يوجد لاعبون', 'No players'))}`,
    matches: [live.length && `<h2>${L('مباشر الآن', 'Live now')}</h2><div class="heroes">${live.map(hero).join('')}</div>`,
      `<h2>${L('القادمة', 'Upcoming')}</h2>` + (up.length ? `<div class="card mlist">${up.map(m => matchRow(m, { showDay: true })).join('')}</div>` : empty(L('لا توجد مباريات قادمة', 'No upcoming matches'))),
      `<h2>${L('المنتهية', 'Results')}</h2>` + (done.length ? `<div class="card mlist">${done.slice(0, 40).map(m => matchRow(m, { showDay: true })).join('')}</div>` : empty(L('لا توجد نتائج', 'No results')))].filter(Boolean).join(''),
    br: lobbyGrid(lobbies),
    tournaments: (tsec(L('الجارية', 'Ongoing'), tournaments.filter(t => t.status === 'live')) + tsec(L('القادمة', 'Upcoming'), tournaments.filter(t => t.status === 'upcoming')) + tsec(L('المنتهية', 'Finished'), tournaments.filter(t => t.status === 'done'))) || empty(L('لا توجد بطولات مسجلة', 'No tournaments recorded')),
    cabinet: achievements.length ? `<div class="cabinet">${(S.callT ? achievements : achievements.slice(0, 8)).map(a => { const n = parseInt(a.placement, 10);
        return `<a class="trophy p${n <= 3 ? n : 'x'}" href="${a.tournament_id ? `#/tournament/${a.tournament_id}` : '#/achievements'}">${a.t_logo ? logo(a.t_logo, a.title, 54) : trophyIcon(n)}<b>${esc(L(['', 'المركز الأول', 'المركز الثاني', 'المركز الثالث', 'المركز الرابع'][n] || a.placement, '#' + a.placement))}</b><span>${esc(a.title)}</span><small class="num">${shortDate(a.date)}${a.prize ? ` · ${esc(a.prize)}` : ''}</small></a>`; }).join('')}</div>
      ${achievements.length > 8 && !S.callT ? `<div style="text-align:center;margin-top:16px"><button class="btn ghost" data-act="callT">${L('عرض كل الألقاب', 'Show all')} (${achievements.length})</button></div>` : ''}` : empty(L('لا توجد ألقاب مسجلة بعد', 'No titles recorded yet')),
  };
  const stt = live.length ? pill('live') : `<span class="cstate ${c.status && c.status !== 'auto' ? c.status : up.length || done.length ? 'active' : 'unknown'}">${esc(L(...(CSTATE[c.status && c.status !== 'auto' ? c.status : up.length || done.length ? 'active' : 'unknown'])))}</span>`;
  return `<section class="cover">${RAYS}<div class="cover-in">${crest(c.logo, c.name, 140)}<div style="flex:1;min-width:240px"><h1>${esc(S.lang === 'ar' && c.ar ? c.ar : c.name)}</h1><div class="row wrap" style="gap:10px;margin-top:6px">${S.lang === 'ar' && c.ar ? `<span class="muted">${esc(c.name)}</span>` : ''}${stt}</div></div>
      <div class="row wrap" style="gap:8px">${c.links.slice(0, 6).map(u => `<a class="soc big" href="${esc(u)}" target="_blank" rel="noopener" aria-label="${esc(host(u))}">${socIcon(u)}</a>`).join('')}${canEdit() ? `<button class="btn ghost small" data-act="edit" data-kind="clubs" data-id="${c.id}">✎ ${L('تعديل', 'Edit')}</button>` : ''}</div></div></section>
    <div class="kpis"><div class="card kpi"><b>${titles.length}</b><span>${L('ألقاب', 'Titles')}</span></div><div class="card kpi"><b>${live.length + up.length}</b><span>${L('مباريات قادمة ومباشرة', 'Live & upcoming')}</span></div>
      <div class="card kpi"><b>${tournaments.filter(t => t.status !== 'done').length}</b><span>${L('بطولات جارية وقادمة', 'Ongoing & upcoming events')}</span></div><div class="card kpi"><b>${players.length}</b><span>${L('لاعب', 'Players')}</span></div></div>
    <div class="tabs">${[['players', 'اللاعبون', 'Players'], ['matches', 'المباريات', 'Matches'], ...(lobbies.length ? [['br', 'باتل رويال', 'Battle royale']] : []), ['tournaments', 'البطولات', 'Tournaments'], ['cabinet', 'خزانة الألقاب', 'Trophy cabinet']]
      .map(([k, a, e]) => `<button class="tab ${tab === k ? 'on' : ''}" data-act="ctab" data-v="${k}">${L(a, e)}</button>`).join('')}</div>
    ${body[tab]}${footNote()}`;
};
PAGES.club.live = true;
const parseLinks = l => { try { return Array.isArray(l) ? l : JSON.parse(l || '[]'); } catch { return []; } };
const host = u => { try { return new URL(u).hostname.replace('www.', ''); } catch { return ''; } };
function socIcon(u) {
  const h = host(u);
  const P = { 'x.com': 'M4 4l16 16M20 4L4 20', 'twitter.com': 'M4 4l16 16M20 4L4 20', 'instagram.com': 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zm5 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm5.5-1.5h.01',
    'twitch.tv': 'M4 3h16v11l-5 5h-4l-3 3H6v-3H4zm6 4v5m5-5v5', 'youtube.com': 'M3 8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zm7 1v6l5-3z', 'tiktok.com': 'M14 3v11a4 4 0 1 1-4-4m4-7c0 3 2 5 5 5', 'liquipedia.net': 'M5 4h4v12h8v4H5z', 'kick.com': 'M5 4h4v5l4-5h5l-5 7 5 9h-5l-4-6v6H5z' };
  const d = Object.entries(P).find(([k]) => h.endsWith(k))?.[1] || 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1m2 5a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1';
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
}
const trophyIcon = n => `<svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="${['', '#f5b83d', '#c9cde0', '#e09a5c'][n] || '#8f85c9'}" stroke-width="1.6" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/></svg>`;

function playerRow(p) {
  return `<a class="prow" href="#/player/${p.id}">${avatar(p, 48)}<div class="who"><b>${flag(p.nationality)} ${esc(p.handle)}</b><span class="muted" style="font-size:13px">${esc([S.lang === 'ar' && p.ar ? p.ar : p.name, p.role].filter(Boolean).join(' · '))}</span></div>
    ${p.club_name ? `<span class="row" style="gap:8px">${logo(p.club_logo, p.club_name, 24)}<span class="muted" style="font-size:13px">${esc(p.club_name)}</span></span>` : ''}</a>`;
}
function achRow(a) {
  const n = parseInt(a.placement, 10);
  return `<div class="ach"><div class="medal ${n === 1 ? 'p1' : n === 2 ? 'p2' : n === 3 ? 'p3' : 'px'}">${esc(a.placement || '—')}</div>
    <div style="flex:1;min-width:0"><b>${a.tournament_id ? `<a href="#/tournament/${a.tournament_id}">${esc(a.title)}</a>` : esc(a.title)}</b>
      <div class="row wrap muted" style="font-size:13px;margin-top:4px">${game(a.game)}<span class="num">${shortDate(a.date)}</span>${a.club_name ? `<a href="#/club/${a.club_id}">${esc(S.lang === 'ar' && a.club_ar ? a.club_ar : a.club_name)}</a>` : ''}${a.player_handle ? `<a href="#/player/${a.player_id}">${esc(a.player_handle)}</a>` : ''}</div></div>
    ${a.prize ? `<span class="pill gold num">${esc(a.prize)}</span>` : ''}</div>`;
}

PAGES.players = async () => {
  const { players } = await api('/api/players');
  const q = (S.pq || '').toLowerCase(), g = S.pg || '', nat = S.pnat || 'sa', club = S.pclub || '';
  const inClub = players.filter(p => !club || p.club_id === club);
  const list = inClub.filter(p => (!q || `${p.handle} ${p.name} ${p.ar} ${p.club_name}`.toLowerCase().includes(q)) && (!g || p.game === g) && (nat === 'all' || (nat === 'sa' ? p.nationality === 'SA' : p.nationality !== 'SA')));
  const clubs = [...new Map(players.filter(p => p.club_id).map(p => [p.club_id, { id: p.club_id, name: S.lang === 'ar' && p.club_ar ? p.club_ar : p.club_name }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const games = [...new Set(inClub.map(p => p.game).filter(Boolean))];
  const stars = list.filter(p => p.photo).slice(0, 3);
  const row = p => `<a class="plrow" href="#/player/${p.id}">${avatar(p, 56)}<div class="who"><div class="row" style="gap:8px">${flag(p.nationality)}<b>${esc(p.handle)}</b></div><small>${esc(p.name || '')}</small></div>
    <span class="clubcell">${p.club_id ? `${logo(p.club_logo, p.club_name, 30)}<span>${esc(S.lang === 'ar' && p.club_ar ? p.club_ar : p.club_name)}</span>` : ''}</span>
    <span class="gamecell">${esc(S.games[p.game]?.short || '')}</span><span class="socs">${parseLinks(p.links).filter(u => !host(u).includes('liquipedia')).slice(0, 3).map(u => `<span class="soc">${socIcon(u)}</span>`).join('')}</span></a>`;
  return `<div class="page-head"><div><h1>${L('اللاعبون', 'Players')}</h1><div class="sub">${list.length} ${L('لاعب', 'players')}</div></div><input id="pq" type="search" style="max-width:280px" value="${esc(S.pq || '')}" placeholder="${L('ابحث عن لاعب', 'Find a player')}"></div>
    ${stars.length ? `<div class="stars">${stars.map(p => `<a class="star" href="#/player/${p.id}"><img src="${esc(proxied(p.photo))}" alt="" loading="lazy"><div class="cap"><div class="row" style="gap:10px">${flag(p.nationality)}<b>${esc(p.handle)}</b><span class="star-club">${logo(p.club_logo, p.club_name, 64)}</span></div><small>${esc(S.games[p.game]?.[S.lang === 'ar' ? 'ar' : 'name'] || '')}</small></div></a>`).join('')}</div>` : ''}
    <div class="filters">
      <select id="pnat"><option value="sa" ${nat === 'sa' ? 'selected' : ''}>${L('اللاعبون السعوديون', 'Saudi players')}</option><option value="int" ${nat === 'int' ? 'selected' : ''}>${L('اللاعبون غير السعوديين', 'Non-Saudi players')}</option><option value="all" ${nat === 'all' ? 'selected' : ''}>${L('كل لاعبي الأندية', 'All club players')}</option></select>
      <select id="pclub"><option value="">${L('كل الأندية', 'All clubs')}</option>${clubs.map(c => `<option value="${c.id}" ${c.id === club ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <select id="pg"><option value="">${L('كل الألعاب', 'All games')}</option>${games.map(x => `<option value="${x}" ${x === g ? 'selected' : ''}>${esc(S.games[x]?.[S.lang === 'ar' ? 'ar' : 'name'] || x)}</option>`).join('')}</select>
    </div>
    ${list.length ? `<div class="card plist">${list.slice(0, 400).map(row).join('')}</div>` : empty(L('لا يوجد لاعبون مطابقون', 'No matching players'))}${footNote()}`;
};


// start.gg: a fighter's upcoming matches and events, and recent results with placement
function startggBlock(p, sg) {
  if (!p.startgg && !sg) return '';
  if (!sg) return `<h2>start.gg</h2>${empty(L('مربوط بحسابه في start.gg — تظهر بياناته بعد أول تحديث', 'Linked to start.gg — data appears after the next update'))}`;
  const ord = n => S.lang === 'ar' ? `المركز ${n}` : `${n}${[, 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'}`;
  const sets = (sg.sets || []).map(x => `<a class="sg-row" href="${esc(x.url)}" target="_blank" rel="noopener">${x.live ? `<span class="pill live">${L('مباشر', 'LIVE')}</span>` : `<span class="num sg-when">${x.at ? fmt(x.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : L('قريباً', 'Soon')}</span>`}
      <div class="sg-main"><b>${esc(x.sides.join(L(' ضد ', ' vs ')))}</b><small>${esc([x.tournament, x.event, x.round].filter(Boolean).join(' · '))}</small></div></a>`).join('');
  const up = (sg.upcoming || []).map(t => `<a class="sg-row" href="${esc(t.url)}" target="_blank" rel="noopener">${t.logo ? `<img class="sg-logo" src="${esc(proxied(t.logo))}" alt="">` : '<span class="sg-logo"></span>'}
      <div class="sg-main"><b>${esc(t.name)}</b><small><span class="num">${shortDate(t.start)}</span>${t.city ? ' · ' + esc(t.city) : ''}${t.country ? ' ' + flag(t.country) : ''}</small></div></a>`).join('');
  const res = (sg.results || []).map(r => `<a class="sg-row" href="${esc(r.url)}" target="_blank" rel="noopener"><span class="sg-place num ${r.place <= 3 ? 'top' : ''}">${esc(String(r.place))}</span>
      ${r.logo ? `<img class="sg-logo" src="${esc(proxied(r.logo))}" alt="">` : ''}<div class="sg-main"><b>${esc(r.tournament)}</b><small>${esc(r.event)} · <span class="num">${shortDate(r.date)}</span>${r.entrants ? ` · ${L('من', 'of')} <span class="num">${r.entrants}</span>` : ''}</small></div><span class="sg-ord">${esc(ord(r.place))}</span></a>`).join('');
  return `<h2 class="row" style="gap:10px">start.gg <a class="pill" href="https://www.start.gg/${esc(sg.slug)}" target="_blank" rel="noopener">${L('الملف', 'Profile')} ↗</a></h2>
    <div class="sg-grid">
      <div class="card sg-card"><h3>${L('مبارياته الجاية', 'Upcoming matches')}</h3>${sets || `<div class="muted">${L('لا توجد مباريات مجدولة', 'No matches scheduled')}</div>`}</div>
      <div class="card sg-card"><h3>${L('بطولاته الجاية', 'Upcoming tournaments')}</h3>${up || `<div class="muted">${L('غير مسجل في بطولات قادمة', 'Not registered for upcoming events')}</div>`}</div>
      <div class="card sg-card wide"><h3>${L('نتائجه الأخيرة', 'Recent results')}</h3>${res || `<div class="muted">${L('لا توجد نتائج', 'No results yet')}</div>`}</div>
    </div>`;
}
PAGES.player = async id => {
  const { player: p, achievements, matches, startgg: sg } = await api('/api/players/' + id);
  return `<div class="chead">${avatar(p, 120)}<div style="flex:1"><h1>${flag(p.nationality)} ${esc(p.handle)}</h1><div class="muted">${esc([S.lang === 'ar' && p.ar ? p.ar : p.name, p.role].filter(Boolean).join(' · '))}</div>
      <div class="row wrap" style="margin-top:10px">${game(p.game)}${p.club_id ? `<a class="pill upcoming" href="#/club/${p.club_id}">${esc(p.club_name)}</a>` : p.team ? `<span class="pill">${esc(p.team)}</span>` : ''}</div>
      <div class="rp-social" style="margin-top:12px">${p.links.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(socialLabel(u))}</a>`).join('')}</div></div>
      ${canEdit() ? `<button class="btn ghost small" data-act="edit" data-kind="players" data-id="${p.id}">✎ ${L('تعديل', 'Edit')}</button>` : ''}</div>
    ${startggBlock(p, sg)}
    <h2>${L('الإنجازات', 'Achievements')}</h2>${achievements.length ? `<div class="card">${achievements.map(achRow).join('')}</div>` : empty(L('لا توجد إنجازات فردية مسجلة', 'No individual achievements recorded'))}
    <h2>${L('مباريات الفريق', 'Team matches')}</h2>${matches.length ? `<div class="card mlist">${matches.map(m => matchRow(m, { showDay: true })).join('')}</div>` : empty(L('لا توجد مباريات حديثة', 'No recent matches'))}${footNote()}`;
};

const MEDAL = { 1: ['المركز الأول', '1st', '#f5b83d'], 2: ['المركز الثاني', '2nd', '#c9cde0'], 3: ['المركز الثالث', '3rd', '#e09a5c'], 4: ['المركز الرابع', '4th', '#8f85c9'] };
function rosterDots(a, size = 36) {
  return `<div class="dots-row">${(a.roster || []).slice(0, 5).map(r => r.photo ? `<img class="pphoto" style="--s:${size}px" src="${esc(proxied(r.photo))}" alt="${esc(r.handle)}" title="${esc(r.handle)}" loading="lazy" data-init="${esc(r.handle.slice(0, 2))}">` : `<span class="pphoto ph" style="--s:${size}px" title="${esc(r.handle)}">${esc(r.handle.slice(0, 2).toUpperCase())}</span>`).join('')}</div>`;
}
function achCard(a, i) {
  const n = parseInt(a.placement, 10), md = MEDAL[n] || ['#' + a.placement, '#' + a.placement, '#8f85c9'];
  return `<a class="acard" style="--mc:${md[2]};animation-delay:${Math.min(i, 12) * 40}ms" href="${a.tournament_id ? `#/tournament/${a.tournament_id}` : '#/achievements'}">
    <span class="bgnum num">${esc(String(n || ''))}</span>
    <div class="row between"><span class="tlogo">${a.t_logo ? logo(a.t_logo, a.title, 56) : trophyIcon(n)}</span><span class="medal-pill">${trophyIcon(n).replace('width="48" height="48"', 'width="16" height="16"')} ${esc(L(md[0], md[1]))}</span></div>
    <h3>${esc(a.title)}</h3><small>${game(a.game)} <span class="num">${shortDate(a.date)}</span>${a.prize ? ` · <span class="num">${esc(a.prize)}</span>` : ''}</small>
    <div class="afoot">${a.club_id ? `<span class="row" style="gap:10px">${logo(a.club_logo, a.club_name, 40)}<b>${esc(S.lang === 'ar' && a.club_ar ? a.club_ar : a.club_name)}</b></span>` : `<b>${esc(a.player_handle || '')}</b>`}${rosterDots(a)}</div></a>`;
}
PAGES.achievements = async () => {
  const year = S.ay || String(new Date().getFullYear()), view = S.aview || 'cards';
  const { achievements } = await api('/api/achievements?year=' + year);
  const years = Array.from({ length: 4 }, (_, i) => String(new Date().getFullYear() - i));
  const cnt = p => achievements.filter(a => parseInt(a.placement, 10) === p).length;
  const timeline = `<div class="tline">${achievements.map((a, i) => { const n = parseInt(a.placement, 10), md = MEDAL[n] || ['', '', '#8f85c9'];
    return `<div class="tl-row" style="--mc:${md[2]}"><div class="tl-date num">${shortDate(a.date)}</div><div class="tl-dot"><i></i></div>
      <a class="tl-card" href="${a.tournament_id ? `#/tournament/${a.tournament_id}` : '#/achievements'}">${logo(a.club_logo, a.club_name, 52)}<div style="flex:1;min-width:0"><small style="color:var(--mc);font-weight:700">${esc(L(md[0] || '#' + a.placement, md[1] || '#' + a.placement))} · ${esc(S.games[a.game]?.short || '')}</small><b>${esc(a.title)}</b></div>${rosterDots(a, 38)}${a.t_logo ? logo(a.t_logo, a.title, 48) : ''}</a></div>`; }).join('')}</div>`;
  return `<div class="page-head"><div><h1>${L('سجل الإنجازات', 'Achievements')}</h1><div class="sub">${L('كل لقب ومنصة تتويج لنادٍ أو لاعب سعودي', 'Every title and podium by Saudi clubs and players')}</div></div>
      <div class="row wrap"><div class="seg">${years.map(y => `<button class="${y === year ? 'on' : ''}" data-act="ay" data-v="${y}"><span class="num">${y}</span></button>`).join('')}</div>
      <div class="seg">${[['cards', 'بطاقات', 'Cards'], ['timeline', 'خط زمني', 'Timeline']].map(([k, a, e]) => `<button class="${view === k ? 'on' : ''}" data-act="aview" data-v="${k}">${L(a, e)}</button>`).join('')}</div>
      ${canEdit() ? `<button class="btn ghost small" data-act="edit" data-kind="achievements">＋ ${L('إضافة', 'Add')}</button>` : ''}</div></div>
    <div class="kpis"><div class="card kpi" style="--c:#f5b83d"><b style="color:#f5b83d">${cnt(1)}</b><span>${L('ألقاب', 'Titles')}</span></div><div class="card kpi"><b style="color:#c9cde0">${cnt(2)}</b><span>${L('وصافة', 'Runner-up')}</span></div>
      <div class="card kpi"><b style="color:#e09a5c">${cnt(3)}</b><span>${L('مركز ثالث', 'Third')}</span></div><div class="card kpi"><b style="color:var(--mint)">${new Set(achievements.map(a => a.club_id).filter(Boolean)).size}</b><span>${L('نادٍ على المنصة', 'Clubs on the podium')}</span></div></div>
    ${!achievements.length ? empty(L('لا توجد إنجازات مسجلة لهذا العام', 'No achievements recorded for this year')) : view === 'timeline' ? timeline : `<div class="agrid">${achievements.map(achCard).join('')}</div>`}${footNote()}`;
};

// ---------------------------------------------------------------- office screen (TV at the HQ)
const OFF = { data: null, slide: 0, t0: 0 };
function officeSlides(d) {
  const fresh = d.titles.filter(a => Date.now() - Date.parse(a.date + 'T23:59:00+03:00') < 3 * 864e5);
  const slides = [{ k: 'main', ms: 25000 }];
  if (d.recent.length) slides.push({ k: 'results', ms: 15000 });
  for (const a of fresh.slice(0, 2)) slides.push({ k: 'congrats', a, ms: 12000 });
  return slides;
}
function officeSide(x, size) {
  const vh = `${(size / 10.8).toFixed(2)}vh`; // designed for 1080p, scales with the screen
  if (x.solo && !x.logo && x.flag) return `<img class="ologo" style="height:${vh};border-radius:1vh" src="/img?u=${encodeURIComponent(`https://flagcdn.com/w320/${x.flag}.png`)}" alt="">`;
  return x.logo ? `<img class="ologo" style="height:${vh}" src="${esc(proxied(x.logo))}" alt="">` : `<span class="ophl" style="--s:${vh}">${esc((x.name || '?').slice(0, 2).toUpperCase())}</span>`;
}
function officeMain(d) {
  const m = d.live[0] || d.upcoming[0];
  const others = d.live.slice(1, 3);
  const mainCard = !m ? `<div class="ohero center"><div style="font-size:44px;font-weight:800">${L('لا توجد مباريات مباشرة الآن', 'No live matches right now')}</div></div>` : `<div class="ohero">${RAYS}
    <div class="row between" style="position:relative"><span class="obadge ${m.status === 'live' ? 'live' : ''}">${m.status === 'live' ? '● ' + L('مباشر', 'LIVE') : L('المباراة القادمة', 'NEXT')}</span><span class="ometa row" style="gap:1.2vh">${m.tournament?.logo ? `<img src="${esc(proxied(m.tournament.logo))}" alt="" style="height:4.5vh">` : ''}<span>${esc([m.tournament?.name, m.stage].filter(Boolean).join(' · '))}</span>${S.gameIcons?.[m.game] ? `<img src="${esc(S.gameIcons[m.game])}" alt="" style="height:3.5vh">` : `<span>${esc(S.games[m.game]?.name || '')}</span>`}</span></div>
    <div class="ovs"><div class="oteam">${officeSide(m.a, 220)}<b>${esc(teamName(m.a))}</b></div>
      <div class="oscore num">${m.status === 'upcoming' ? `<span style="font-size:140px">${hhmm(m.at)}</span>` : `<span class="${(m.a.score ?? 0) < (m.b.score ?? 0) ? 'lose' : ''}">${m.a.score ?? 0}</span><i>:</i><span class="${(m.b.score ?? 0) < (m.a.score ?? 0) ? 'lose' : ''}">${m.b.score ?? 0}</span>`}</div>
      <div class="oteam">${officeSide(m.b, 220)}<b>${esc(teamName(m.b))}</b></div></div>
    ${(m.maps || []).filter(x => x.map).length ? `<div class="omaps">${m.maps.filter(x => x.map).slice(0, 5).map((x, i, arr) => `<div class="${m.status === 'live' && !x.winner && i === arr.length - 1 ? 'now' : ''}"><small>${esc(x.map)}</small><b class="num">${x.a ?? '–'} – ${x.b ?? '–'}</b></div>`).join('')}</div>` : ''}</div>`;
  const ups = d.upcoming.filter(x => x !== m).slice(0, 5);
  return `<div class="ogrid">${mainCard}<div class="ocol">
    ${others.length ? `<div class="obox"><h3>${L('مباشر أيضًا', 'Also live')}</h3>${others.map(x => `<div class="olive"><span>${officeSide(x.a, 56)}</span><b class="num">${x.a.score ?? 0} : ${x.b.score ?? 0}</b><span>${officeSide(x.b, 56)}</span></div><small>${esc(teamName(x.a))} × ${esc(teamName(x.b))}</small>`).join('')}</div>` : ''}
    <div class="obox grow"><h3>${L('القادمة', 'Coming up')}</h3>${ups.map(x => `<div class="oup"><b class="num">${dayKey(x.at) === dayKey(Date.now()) ? hhmm(x.at) : relDay(x.at)}</b><span class="ol">${officeSide(x.a.club ? x.a : x.b, 40)}</span><div><b>${esc(teamName(x.a))} × ${esc(teamName(x.b))}</b><small>${esc([S.games[x.game]?.short, x.tournament?.name].filter(Boolean).join(' · '))}</small></div></div>`).join('') || `<div class="muted">${L('لا توجد مباريات مجدولة', 'Nothing scheduled')}</div>`}</div></div></div>`;
}
function officeResults(d) {
  return `<div class="oresults"><h2>${L('آخر النتائج', 'Latest results')}</h2><div class="orgrid">${d.recent.slice(0, 8).map(m => { const win = (m.a.score ?? 0) > (m.b.score ?? 0) ? 'a' : (m.b.score ?? 0) > (m.a.score ?? 0) ? 'b' : '';
    return `<div class="orcard"><div class="row between"><span class="tl">${m.tournament?.logo ? `<img src="${esc(proxied(m.tournament.logo))}" alt="" style="height:34px">` : ''}${esc(m.tournament?.name || '')}</span><small>${esc(S.games[m.game]?.short || '')} · ${relDay(m.at)}</small></div>
      <div class="orvs"><div class="${win === 'b' ? 'dim' : ''}">${officeSide(m.a, 84)}<b>${esc(teamName(m.a))}</b></div><span class="num"><span class="${win === 'b' ? 'dim' : ''}">${m.a.score ?? '–'}</span> : <span class="${win === 'a' ? 'dim' : ''}">${m.b.score ?? '–'}</span></span><div class="${win === 'a' ? 'dim' : ''}">${officeSide(m.b, 84)}<b>${esc(teamName(m.b))}</b></div></div></div>`; }).join('')}</div></div>`;
}
function officeCongrats(a) {
  return `<div class="ocongrats">${RAYS}<div class="confetti">${Array.from({ length: 40 }, (_, i) => `<i style="--x:${(i * 37) % 100}%;--d:${(i % 7) * .35}s;--c:${['#f5b83d', '#18d2a0', '#8b3dff', '#ffffff'][i % 4]}"></i>`).join('')}</div>
    <div class="oc-in"><div class="oc-top">${a.t_logo ? `<img src="${esc(proxied(a.t_logo))}" alt="" style="height:110px">` : trophyIcon(1).replace('width="48" height="48"', 'width="110" height="110"')}${a.game && a.game !== 'other' ? (S.gameIcons?.[a.game] ? `<img src="${esc(S.gameIcons[a.game])}" alt="${esc(S.games[a.game]?.name || '')}" style="height:7vh">` : `<span class="oc-game">${esc(S.games[a.game]?.name || '')}</span>`) : ''}</div>
      <div class="oc-kicker">${L('مبروك!', 'Congratulations!')} · ${esc(L((MEDAL[parseInt(a.placement, 10)] || ['المركز ' + a.placement])[0], (MEDAL[parseInt(a.placement, 10)] || [, '#' + a.placement])[1]))}</div>
      <div class="oc-title">${esc(a.title)}</div>
      <div class="oc-team">${a.club_logo ? `<img src="${esc(proxied(a.club_logo))}" alt="" style="height:150px">` : ''}<b>${esc(S.lang === 'ar' && a.club_ar ? a.club_ar : a.club_name || '')}</b></div>
      ${(a.roster || []).length ? `<div class="oc-roster">${a.roster.slice(0, 6).map(r => `<div>${r.photo ? `<img src="${esc(proxied(r.photo))}" alt="">` : `<span>${esc(r.handle.slice(0, 2).toUpperCase())}</span>`}<small>${flag(r.nationality)} ${esc(r.handle)}</small></div>`).join('')}</div>` : ''}
      ${a.prize ? `<div class="oc-prize num">${esc(a.prize)}</div>` : ''}</div></div>`;
}
async function renderOffice() {
  clearTimeout(S.timer);
  if (!OFF.data || Date.now() - OFF.t0 > 30000) { try { OFF.data = await api('/api/office'); OFF.t0 = Date.now(); } catch { } }
  const d = OFF.data; if (!d) return;
  const slides = officeSlides(d); OFF.slide %= slides.length;
  const sl = slides[OFF.slide];
  const body = sl.k === 'main' ? officeMain(d) : sl.k === 'results' ? officeResults(d) : officeCongrats(sl.a);
  const latest = d.titles.slice(0, 4).map(a => `<span>${a.club_logo ? `<img src="${esc(proxied(a.club_logo))}" alt="" style="height:28px">` : ''}${esc(S.lang === 'ar' && a.club_ar ? a.club_ar : a.club_name || '')} · ${esc(L((MEDAL[parseInt(a.placement, 10)] || ['المركز ' + a.placement])[0], '#' + a.placement))} · ${esc(a.title)}</span>`).join('<span class="sep">|</span>');
  app().innerHTML = `<div class="office slide-${sl.k}"><a class="btn ghost small exit" href="#/">${L('رجوع للمنصة', 'Back')}</a>
    <header class="ohead"><div class="row" style="gap:20px"><img src="/img/sef-white.svg" alt="SEF" style="height:52px"><span class="vsep"></span><img src="/img/elv8-white.svg" alt="elv8" style="height:44px"></div>
      <div class="oclock num">${fmt(Date.now(), { hour: '2-digit', minute: '2-digit', hour12: false })} <small>${longDay(Date.now())} · ${L('الرياض', 'Riyadh')}</small></div></header>
    <main class="obody" key="${sl.k}">${body}</main>
    <footer class="ofoot"><b>${L('آخر الإنجازات', 'Latest titles')}</b>${latest || ''}<span class="dots">${slides.map((_, i) => `<i class="${i === OFF.slide ? 'on' : ''}"></i>`).join('')}</span></footer></div>`;
  S.timer = setTimeout(() => { OFF.slide++; if (location.hash.startsWith('#/office')) renderOffice(); }, sl.ms);
}

// ---------------------------------------------------------------- admin
const PERM_PAGES = [['matches', 'المباريات', 'Matches'], ['calendar', 'التقويم', 'Calendar'], ['tournaments', 'البطولات', 'Tournaments'], ['clubs', 'الأندية', 'Clubs'], ['players', 'اللاعبون', 'Players'], ['achievements', 'الإنجازات', 'Achievements'], ['office', 'شاشة المقر', 'Office screen']];
const canEdit = () => S.me && (S.me.role === 'admin' || !!S.me.perms?.edit);
PAGES.admin = async sub => {
  if (!canEdit()) return empty(L('غير مصرح', 'Not allowed'));
  const tab = sub || (S.me.role === 'admin' ? 'members' : 'sources');
  const tabs = [...(S.me.role === 'admin' ? [['members', 'الأعضاء', 'Members']] : []), ['sources', 'المصادر والتحديث', 'Sources & sync'],
    ['clubs', 'الأندية', 'Clubs'], ['players', 'اللاعبون', 'Players'], ['tournaments', 'البطولات', 'Tournaments'], ['matches', 'المباريات', 'Matches'], ['achievements', 'الإنجازات', 'Achievements']];
  let body = '';
  if (tab === 'members') {
    const { users } = await api('/api/admin/users');
    S.users = users;
    const pending = users.filter(u => u.state === 'pending');
    const st = { pending: ['بانتظار الموافقة', 'Pending'], active: ['مفعّل', 'Active'], rejected: ['مرفوض', 'Rejected'], disabled: ['موقوف', 'Disabled'] };
    body = `${pending.length ? `<div class="ok">${pending.length} ${L('طلب تسجيل بانتظار موافقتك', 'sign-up requests waiting for you')}</div>` : ''}
      <div class="card" style="overflow-x:auto"><table class="table"><thead><tr><th>${L('الاسم', 'Name')}</th><th>${L('البريد', 'Email')}</th><th>${L('الجهة', 'Organisation')}</th><th>${L('الحالة', 'Status')}</th><th>${L('الصلاحية', 'Role')}</th><th>${L('يشوف', 'Can see')}</th><th></th></tr></thead><tbody>
      ${users.map(u => `<tr><td><b>${esc(u.name)}</b><div class="src num">${esc((u.created || '').slice(0, 10))}</div></td><td dir="ltr">${esc(u.email)}</td><td>${esc(u.org)}</td><td>${pill(u.state === 'active' ? 'done' : u.state === 'pending' ? 'upcoming' : 'cancelled', { done: st.active, upcoming: st.pending, cancelled: st[u.state] || st.disabled })}</td>
        <td>${u.id === S.me.id ? esc(u.role) : `<select data-act="role" data-id="${u.id}" style="width:120px">${['viewer', 'editor', 'admin'].map(r => `<option value="${r}" ${r === u.role ? 'selected' : ''}>${{ viewer: L('مشاهد', 'Viewer'), editor: L('محرر', 'Editor'), admin: L('مدير', 'Admin') }[r]}</option>`).join('')}</select>`}</td>
        <td>${u.role === 'admin' ? `<span class="src">${L('كل شيء', 'Everything')}</span>` : `<div class="perm">${PERM_PAGES.map(([k, a, e]) => `<button class="chip ${u.perms.pages.includes(k) ? 'on' : ''}" data-act="perm" data-id="${u.id}" data-v="${k}">${L(a, e)}</button>`).join('')}<button class="chip edit ${u.perms.edit ? 'on' : ''}" data-act="perm" data-id="${u.id}" data-v="edit">✎ ${L('تعديل البيانات', 'Edit data')}</button></div>`}</td>
        <td><div class="row">${u.id === S.me.id ? '' : u.state !== 'active' ? `<button class="btn small" data-act="ustate" data-id="${u.id}" data-v="active">${L('قبول', 'Approve')}</button>${u.state === 'pending' ? `<button class="btn small danger" data-act="ustate" data-id="${u.id}" data-v="rejected">${L('رفض', 'Reject')}</button>` : ''}` : `<button class="btn small ghost" data-act="ustate" data-id="${u.id}" data-v="disabled">${L('إيقاف', 'Disable')}</button>`}</div></td></tr>`).join('')}
      </tbody></table></div>`;
  } else if (tab === 'sources') {
    const d = await api('/api/admin/sources');
    body = `<div class="grid g2">${d.sources.map(s => `<div class="card pad"><div class="row between"><b>${esc(s.label)}</b><span class="pill ${s.ok ? 'done' : 'cancelled'}">${s.ok ? L('متصل', 'Connected') : L('ينقصه المفتاح', 'Key missing')}</span></div>
        <div class="muted" style="font-size:13px;margin-top:6px">${esc(s.covers)}</div>${s.secret ? `<div class="src" style="margin-top:6px" dir="ltr">Secret: ${esc(s.secret)}</div>` : ''}</div>`).join('')}</div>
      <div class="row wrap" style="margin:16px 0"><button class="btn" data-act="syncnow">⟳ ${L('حدّث الآن', 'Sync now')}</button>
        <button class="btn ghost" data-act="pause" data-v="${d.paused ? 0 : 1}">${d.paused ? L('استئناف التحديث التلقائي', 'Resume auto-sync') : L('إيقاف التحديث التلقائي مؤقتًا', 'Pause auto-sync')}</button></div>
      <h2>${L('بطولات تتابعها يدويًا', 'Tournaments you track')}</h2>
      <div class="card pad"><div class="muted" style="font-size:13px;margin-bottom:10px">${L('أضف رابط بطولة FACEIT أو start.gg (مثل تصفيات ESL Saudi) وسيسحب النظام كل مبارياتها تلقائيًا.', 'Paste a FACEIT championship or start.gg tournament link and every match will be pulled automatically.')}</div>
        <div class="row wrap"><input id="trk" dir="ltr" placeholder="https://www.faceit.com/en/championship/… | https://www.start.gg/tournament/…" style="flex:1;min-width:260px"><input id="trkl" placeholder="${L('اسم مختصر', 'Label')}" style="width:180px"><button class="btn" data-act="track">${L('إضافة', 'Add')}</button></div>
        ${d.tracked.length ? `<table class="table" style="margin-top:12px">${d.tracked.map(t => `<tr><td dir="ltr">${esc(t.id)}</td><td>${esc(t.label)}</td><td><button class="btn small danger" data-act="untrack" data-id="${esc(t.id)}">${L('حذف', 'Remove')}</button></td></tr>`).join('')}</table>` : ''}</div>
      <h2>${L('سجل التحديث', 'Sync log')}</h2><div class="card" style="overflow-x:auto"><table class="table"><thead><tr><th>${L('الوقت', 'Time')}</th><th>${L('المهمة', 'Job')}</th><th></th><th>${L('التغييرات', 'Changes')}</th><th>${L('ملاحظة', 'Note')}</th></tr></thead><tbody>
        ${d.log.map(l => `<tr><td class="num">${hhmm(l.at)}</td><td dir="ltr">${esc(l.source)}</td><td>${l.ok ? '✅' : '⚠️'}</td><td class="num">${l.changed}</td><td dir="ltr" class="src">${esc(l.message)}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${L('لم يعمل التحديث بعد', 'No sync runs yet')}</td></tr>`}</tbody></table></div>`;
  } else {
    const { items } = await api(`/api/admin/${tab}` + (S.aq ? `?q=${encodeURIComponent(S.aq)}` : ''));
    const label = i => (tab === 'players' ? i.handle : tab === 'matches' ? `${i.a_name} × ${i.b_name}` : tab === 'achievements' ? i.title : i.name);
    const meta = i => (tab === 'matches' ? `${dayKey(i.at)} ${hhmm(i.at)} · ${i.status} · ${i.sa ?? '-'}:${i.sb ?? '-'}` : tab === 'tournaments' ? `${i.start_date} · ${i.status}` : tab === 'achievements' ? `${i.date} · #${i.placement}` : tab === 'clubs' ? `tier ${i.tier}${i.active ? '' : ' · hidden'}` : i.game);
    body = `<div class="row wrap" style="margin-bottom:12px"><input id="aq" type="search" value="${esc(S.aq || '')}" placeholder="${L('بحث', 'Search')}" style="max-width:280px"><button class="btn" data-act="edit" data-kind="${tab}">＋ ${L('إضافة', 'Add')}</button></div>
      <div class="card" style="overflow-x:auto"><table class="table"><tbody>${items.map(i => `<tr><td>${tab === 'clubs' ? logo(i.logo, i.name, 32) : ''}</td><td><b>${esc(label(i))}</b><div class="src num">${esc(meta(i))}</div></td>
        <td class="src">${esc(sourceName(i.source || ''))}${i.locked ? ' 🔒' : ''}</td><td><div class="row"><button class="btn small ghost" data-act="edit" data-kind="${tab}" data-id="${i.id}">${L('تعديل', 'Edit')}</button><button class="btn small danger" data-act="del" data-kind="${tab}" data-id="${i.id}">${L('حذف', 'Delete')}</button></div></td></tr>`).join('')}</tbody></table></div>`;
  }
  return `<div class="page-head"><h1>${L('لوحة الإدارة', 'Admin')}</h1></div>
    <div class="tabs">${tabs.map(([k, a, e]) => `<a class="tab ${tab === k ? 'on' : ''}" href="#/admin/${k}">${L(a, e)}</a>`).join('')}</div>${body}`;
};

// form specs for the editor drawer
const F = (k, ar, en, type = 'text', extra = {}) => ({ k, ar, en, type, ...extra });
const gameOpts = () => Object.values(S.games).map(g => [g.id, S.lang === 'ar' ? g.ar : g.name]);
const FORMS = {
  clubs: () => [F('name', 'الاسم (إنجليزي)', 'Name', 'text', { req: 1 }), F('ar', 'الاسم بالعربي', 'Arabic name'), F('logo', 'رابط الشعار', 'Logo URL', 'url', { full: 1 }),
    F('status', 'حالة النادي', 'Club status', 'select', { opts: [['auto', L('تلقائي (حسب النشاط)', 'Automatic (by activity)')], ['active', L('شغال', 'Active')], ['inactive', L('متوقف', 'Inactive')], ['unknown', L('غير معروف', 'Unknown')]] }), F('active', 'ظاهر في المنصة', 'Visible', 'select', { opts: [[1, L('نعم', 'Yes')], [0, L('لا', 'No')]] }),
    F('merge_into', 'دمج هذا النادي داخل نادٍ آخر (اختياري)', 'Merge this club into another (optional)', 'club', { full: 1 }),
    F('aliases', 'أسماء بديلة (سطر لكل اسم) — تُستخدم لمطابقة الفرق من المصادر', 'Other names (one per line) — used to match teams from sources', 'list', { full: 1 }),
    F('links', 'روابط (سطر لكل رابط)', 'Links (one per line)', 'list', { full: 1 }),
    F('ids', 'معرّفات المصادر (JSON)', 'Provider ids (JSON)', 'json', { full: 1 })],
  players: () => [F('handle', 'اسم اللاعب', 'Handle', 'text', { req: 1 }), F('name', 'الاسم الكامل', 'Full name'), F('ar', 'الاسم بالعربي', 'Arabic name'),
    F('club_id', 'النادي', 'Club', 'club'), F('game', 'اللعبة', 'Game', 'select', { opts: gameOpts() }), F('role', 'الدور', 'Role'),
    F('nationality', 'الجنسية (رمز من حرفين مثل SA)', 'Nationality (2 letters, e.g. SA)'), F('photo', 'رابط الصورة', 'Photo URL', 'url'),
    F('active', 'نشط', 'Active', 'select', { opts: [[1, L('نعم', 'Yes')], [0, L('لا', 'No')]] }), F('startgg', 'حساب start.gg (رابط أو رمز)', 'start.gg profile (link or id)', 'text'), F('links', 'روابط', 'Links', 'list', { full: 1 })],
  tournaments: () => [F('name', 'اسم البطولة', 'Name', 'text', { req: 1, full: 1 }), F('ar', 'الاسم بالعربي', 'Arabic name', 'text', { full: 1 }), F('game', 'اللعبة', 'Game', 'select', { opts: gameOpts() }),
    F('status', 'الحالة', 'Status', 'select', { opts: [['upcoming', L('قادمة', 'Upcoming')], ['live', L('جارية', 'Ongoing')], ['done', L('منتهية', 'Finished')]] }),
    F('start_date', 'تاريخ البداية', 'Start', 'date'), F('end_date', 'تاريخ النهاية', 'End', 'date'), F('venue', 'المكان', 'Venue'), F('prize', 'الجوائز', 'Prize pool'), F('tier', 'المستوى', 'Tier'),
    F('format', 'النظام', 'Format', 'text', { full: 1 }), F('logo', 'رابط الشعار', 'Logo URL', 'url'), F('image', 'رابط صورة الغلاف', 'Banner URL', 'url'), F('stream', 'رابط البث', 'Stream URL', 'url'),
    F('source_url', 'رابط المصدر', 'Source URL', 'url'), F('description', 'وصف', 'Description', 'textarea', { full: 1 })],
  matches: () => [F('tournament_id', 'البطولة', 'Tournament', 'tournament', { full: 1 }), F('game', 'اللعبة', 'Game', 'select', { opts: gameOpts() }),
    F('at', 'الموعد (بتوقيت الرياض)', 'Start (Riyadh time)', 'datetime', { req: 1 }),
    F('status', 'الحالة', 'Status', 'select', { opts: Object.entries(STATUS).map(([k, v]) => [k, L(...v)]) }), F('best_of', 'Best of', 'Best of', 'number'),
    F('a_name', 'الفريق الأول', 'Team A', 'text', { req: 1 }), F('a_club', 'نادي الفريق الأول (إن كان سعوديًا)', 'Team A club (if Saudi)', 'club'), F('sa', 'نتيجة الأول', 'Score A', 'number'),
    F('b_name', 'الفريق الثاني', 'Team B', 'text', { req: 1 }), F('b_club', 'نادي الفريق الثاني (إن كان سعوديًا)', 'Team B club (if Saudi)', 'club'), F('sb', 'نتيجة الثاني', 'Score B', 'number'),
    F('stage', 'المرحلة', 'Stage'), F('stream', 'رابط البث', 'Stream', 'url'), F('source_url', 'رابط المصدر', 'Source URL', 'url')],
  achievements: () => [F('title', 'البطولة / الإنجاز', 'Title', 'text', { req: 1, full: 1 }), F('club_id', 'النادي', 'Club', 'club'), F('player_id', 'اللاعب (اختياري)', 'Player (optional)', 'player'),
    F('tournament_id', 'البطولة المرتبطة', 'Linked tournament', 'tournament'), F('game', 'اللعبة', 'Game', 'select', { opts: gameOpts() }), F('placement', 'المركز', 'Placement', 'text', { req: 1 }),
    F('prize', 'الجائزة', 'Prize'), F('date', 'التاريخ', 'Date', 'date', { req: 1 }), F('source_url', 'رابط المصدر', 'Source URL', 'url')],
};
let lookups = null;
async function loadLookups() {
  if (lookups) return lookups;
  const [c, p, t] = await Promise.all([api('/api/admin/clubs'), api('/api/admin/players'), api('/api/admin/tournaments')]);
  return (lookups = { club: c.items.map(x => [x.id, x.name]), player: p.items.map(x => [x.id, x.handle]), tournament: t.items.map(x => [x.id, x.name]) });
}
function riyadhInput(iso) { if (!iso) return ''; return new Date(new Date(iso).getTime() + 3 * 3600e3).toISOString().slice(0, 16); }

async function openEditor(kind, id) {
  const [item, lk] = await Promise.all([id ? api(`/api/admin/${kind}/${id}`).then(r => r.item) : Promise.resolve({}), loadLookups()]);
  const fields = FORMS[kind]();
  const val = f => {
    if (f.k === 'startgg') { try { return JSON.parse(item.ids || '{}').startgg || ''; } catch { return ''; } }
    const v = item[f.k];
    if (f.type === 'list') { try { return JSON.parse(v || '[]').join('\n'); } catch { return ''; } }
    if (f.type === 'json') return v || '{}';
    if (f.type === 'datetime') return riyadhInput(v);
    return v ?? '';
  };
  const input = f => {
    const v = val(f), name = `name="${f.k}" ${f.req ? 'required' : ''}`;
    const sel = opts => `<select ${name}><option value="">—</option>${opts.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    if (f.type === 'select') return sel(f.opts);
    if (['club', 'player', 'tournament'].includes(f.type)) return sel(lk[f.type]);
    if (f.type === 'textarea' || f.type === 'list' || f.type === 'json') return `<textarea ${name} ${f.type === 'json' ? 'dir="ltr"' : ''}>${esc(v)}</textarea>`;
    // links accept full URLs and our own paths (/logos/…, /players/…), so no browser URL check
    const t = { date: 'date', datetime: 'datetime-local', number: 'number' }[f.type] || 'text';
    return `<input ${name} type="${t}" value="${esc(v)}" ${f.type === 'url' ? 'dir="ltr" inputmode="url" spellcheck="false" placeholder="https://… / /logos/…"' : ''}>`;
  };
  const d = document.createElement('div'); d.className = 'drawer';
  d.innerHTML = `<div class="panel"><div class="row between"><h1 style="font-size:22px">${id ? L('تعديل', 'Edit') : L('إضافة', 'Add')}</h1><button class="icon-btn" style="background:var(--chip);color:var(--text)" data-close>✕</button></div>
    ${item.source && item.source !== 'manual' ? `<div class="ok" style="margin-top:12px">${L('هذا السجل من', 'This record comes from')} ${esc(sourceName(item.source))}. ${L('بعد الحفظ سيُقفل 🔒 ولن يغيّره التحديث التلقائي.', 'After saving it is locked 🔒 so auto-sync will not overwrite it.')}</div>` : ''}
    <form class="form-grid" style="margin-top:16px">${fields.map(f => `<label class="${f.full ? 'full' : ''}">${esc(L(f.ar, f.en))}${input(f)}</label>`).join('')}
      <div class="full err" hidden></div>
      <div class="full row"><button class="btn" type="submit">${L('حفظ', 'Save')}</button>${item.locked ? `<label class="row" style="margin:0"><input type="checkbox" name="unlock" style="width:auto"> ${L('إعادة التحكم للتحديث التلقائي', 'Let auto-sync manage this again')}</label>` : ''}</div></form></div>`;
  document.body.append(d);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.remove(); });
  d.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target), out = {};
    for (const f of fields) {
      let v = fd.get(f.k);
      if (f.type === 'list') v = String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
      else if (f.type === 'json') { try { v = JSON.parse(v || '{}'); } catch { const er = d.querySelector('.err'); er.hidden = false; er.textContent = 'JSON'; return; } }
      else if (f.type === 'datetime') v = v ? new Date(v + ':00+03:00').toISOString() : '';
      out[f.k] = v;
    }
    if (fd.get('unlock')) out.locked = false;
    try {
      if (kind === 'clubs' && out.merge_into && id) {
        if (!confirm(L('سيتم نقل كل لاعبي ومباريات هذا النادي إلى النادي المختار وحذفه. متأكد؟', 'All players and matches move to the chosen club and this one is removed. Continue?'))) return;
        await api(`/api/admin/clubs/${id}/merge`, { body: { into: out.merge_into } }); lookups = null; d.remove(); toast(L('تم الدمج', 'Merged')); location.hash = '#/club/' + out.merge_into; return;
      }
      delete out.merge_into;
      await api(`/api/admin/${kind}${id ? '/' + id : ''}`, { body: out });
      lookups = null; d.remove(); toast(L('تم الحفظ', 'Saved')); render();
    } catch (err) { const er = d.querySelector('.err'); er.hidden = false; er.textContent = errText(err); }
  });
}

function openProfile() {
  const d = document.createElement('div'); d.className = 'drawer';
  d.innerHTML = `<div class="panel profile"><div class="row between"><h1 style="font-size:22px">${L('حسابي', 'My account')}</h1><button class="icon-btn" data-close aria-label="close">✕</button></div>
    <div class="row" style="gap:14px;margin:18px 0"><span class="avatar" style="width:64px;height:64px;font-size:22px">${esc(S.me.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span><div><b style="font-size:18px">${esc(S.me.name)}</b><div class="muted" dir="ltr">${esc(S.me.email)}</div><div class="src">${esc({ admin: L('مدير المنصة', 'Admin'), editor: L('محرر', 'Editor'), viewer: L('مشاهد', 'Viewer') }[S.me.role] || S.me.role)}</div></div></div>
    <form id="pf-name" class="card pad" style="margin-bottom:14px"><b>${L('البيانات', 'Details')}</b><label style="margin-top:10px">${L('الاسم', 'Name')}<input name="name" value="${esc(S.me.name)}" required></label><label>${L('الجهة', 'Organisation')}<input name="org" value="${esc(S.me.org || '')}"></label><div class="err" hidden></div><button class="btn" type="submit">${L('حفظ', 'Save')}</button></form>
    <form id="pf-pass" class="card pad" style="margin-bottom:14px"><b>${L('تغيير كلمة المرور', 'Change password')}</b><label style="margin-top:10px">${L('الحالية', 'Current')}<input name="current" type="password" dir="ltr" required autocomplete="current-password"></label><label>${L('الجديدة (8 أحرف على الأقل)', 'New (8+ characters)')}<input name="password" type="password" dir="ltr" minlength="8" required autocomplete="new-password"></label><div class="err" hidden></div><button class="btn" type="submit">${L('تغيير', 'Change')}</button></form>
    <div class="row wrap"><button class="btn ghost" data-act="lang">${S.lang === 'ar' ? 'English' : 'العربية'}</button><button class="btn danger" data-act="logout">${L('تسجيل الخروج', 'Sign out')}</button></div></div>`;
  document.body.append(d);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.remove(); });
  const submit = (id, fn) => d.querySelector(id).addEventListener('submit', async e => {
    e.preventDefault(); const er = e.target.querySelector('.err'); er.hidden = true;
    try { await fn(Object.fromEntries(new FormData(e.target))); toast(L('تم الحفظ', 'Saved')); } catch (err) { er.hidden = false; er.textContent = errText(err); }
  });
  submit('#pf-name', async b => { await api('/api/me', { body: b }); S.me.name = b.name; S.me.org = b.org; render(true); });
  submit('#pf-pass', async b => { await api('/api/auth/password', { body: b }); d.querySelector('#pf-pass').reset(); });
}

// ---------------------------------------------------------------- auth screens
function authPage(mode, msg = '') {
  const brand = `<div class="brand"><span class="sef"></span><span class="sep"></span><span class="elv"></span></div>`;
  const toggle = `<div class="switch"><a href="#" data-act="lang">${S.lang === 'ar' ? 'English' : 'العربية'}</a></div>`;
  if (mode === 'pending') return `<div class="auth"><div class="box">${brand}<h1>${L('تم استلام طلبك ✅', 'Request received ✅')}</h1>
    <p class="lead">${L('سيقوم فريق الإدارة بمراجعة حسابك. ستتمكن من الدخول بعد الموافقة.', 'An admin will review your account. You can sign in once it is approved.')}</p>
    <button class="btn block" data-act="go-login">${L('العودة لتسجيل الدخول', 'Back to sign in')}</button>${toggle}</div></div>`;
  const signup = mode === 'signup';
  return `<div class="auth"><div class="box">${brand}
    <h1>${signup ? L('طلب حساب جديد', 'Request an account') : L('تسجيل الدخول', 'Sign in')}</h1>
    <p class="lead">${L('منصة متابعة الأندية واللاعبين السعوديين في الرياضات الإلكترونية', 'Tracking Saudi clubs and players across esports')}</p>
    ${msg ? `<div class="err">${esc(msg)}</div>` : ''}
    <form id="authf">
      ${signup ? `<label>${L('الاسم', 'Name')}<input name="name" required autocomplete="name"></label><label>${L('الجهة', 'Organisation')}<input name="org" autocomplete="organization"></label>` : ''}
      <label>${L('البريد الإلكتروني', 'Email')}<input name="email" type="email" dir="ltr" required autocomplete="email"></label>
      <label>${L('كلمة المرور', 'Password')}<input name="password" type="password" dir="ltr" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      ${signup ? `<details style="margin-bottom:12px"><summary class="muted" style="font-size:13px;cursor:pointer">${L('لدي رمز إعداد المدير', 'I have an admin setup code')}</summary><label style="margin-top:8px"><input name="setup" dir="ltr" autocomplete="off"></label></details>` : ''}
      <button class="btn block" type="submit">${signup ? L('إرسال الطلب', 'Send request') : L('دخول', 'Sign in')}</button>
    </form>
    <div class="switch">${signup ? `${L('لديك حساب؟', 'Have an account?')} <a href="#" data-act="go-login">${L('سجّل الدخول', 'Sign in')}</a>` : `${L('ليس لديك حساب؟', 'No account?')} <a href="#" data-act="go-signup">${L('اطلب حسابًا', 'Request one')}</a>`}</div>
    ${toggle}</div></div>`;
}
let authMode = 'login';
async function legacyHash(email, password) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('sef-tracker-v1/' + email.trim().toLowerCase()), iterations: 600000, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(n => n.toString(16).padStart(2, '0')).join('');
}
document.addEventListener('submit', async e => {
  if (e.target.id !== 'authf') return;
  e.preventDefault();
  const b = Object.fromEntries(new FormData(e.target));
  const btn = e.target.querySelector('button'); btn.disabled = true;
  try {
    if (authMode === 'signup') {
      const r = await api('/api/auth/signup', { body: b });
      if (r.state === 'active') return boot();
      app().innerHTML = authPage('pending');
    } else {
      try { await api('/api/auth/login', { body: b }); }
      catch (err) {
        if (err.message !== 'legacy_hash_required') throw err;
        b.legacy = await legacyHash(b.email, b.password); // one-time upgrade for accounts from the first version
        await api('/api/auth/login', { body: b });
      }
      await boot();
    }
  } catch (err) { app().innerHTML = authPage(authMode, errText(err)); }
});

// ---------------------------------------------------------------- events
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, v = el.dataset.v;
  if (el.tagName === 'A') e.preventDefault();
  const rerender = () => render(true);
  switch (act) {
    case 'search': { const b = el.closest('.search'); b.classList.toggle('open'); if (b.classList.contains('open')) $('#q').focus(); break; }
    case 'lang': S.lang = S.lang === 'ar' ? 'en' : 'ar'; store('lang', S.lang); applyDoc(); S.me ? render() : (app().innerHTML = authPage(authMode)); break;
    case 'go-login': authMode = 'login'; app().innerHTML = authPage('login'); break;
    case 'go-signup': authMode = 'signup'; app().innerHTML = authPage('signup'); break;
    case 'menu': openProfile(); break;
    case 'logout': await api('/api/auth/logout', { body: {} }); document.querySelector('.drawer')?.remove(); S.me = null; authMode = 'login'; render(); break;
    case 'filter': S.filter = v; rerender(); break;
    case 'tfilter': S.tfilter = v; rerender(); break;
    case 'ttab': S.ttab = v; rerender(); break;
    case 'ctab': S.ctab = v; rerender(); break;
    case 'ay': S.ay = v; rerender(); break;
    case 'aview': S.aview = v; rerender(); break;
    case 'cst': S.cst = v; rerender(); break;
    case 'callT': S.callT = true; rerender(); break;
    case 'day': S.calDay = v; rerender(); break;
    case 'mon': {
      if (v === '0') { S.calMonth = null; S.calDay = null; rerender(); break; }
      const [yy, mm] = (S.calMonth || dayKey(Date.now()).slice(0, 7)).split('-').map(Number);
      const dt = new Date(Date.UTC(yy, mm - 1 + +v, 1)); S.calMonth = dt.toISOString().slice(0, 7); S.calDay = null; rerender(); break;
    }
    case 'edit': openEditor(el.dataset.kind, el.dataset.id).catch(err => toast(errText(err))); break;
    case 'del': if (confirm(L('حذف هذا السجل نهائيًا؟', 'Delete this record permanently?'))) { await api(`/api/admin/${el.dataset.kind}/${el.dataset.id}`, { method: 'DELETE' }); lookups = null; toast(L('تم الحذف', 'Deleted')); rerender(); } break;
    case 'perm': {
      const u = S.users.find(x => x.id === el.dataset.id); if (!u) break;
      const perms = { pages: [...u.perms.pages], edit: u.perms.edit };
      if (v === 'edit') perms.edit = !perms.edit; else perms.pages = perms.pages.includes(v) ? perms.pages.filter(x => x !== v) : [...perms.pages, v];
      await api(`/api/admin/users/${u.id}`, { body: { perms } }); u.perms = perms; el.classList.toggle('on'); break;
    }
    case 'ustate': await api(`/api/admin/users/${el.dataset.id}`, { body: { state: v } }); toast(L('تم', 'Done')); rerender(); break;
    case 'syncnow': el.disabled = true; el.textContent = '…'; try { const r = await api('/api/admin/sync', { body: {} }); toast(`${r.results.length} ${L('مهمة', 'jobs')} · ${r.results.reduce((a, x) => a + (x.changed || 0), 0)} ${L('تغيير', 'changes')}`); } catch (err) { toast(errText(err)); } rerender(); break;
    case 'pause': await api('/api/admin/sync', { body: { paused: v === '1' } }); rerender(); break;
    case 'track': {
      const raw = $('#trk').value.trim(); let id = '';
      const fc = raw.match(/championship\/([0-9a-f-]{36})/i); const sg = raw.match(/start\.gg\/(tournament\/[\w-]+)/i);
      if (fc) id = 'faceit:' + fc[1].toLowerCase(); else if (sg) id = 'startgg:' + sg[1]; else if (/^(faceit|startgg):/.test(raw)) id = raw;
      if (!id) return toast(L('الصق رابط FACEIT أو start.gg صحيح', 'Paste a valid FACEIT or start.gg link'));
      try { await api('/api/admin/tracked', { body: { id, label: $('#trkl').value } }); toast(L('تمت الإضافة', 'Added')); rerender(); } catch (err) { toast(errText(err)); }
      break;
    }
    case 'untrack': await api('/api/admin/tracked/' + encodeURIComponent(el.dataset.id), { method: 'DELETE' }); rerender(); break;
  }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.act === 'role') { await api(`/api/admin/users/${t.dataset.id}`, { body: { role: t.value } }); toast(L('تم تحديث الصلاحية', 'Role updated')); }
  if (t.id === 'pg') { S.pg = t.value; render(true); }
  if (t.id === 'pnat') { S.pnat = t.value; render(true); }
  if (t.id === 'pclub') { S.pclub = t.value; S.pg = ''; render(true); }
  if (t.id === 'cpg') { S.cpg = t.value; render(true); }
  if (t.id === 'cpn') { S.cpn = t.value; render(true); }
});
let typing;
document.addEventListener('input', e => {
  const t = e.target;
  clearTimeout(typing);
  if (t.id === 'cq' || t.id === 'pq' || t.id === 'aq') typing = setTimeout(() => { S[t.id] = t.value; render(true).then(() => { const n = $('#' + t.id); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); }, 250);
  if (t.id === 'q') typing = setTimeout(() => search(t.value), 250);
});
async function search(q) {
  const pop = $('#qpop'); if (!pop) return;
  if (q.trim().length < 2) { pop.classList.remove('open'); return; }
  const r = await api('/api/search?q=' + encodeURIComponent(q));
  const sec = (title, items, f) => (items.length ? `<h6>${title}</h6>${items.map(f).join('')}` : '');
  pop.innerHTML = sec(L('الأندية', 'Clubs'), r.clubs, c => `<a href="#/club/${c.id}">${logo(c.logo, c.name, 28)}${esc(c.name)}</a>`)
    + sec(L('اللاعبون', 'Players'), r.players, p => `<a href="#/player/${p.id}">👤 ${esc(p.handle)} <span class="src">${esc(p.game)}</span></a>`)
    + sec(L('البطولات', 'Tournaments'), r.tournaments, t => `<a href="#/tournament/${t.id}">🏆 ${esc(t.name)}</a>`) || `<div class="muted" style="padding:10px">${L('لا نتائج', 'No results')}</div>`;
  pop.classList.add('open');
}
document.addEventListener('click', e => { if (!e.target.closest('.search')) { $('#qpop')?.classList.remove('open'); $('.search')?.classList.remove('open'); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('.search')?.classList.remove('open'); });

// ---------------------------------------------------------------- router
function applyDoc() {
  document.documentElement.lang = S.lang; document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.dataset.theme = S.theme;
}
let renderSeq = 0;
async function render(keepScroll = false) {
  applyDoc();
  clearTimeout(S.timer);
  if (!S.me) { app().innerHTML = authPage(authMode); return; }
  const seq = ++renderSeq;
  const [name, ...args] = location.hash.replace(/^#\/?/, '').split('/');
  if (name === 'office') { S.route = 'office'; if (/^\d+$/.test(args[0] || '')) OFF.slide = +args[0]; return renderOffice(); }
  const page = PAGES[name] || PAGES[''];
  if (S.route !== location.hash) { keepScroll = false; S.route = location.hash.replace(/^#\/?/, ''); }
  const y = window.scrollY;
  if (!$('#main')) app().innerHTML = shell(`<div class="empty">…</div>`);
  let html;
  try { html = await page(...args.map(decodeURIComponent)); }
  catch (err) { if (err.message === 'signin') return; html = empty(L('تعذر تحميل الصفحة', 'Could not load this page'), errText(err)); }
  if (seq !== renderSeq) return;
  const qv = $('#q')?.value;
  app().innerHTML = shell(html);
  if (qv) $('#q').value = qv;
  window.scrollTo(0, keepScroll ? y : 0);
  // live pages refresh every 20 s while visible
  if (page.live) S.timer = setTimeout(function tick() { if (document.hidden || document.querySelector('.drawer')) S.timer = setTimeout(tick, 5000); else render(true); }, 20000);
}
window.addEventListener('hashchange', () => { S.ttab = S.ctab = null; S.aq = ''; S.cpg = ''; S.cpn = 'all'; S.callT = false; render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me && PAGES[S.route.split('/')[0]]?.live) render(true); });

async function boot() {
  applyDoc();
  try {
    const [me, g] = await Promise.all([api('/api/me'), api('/api/games').catch(() => ({ games: [] }))]);
    S.me = me.user && me.user.state === 'active' ? me.user : null;
    for (const x of g.games) S.games[x.id] = x;
    if (!S.me && me.needsSetup) authMode = 'signup';
    try { S.gameIcons = await fetch('/games.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : {})); } catch { S.gameIcons = {}; }
    try { S.gameCovers = await fetch('/covers.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : {})); } catch { S.gameCovers = {}; }
  } catch { S.me = null; }
  if (S.me && !Object.keys(S.games).length) { const g = await api('/api/games'); for (const x of g.games) S.games[x.id] = x; }
  render();
}
boot();
})();
