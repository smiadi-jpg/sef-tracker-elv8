// Minimal MediaWiki wikitext helpers: find templates (nested-safe), read their parameters, clean text, parse Liquipedia dates.

// Find every {{template}} whose name matches nameRe (including nested ones).
export function parseTemplates(text, nameRe) {
  const out = [];
  if (!text) return out;
  for (let i = text.indexOf('{{'); i !== -1; i = text.indexOf('{{', i + 2)) {
    if (text[i + 2] === '{') continue; // {{{param}}}
    const end = matchEnd(text, i);
    if (end === -1) continue;
    const inner = text.slice(i + 2, end);
    const parts = splitTop(inner);
    const name = parts[0].trim().replace(/_/g, ' ');
    if (!nameRe.test(name)) continue;
    const params = {};
    let pos = 1;
    for (const p of parts.slice(1)) {
      const eq = topEq(p);
      if (eq === -1) params[String(pos++)] = p.trim();
      else params[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim();
    }
    out.push({ name, params, raw: text.slice(i, end + 2) });
  }
  return out;
}

// index of the "}}" that closes the "{{" at start
function matchEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    if (text.startsWith('<!--', i)) { const c = text.indexOf('-->', i); if (c === -1) return -1; i = c + 2; continue; }
    if (text[i] === '{' && text[i + 1] === '{') { depth++; i++; }
    else if (text[i] === '}' && text[i + 1] === '}') { depth--; i++; if (depth === 0) return i - 1; }
  }
  return -1;
}

// split on | at nesting level 0 ({{ }} and [[ ]])
function splitTop(s) {
  const parts = []; let depthT = 0, depthL = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === '{{') { depthT++; cur += two; i++; continue; }
    if (two === '}}') { depthT--; cur += two; i++; continue; }
    if (two === '[[') { depthL++; cur += two; i++; continue; }
    if (two === ']]') { depthL--; cur += two; i++; continue; }
    if (s[i] === '|' && depthT === 0 && depthL === 0) { parts.push(cur); cur = ''; continue; }
    cur += s[i];
  }
  parts.push(cur);
  return parts;
}
function topEq(p) {
  let d = 0;
  for (let i = 0; i < p.length; i++) {
    const two = p.slice(i, i + 2);
    if (two === '{{' || two === '[[') { d++; i++; continue; }
    if (two === '}}' || two === ']]') { d--; i++; continue; }
    if (p[i] === '=' && d === 0) return i;
  }
  return -1;
}

export const field = (t, key) => (t && t.params[String(key).toLowerCase()]) || '';

// plain text: [[a|b]] -> b, drop templates, html, comments, bold/italics
export function cleanText(s) {
  if (!s) return '';
  let t = String(s).replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[\s\S]*?(<\/ref>|\/>)/gi, '');
  for (let k = 0; k < 5 && /\{\{/.test(t); k++) t = t.replace(/\{\{[^{}]*\}\}/g, '');
  t = t.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, '$1')
    .replace(/<[^>]+>/g, '').replace(/'''?/g, '').replace(/&nbsp;/g, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

// "2026-12-16", "December 16, 2026", "2026-12-16 - 17:00" -> "YYYY-MM-DD" (or "")
export function isoDay(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = cleanText(v);
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return '';
}

// Liquipedia match date: "December 16, 2026 - 17:00 {{Abbr/CET}}" or "2026-12-16 - 17:00 {{abbr/CET}}" -> ISO UTC
export function parseLpDate(raw, TZ) {
  if (!raw) return '';
  const tz = (raw.match(/\{\{\s*abbr\/([A-Z]{2,5})\s*\}\}/i)?.[1] || raw.match(/\b([A-Z]{3,5})\s*$/)?.[1] || 'UTC').toUpperCase();
  const day = isoDay(raw);
  if (!day) return '';
  const tm = cleanText(raw).match(/(\d{1,2}):(\d{2})/);
  const offset = TZ[tz] ?? 0;
  const [y, mo, d] = day.split('-').map(Number);
  const h = tm ? +tm[1] : 12, mi = tm ? +tm[2] : 0;
  const ms = Date.UTC(y, mo - 1, d, h, mi) - offset * 3600e3;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
