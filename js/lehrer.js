// Lehrerseite: Aktivität pro Klasse. Alle Daten kommen aus teacher_overview (schema.sql)
// und nur mit dem richtigen Lehrer-Passwort. Es wird nichts im Browser gespeichert.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, storageKey: 'vokabelduell-lehrer' },
});
// Reihenfolge wie LEVELS in app.js
const LEVELS = ['🥖 Baguette', '🥐 Croissant', '🧀 Fromage', '🥞 Crêpe', '🚲 Vélo', '⛵ Bateau-mouche', '🗼 Tour Eiffel', '🏰 Château', '👑 Couronne', '💎 Diamant', '🌟 Légende'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (ok, n) => (n ? Math.round((100 * ok) / n) : null);
const dayMs = 864e5;
const date = (iso) => iso.split('-').reverse().join('.');

let code = '', data = null, cls = null, days = 7, sort = { key: 'name', dir: 1 }, open = null, req = 0;

async function load() {
  const id = ++req;
  const { data: d, error } = await sb.rpc('teacher_overview', { p_code: code, p_days: days });
  if (id !== req) return false;   // inzwischen neuer angefragt oder abgemeldet
  if (error) throw error;
  data = d;
  if (cls === null || (cls !== 0 && !d.classes.some((c) => c.id === cls))) cls = d.classes[0]?.id ?? 0;
  data.players.forEach(prepare);
  render();
  return true;
}

function prepare(p) {
  const by = new Map(p.days.map((x) => [x.d, x]));
  const end = Date.parse(data.today);
  p.strip = Array.from({ length: days }, (_, i) => {
    const d = new Date(end - (days - 1 - i) * dayMs).toISOString().slice(0, 10);
    return { d, n: by.get(d)?.n || 0 };
  });
  const sum = (k) => p.days.reduce((s, x) => s + x[k], 0);
  p.answers = sum('n'); p.ok = sum('ok'); p.min = Math.round(sum('secs') / 60);
  p.active = p.days.length;
  p.rounds = p.duels + p.battles + p.runs;
  p.rate = pct(p.ok, p.answers);
  p.today = p.strip[days - 1].n > 0;
  p.ago = p.last ? Math.round((end - Date.parse(p.last)) / dayMs) : null;
  p.cls = data.classes.find((c) => c.id === p.class_id)?.name || '';
}

const COLS = [
  { key: 'name', label: 'Name', l: 1 }, { key: 'ago', label: 'Zuletzt geübt', l: 1 }, { key: 'active', label: 'Aktive Tage', l: 1 },
  { key: 'rounds', label: 'Runden' }, { key: 'answers', label: 'Antworten' }, { key: 'rate', label: 'Richtig' }, { key: 'min', label: 'Min.' },
  { key: 'streak', label: 'Serie' }, { key: 'mastered', label: 'Sichere Wörter' }, { key: 'points', label: 'Punkte' },
];
const agoText = (p) => (p.ago === null ? 'noch nie' : p.ago <= 0 ? 'heute' : p.ago === 1 ? 'gestern' : `vor ${p.ago} Tagen`);
const agoTone = (p) => (p.ago === null || p.ago > 2 ? 'bad' : p.ago <= 0 ? 'good' : 'soft');

function render() {
  $('#seg-class').innerHTML = [...data.classes, { id: 0, name: 'Alle' }]
    .map((c) => `<button class="seg-btn ${c.id === cls ? 'is-on' : ''}" aria-pressed="${c.id === cls}" data-class="${c.id}">${esc(c.name)}</button>`).join('');
  document.querySelectorAll('#seg-days button').forEach((b) => { const on = +b.dataset.days === days; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  $('#stamp').textContent = `Stand ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;

  const list = data.players.filter((p) => !cls || p.class_id === cls);
  const total = (k) => list.reduce((s, p) => s + p[k], 0);
  const tiles = [
    [`${list.filter((p) => p.today).length} von ${list.length}`, 'heute geübt'],
    [`${list.filter((p) => p.active).length} von ${list.length}`, `aktiv in ${days} Tagen`],
    [list.length ? (total('active') / list.length).toFixed(1).replace('.', ',') : '–', 'aktive Tage pro Person'],
    [total('answers').toLocaleString('de-DE'), 'Antworten'],
    [total('answers') ? `${pct(total('ok'), total('answers'))} %` : '–', 'davon richtig'],
  ];
  $('#tiles').innerHTML = tiles.map(([b, s]) => `<div class="t-tile"><b>${b}</b><span>${s}</span></div>`).join('');

  $('#thead').innerHTML = `<tr>${COLS.map((c) => `<th class="${c.l ? 'l' : ''}" ${sort.key === c.key ? `aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button data-sort="${c.key}">${c.label}${sort.key === c.key ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')}</tr>`;
  const val = (p) => (sort.key === 'ago' ? p.ago ?? 1e9 : p[sort.key] ?? -1);
  list.sort((a, b) => (sort.key === 'name' ? a.name.localeCompare(b.name, 'de') : val(a) - val(b)) * sort.dir || a.name.localeCompare(b.name, 'de'));
  $('#tbody').innerHTML = list.map((p) => `
    <tr class="t-row" data-id="${p.id}">
      <td class="l"><button class="t-name" aria-expanded="${open === p.id}">${esc(p.name)}</button>${cls ? '' : ` <small>${esc(p.cls)}</small>`}</td>
      <td class="l"><span class="pill ${agoTone(p)}">${agoText(p)}</span></td>
      <td class="l"><span class="t-days n${days}" aria-hidden="true">${p.strip.map((x) => `<i class="${x.n ? (x.n < 20 ? 'a1' : x.n < 60 ? 'a2' : 'a3') : ''}" title="${date(x.d)}: ${x.n} Antworten"></i>`).join('')}</span> ${p.active}</td>
      <td>${p.rounds}</td><td>${p.answers}</td><td>${p.rate === null ? '–' : `${p.rate} %`}</td><td>${p.min}</td>
      <td>${p.streak}</td><td>${p.mastered}</td><td>${p.points}</td>
    </tr>${open === p.id ? `<tr class="t-detail"><td colspan="${COLS.length}">
      <p><b>${LEVELS[p.level]}</b> · dabei seit ${date(p.since)} · längste Serie: ${p.best_streak} ${p.best_streak === 1 ? 'Tag' : 'Tage'}</p>
      <p>In ${days} Tagen: ${p.duels} ${p.duels === 1 ? 'Duell' : 'Duelle'}, ${p.battles} Blitz-Battle${p.battles === 1 ? '' : 's'}, ${p.runs} Blitz-Runde${p.runs === 1 ? '' : 'n'} allein</p>
      <p>${p.hard.length ? `Oft falsch: ${p.hard.map((w) => `<b lang="fr">${esc(w.fr)}</b> (${esc(w.de)}, ${w.ko}×)`).join(' · ')}` : 'Noch keine falschen Antworten.'}</p>
    </td></tr>` : ''}`).join('') || `<tr><td class="l" colspan="${COLS.length}">In dieser Klasse ist noch niemand angemeldet.</td></tr>`;

  const words = data.words.filter((w) => w.class_id === cls);
  $('#words').innerHTML = words.map((w) => `<li><b lang="fr">${esc(w.fr)}</b> – ${esc(w.de)} <small>${w.ko}× falsch, ${w.ok}× richtig</small></li>`).join('') || '<li>Noch keine Daten.</li>';
}

const message = (e) => (/BAD_TEACHER/.test(e.message) ? 'Das Passwort stimmt nicht.'
  : /PGRST202|teacher_overview/.test(`${e.code} ${e.message}`) ? 'Bitte zuerst die neue schema.sql in Supabase ausführen.'
    : 'Keine Verbindung zur Datenbank. Bitte noch einmal versuchen.');

$('#login').onsubmit = async (e) => {
  e.preventDefault();
  code = $('#code').value;
  $('#err').textContent = '';
  $('#btn-login').disabled = true;
  try {
    if (await load()) { $('#login').hidden = true; $('#dash').hidden = false; $('#code').value = ''; }
  } catch (err) { $('#err').textContent = message(err); }
  $('#btn-login').disabled = false;
};
async function reload() {
  $('#btn-reload').disabled = true;
  try { await load(); } catch (err) { $('#stamp').textContent = message(err); }
  $('#btn-reload').disabled = false;
}
$('#btn-reload').onclick = reload;
$('#btn-out').onclick = () => location.reload();
$('#seg-class').onclick = (e) => { const b = e.target.closest('[data-class]'); if (b) { cls = +b.dataset.class; open = null; render(); } };
$('#seg-days').onclick = async (e) => {
  const b = e.target.closest('[data-days]');
  if (!b || +b.dataset.days === days) return;
  const old = days;
  days = +b.dataset.days;
  const id = req + 1;
  await reload();
  if (req === id && data.days !== days) days = old;   // Laden fehlgeschlagen
};
$('#thead').onclick = (e) => {
  const k = e.target.closest('[data-sort]')?.dataset.sort;
  if (!k) return;
  sort = { key: k, dir: sort.key === k ? -sort.dir : k === 'name' ? 1 : -1 };
  render();
};
$('#tbody').onclick = (e) => {
  const r = e.target.closest('.t-row');
  if (!r) return;
  open = open === r.dataset.id ? null : r.dataset.id;
  render();
  document.querySelector(`[data-id="${r.dataset.id}"] .t-name`)?.focus({ preventScroll: true });
};
