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
  p.rounds = p.duels + p.battles + p.runs + (p.quests || 0) + (p.worlds || 0);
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
      <p>In ${days} Tagen: ${p.duels} ${p.duels === 1 ? 'Duell' : 'Duelle'}, ${p.battles} Blitz-Battle${p.battles === 1 ? '' : 's'}, ${p.runs} Blitz-Runde${p.runs === 1 ? '' : 'n'} allein, ${p.quests || 0} Schatzsuche${p.quests === 1 ? '' : 'n'} oder Boss-Kämpfe, ${p.worlds || 0} Runde${p.worlds === 1 ? '' : 'n'} in den Vokabelwelten</p>
      <p>${p.hard.length ? `Oft falsch: ${p.hard.map((w) => `<b lang="fr">${esc(w.fr)}</b> (${esc(w.de)}, ${w.ko}×)`).join(' · ')}` : 'Noch keine falschen Antworten.'}</p>
    </td></tr>` : ''}`).join('') || `<tr><td class="l" colspan="${COLS.length}">In dieser Klasse ist noch niemand angemeldet.</td></tr>`;

  const words = data.words.filter((w) => w.class_id === cls);
  $('#words').innerHTML = words.map((w) => `<li><b lang="fr">${esc(w.fr)}</b> – ${esc(w.de)} <small>${w.ko}× falsch, ${w.ok}× richtig</small></li>`).join('') || '<li>Noch keine Daten.</li>';
}

// Unbekannte Fehler: echten Grund anhängen, damit man ihn sieht (und in der Konsole ausgeben)
const fail = (e) => {
  console.error(e);
  const m = `${e?.code || ''} ${e?.message || e}`.trim();
  return /fetch|network|load failed/i.test(m) || !m
    ? 'Keine Verbindung zur Datenbank. Bitte noch einmal versuchen.'
    : `Fehler beim Laden: ${m}`;
};
const message = (e) => (/BAD_TEACHER/.test(e?.message) ? 'Das Passwort stimmt nicht.'
  : /PGRST202/.test(`${e?.code} ${e?.message}`) ? 'Bitte zuerst die neue schema.sql in Supabase ausführen.'
    : fail(e));

$('#login').onsubmit = async (e) => {
  e.preventDefault();
  code = $('#code').value;
  $('#err').textContent = '';
  $('#btn-login').disabled = true;
  try {
    if (await load()) {
      // Passwortmanager: erfolgreiche Anmeldung melden, damit „Passwort sichern?“ erscheint
      if (window.PasswordCredential) {
        try { await navigator.credentials.store(new PasswordCredential({ id: $('#user').value || 'lehrkraft', password: code, name: 'Vokabelduell Lehrkraft' })); } catch { /* egal */ }
      }
      $('#login').hidden = true; $('#dash').hidden = false;
      history.pushState(null, '', '#uebersicht');   // wirkt für Safari/iCloud wie ein Seitenwechsel
      setTimeout(() => { $('#code').value = ''; }, 1500);
    }
  } catch (err) { $('#err').textContent = message(err); }
  $('#btn-login').disabled = false;
};
async function reload() {
  $('#btn-reload').disabled = true;
  try { await load(); } catch (err) { $('#stamp').textContent = message(err); }
  $('#btn-reload').disabled = false;
}
$('#btn-reload').onclick = reload;
$('#btn-out').onclick = () => location.replace(location.pathname);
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

/* =====================================================================
   Spiele mit der ganzen Klasse (z. B. am Beamer): Chasse au trésor oder Le Boss
   Öffnen/Wiederfinden mit dem Lehrer-Passwort, danach mit dem geheimen Raum-Schlüssel.
   ===================================================================== */
// Le Boss: Namen und Angriffszeiten müssen zu js/app.js (BOSSES, bossRage) und schema.sql (boss_rage) passen
const BOSSES = [
  { icon: '🐉', name: 'Le Dragon de la Seine' },
  { icon: '👹', name: "L'Ogre des Ardennes" },
  { icon: '🐙', name: 'La Pieuvre de Marseille' },
  { icon: '🧌', name: 'Le Troll des Catacombes' },
  { icon: '🦖', name: 'Le Dino du Louvre' },
];
const bossOf = (id) => BOSSES[Number(id) % BOSSES.length];
const bossRage = (elapsed) => {
  const s = elapsed >= 0 ? elapsed % 60 : -1;
  return { on: s >= 45, warn: s >= 40 && s < 45, left: s >= 45 ? Math.ceil(60 - s) : s >= 40 ? Math.ceil(45 - s) : 0 };
};
const SETUP = {
  treasure: ['💰 Chasse au trésor mit der Klasse', 'Alle aus der Klasse spielen gleichzeitig (bis 40). Jede richtige Antwort öffnet eine Schatztruhe: Gold, ×2, ×3, Verlust, Gold klauen oder tauschen. Am Ende gewinnt, wer am meisten Gold hat. Punkte wie im Blitz-Battle (Wort-Bonus + Platz-Bonus, höchstens 5 Klassenspiele pro Tag).'],
  bingo: ['🎯 Bingo mit der Klasse', 'Jedes Handy bekommt eine eigene 4×4-Karte mit deutschen Wörtern. Sie rufen hier am Beamer die französischen Wörter nacheinander auf (das Wort wird angezeigt und vorgelesen). Wer eine volle Reihe hat, ruft „Bingo!“ – die App prüft, ob alle Wörter schon dran waren. Punkte: 1. Platz 20, 2. Platz 15, 3. Platz 10, danach 5. Die Schüler finden das Spiel unter 🎲 Jeux (es öffnet sich auch von selbst).'],
  boss: ['🐉 Le Boss: alle gegen einen', 'Die ganze Klasse kämpft gemeinsam gegen einen Endgegner am Beamer. Jede richtige Antwort trifft ihn (ab 5 in Folge doppelt, ab 10 dreifach). Jede Minute greift er 15 Sekunden lang an: Dann heilt ihn jede falsche Antwort. Seine Lebenspunkte richten sich nach Klassengröße, Dauer und Stärke. Punkte: Wort-Bonus, bei einem Sieg +20 für alle mit mind. 3 richtigen (höchstens 5 Klassenspiele pro Tag).'],
};
const QM = { classes: null, units: null, parts: null, token: null, st: null, timer: 0, tick: 0, end: 0, start: 0, req: 0, total: null, heal: 0, rage: false };
const PART_NAME = { 1: 'Volet 1', 2: 'Volet 2', 3: 'Volet 3', A: 'Approches', V: 'Vocabulaire', '*': 'ganze Unité' };
const unitShort = (u) => (u.unit === 0 ? "C'est parti" : u.band === 4 && u.unit >= 4 ? `Module ${'ABCD'[u.unit - 4]}` : `Unité ${u.unit}`);
const unitLong = (seq) => { const u = QM.units?.find((x) => x.seq === seq); return u ? `À plus! ${u.band} · ${unitShort(u)}` : ''; };
const gold = (n) => Number(n || 0).toLocaleString('de-DE');
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const QEV = {
  steal: (e) => `🦊 ${e.actor} klaut ${e.target} ${gold(e.amount)} Gold`,
  swap: (e) => `🔄 ${e.actor} tauscht mit ${e.target}`,
  double: (e) => `✨ ${e.actor}: Gold ×2 (+${gold(e.amount)})`,
  triple: (e) => `🌟 ${e.actor}: Gold ×3 (+${gold(e.amount)})`,
  lose: (e) => `💸 ${e.actor} verliert ${gold(e.amount)} Gold`,
  fire: (e) => `🔥 ${e.actor}: 10 in Folge – dreifacher Schaden!`,
  kill: (e) => `⚔️ ${e.actor} landet den letzten Treffer!`,
};
const qmsg = (e) => {
  const m = `${e?.code || ''} ${e?.message || e}`;
  if (/BAD_TEACHER/.test(m)) return 'Das Passwort stimmt nicht (oder der Raum gehört nicht zu dieser Sitzung).';
  if (/TOO_FEW/.test(m)) return 'Es müssen mindestens 2 Leute dabei sein.';
  if (/BAD_TEST/.test(m)) return 'Dieser Teil hat zu wenige Wörter.';
  if (/BAD_KIND/.test(m)) return 'Bitte Spiel und Boss-Stärke wählen.';
  if (/BAD_UNIT/.test(m)) return 'Diese Unité passt nicht zum Band der Klasse.';
  if (/BATTLE_GONE/.test(m)) return 'Der Raum ist schon gestartet oder geschlossen.';
  if (/TOO_FEW_WORDS/.test(m)) return 'Dafür gibt es zu wenige Wörter (mindestens 16). Bitte mehr Wörter wählen.';
  if (/PGRST202/.test(m)) return 'Bitte zuerst die neue schema.sql in Supabase ausführen.';
  return fail(e);
};

// Drei Ansichten: Aktivität, Vokabelwelten, Mit der Klasse
function setView(v) {
  $('#activity').hidden = v !== 'activity';
  $('#quest').hidden = v !== 'quest';
  $('#worlds').hidden = v !== 'worlds';
  $('#btn-reload').hidden = v !== 'activity';
  $('#stamp').hidden = v !== 'activity';
  $('#t-title').textContent = { activity: 'Aktivität', quest: 'Mit der Klasse', worlds: 'Vokabelwelten' }[v];
  $('#btn-quest').textContent = v === 'quest' ? '📊 Aktivität' : '🎮 Mit der Klasse';
  $('#btn-quest').className = `btn ${v === 'quest' ? 'btn-ghost' : 'btn-duel'}`;
  $('#btn-worlds').textContent = v === 'worlds' ? '📊 Aktivität' : '🌍 Welten';
  if (v !== 'quest') { stopQuestPoll(); stopBingo(); }
}
async function loadLists() {
  if (QM.units) return;
  const [c, u, p] = await Promise.all([sb.rpc('list_classes'), sb.rpc('list_units'), sb.rpc('list_parts')]);
  if (c.error || u.error || p.error) throw c.error || u.error || p.error;
  QM.classes = c.data; QM.units = u.data; QM.parts = p.data;
  fillQuestForm();
}

async function showQuest(on) {
  setView(on ? 'quest' : 'activity');
  if (!on) return;
  try {
    await loadLists();
    if (!QM.token) {
      const { data, error } = await sb.rpc('teacher_quest_find', { p_code: code });
      if (error) throw error;
      if (data) QM.token = data.token;
    }
    if (!QM.token && !BG.token) {
      const { data, error } = await sb.rpc('teacher_bingo_find', { p_code: code });
      if (!error && data) BG.token = data.token;
    }
  } catch (err) { $('#tq-err').textContent = qmsg(err); }
  if (QM.token) startQuestPoll(); else if (BG.token) startBingo(); else renderQuestSetup();
}

function fillQuestForm() {
  $('#tq-class').innerHTML = QM.classes.map((c) => `<option value="${c.id}" ${c.id === cls ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  fillUnits();
}
function fillUnits() {
  const c = QM.classes.find((x) => x.id === +$('#tq-class').value);
  const max = c ? c.band * 10 + 9 : 99;
  $('#tq-unit').innerHTML = '<option value="">Automatisch – was alle schon gelernt haben</option>'
    + QM.units.filter((u) => u.seq <= max).map((u) => `<option value="${u.seq}">bis À plus! ${u.band} · ${esc(unitShort(u))}</option>`).join('');
  fillParts();
}
function fillParts() {
  const seq = $('#tq-unit').value;
  const parts = seq ? QM.parts.filter((p) => p.seq === +seq && p.words >= 4) : [];
  $('#tq-part').disabled = !seq;
  $('#tq-part').innerHTML = `<option value="">${seq ? 'alle Wörter bis hierhin' : '–'}</option>`
    + parts.map((p) => `<option value="${esc(p.part)}">nur ${esc(PART_NAME[p.part] || p.part)} (${p.words} Wörter)</option>`).join('');
}
$('#tq-class').onchange = fillUnits;
$('#tq-unit').onchange = fillParts;
function fillKind() {
  const k = $('#tq-kind').value;
  $('#tq-setup-title').textContent = SETUP[k][0];
  $('#tq-setup-text').textContent = SETUP[k][1];
  $('#tq-rate-field').hidden = k !== 'boss';
  $('#tq-min-field').hidden = k === 'bingo';
  $('#tq-open').textContent = k === 'bingo' ? 'Bingo starten' : 'Raum öffnen';
}
$('#tq-kind').onchange = fillKind;
fillKind();

function renderQuestSetup() {
  stopQuestPoll();
  QM.st = null;
  $('#tq-setup').hidden = false;
  $('#tq-live').hidden = true;
}

$('#tq-open').onclick = async () => {
  const seq = $('#tq-unit').value, part = $('#tq-part').value;
  $('#tq-err').textContent = '';
  if ($('#tq-kind').value === 'bingo') return openBingo(seq, part);
  $('#tq-open').disabled = true;
  const { data, error } = await sb.rpc('teacher_quest_open', {
    p_code: code, p_class: +$('#tq-class').value, p_minutes: +$('#tq-min').value, p_seq: seq ? +seq : null, p_part: part || null,
    p_kind: $('#tq-kind').value, p_rate: $('#tq-kind').value === 'boss' ? +$('#tq-rate').value : null,
  });
  $('#tq-open').disabled = false;
  if (error) { $('#tq-err').textContent = qmsg(error); return; }
  QM.token = data.token;
  QM.total = null;
  startQuestPoll();
};

function startQuestPoll() {
  stopQuestPoll();
  pollQuest();
  QM.timer = setInterval(pollQuest, 1500);
  QM.tick = setInterval(renderClock, 250);
}
function stopQuestPoll() { clearInterval(QM.timer); clearInterval(QM.tick); QM.timer = 0; QM.tick = 0; }

async function pollQuest() {
  const id = ++QM.req, token = QM.token, t0 = performance.now();
  const { data, error } = await sb.rpc('teacher_quest_state', { p_token: token });
  if (id !== QM.req || token !== QM.token) return;   // inzwischen neuer angefragt oder neuer Raum
  if (error) { $('#tq-sub').textContent = qmsg(error); return; }
  if (data.status === 'cancelled') { QM.token = null; renderQuestSetup(); return; }
  QM.st = data;
  if (data.left != null) QM.end = t0 + data.left * 1000;
  QM.start = t0 + (data.wait || 0) * 1000;
  if (data.status === 'finished') stopQuestPoll();
  renderQuestLive();
}

function questWords(st) {
  if (st.test_seq != null) return `${unitLong(st.test_seq)} · ${PART_NAME[st.test_part] || st.test_part}`;
  const seq = st.unit_seq ?? st.fixed_seq;
  return seq != null ? `bis ${unitLong(seq)}` : 'Wörter, die alle schon gelernt haben';
}
function rankList(ps, done) {
  const max = Math.max(1, ...ps.map((p) => p.gold));
  return `<ol class="tq-rank">${ps.map((p, i) => `
    <li class="${i < 3 && p.gold > 0 ? `top r${i + 1}` : ''}">
      <span class="tq-pl">${i < 3 && p.gold > 0 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span>
      <span class="tq-name">${esc(p.name)}</span>
      <span class="tq-bar"><i style="transform:scaleX(${Math.max(0.01, p.gold / max)})"></i></span>
      <span class="tq-gold">${gold(p.gold)}</span>
      <small>${p.correct} richtig${done && p.gained != null ? ` · +${p.gained} P.` : ''}</small>
    </li>`).join('')}</ol>`;
}
function renderQuestLive() {
  const st = QM.st;
  if (!st) return;
  $('#tq-setup').hidden = true;
  $('#tq-live').hidden = false;
  if (st.kind === 'boss') { renderBossLive(st); renderClock(); return; }
  const ps = st.players || [];
  $('#tq-kicker').textContent = `Klasse ${st.class_name} · ${st.minutes} Minuten · ${questWords(st)}`;
  if (st.status === 'open') {
    $('#tq-title').textContent = 'Kommt alle in die Schatzsuche!';
    $('#tq-sub').innerHTML = 'Vokabelduell öffnen → <b>Arena</b> → bei „Chasse au trésor“ auf <b>💰 Mitmachen</b> tippen.';
    $('#tq-board').innerHTML = `<div class="tq-joined">${ps.map((p) => `<span class="tq-chip" style="--h:${p.hue ?? 220}">${esc(p.name)}</span>`).join('')
      || '<p class="muted">Noch niemand da …</p>'}</div><p class="tq-count">${ps.length} dabei</p>`;
    $('#tq-feed').innerHTML = '';
    $('#tq-actions').innerHTML = `<button class="btn btn-duel btn-xl" data-q="start" ${ps.length < 2 ? 'disabled' : ''}>💰 Starten${ps.length >= 2 ? ` (${ps.length})` : ''}</button>
      <button class="btn btn-ghost" data-q="full">Vollbild</button><button class="btn btn-ghost" data-q="close">Raum schließen</button>`;
  } else if (st.status === 'running') {
    const right = ps.reduce((s, p) => s + p.correct, 0);
    $('#tq-title').textContent = 'Wer findet den größten Schatz?';
    $('#tq-sub').textContent = `${ps.length} Schatzjäger · ${right} richtige Antworten`;
    $('#tq-board').innerHTML = rankList(ps, false);
    $('#tq-feed').innerHTML = (st.events || []).slice(0, 5).map((e) => `<li>${esc((QEV[e.kind] || (() => ''))(e))}</li>`).join('');
    if (!$('#tq-actions [data-q="end"]')) $('#tq-actions').innerHTML = '<button class="btn btn-ghost" data-q="full">Vollbild</button><button class="btn btn-ghost" data-q="end">Vorzeitig beenden</button>';
  } else {
    const win = ps[0];
    $('#tq-title').textContent = win && win.gold > 0 ? `🏆 Le trésor est à ${win.name} !` : 'Fini !';
    $('#tq-sub').textContent = `${ps.length} Schatzjäger · ${ps.reduce((s, p) => s + p.correct, 0)} richtige Antworten`;
    $('#tq-board').innerHTML = rankList(ps, true);
    $('#tq-feed').innerHTML = '';
    $('#tq-actions').innerHTML = '<button class="btn btn-duel btn-xl" data-q="new">Neue Runde</button><button class="btn btn-ghost" data-q="full">Vollbild</button>';
  }
  renderClock();
}
/* ---------- Le Boss am Beamer ---------- */
const RATE_NAME = { 6: 'leicht', 9: 'mittel', 12: 'schwer' };
function bossStage(st) {
  if (!$('#tb-boss')) {
    $('#tq-board').innerHTML = `
      <div class="tb" id="tb-boss">
        <div class="tb-fig"><span class="tb-icon" id="tb-icon" aria-hidden="true"></span></div>
        <div class="tb-main">
          <div class="tb-hp" aria-hidden="true"><i id="tb-bar"></i></div>
          <div class="tb-nums"><b id="tb-hp"></b><span id="tb-stats"></span></div>
          <p class="tb-alert" id="tb-alert"></p>
        </div>
      </div>
      <div id="tb-heroes"></div>`;
    QM.total = null;
  }
  const ps = st.players || [];
  const dmg = ps.reduce((s, p) => s + p.gold, 0), heal = ps.reduce((s, p) => s + (p.heal || 0), 0);
  const total = dmg - heal, max = st.boss_hp || 0;
  const hp = Math.max(0, max - total), share = max ? hp / max : 1;
  $('#tb-icon').textContent = bossOf(st.id).icon;
  $('#tb-bar').style.transform = `scaleX(${share})`;
  $('#tb-bar').className = share < 0.25 ? 'low' : share < 0.5 ? 'mid' : '';
  $('#tb-hp').textContent = max ? `${gold(hp)} / ${gold(max)} PV` : 'Lebenspunkte: je mehr mitmachen, desto stärker';
  const right = ps.reduce((s, p) => s + p.correct, 0);
  $('#tb-stats').textContent = max ? `${right} Treffer${heal ? ` · ${gold(heal)} geheilt 💚` : ''}` : '';
  // Treffer oder Heilung seit der letzten Abfrage: Boss zuckt
  if (QM.total != null && total !== QM.total) {
    const ic = $('#tb-icon');
    ic.classList.remove('hit', 'healed'); void ic.offsetWidth;
    ic.classList.add(total > QM.total ? 'hit' : 'healed');
  }
  QM.total = total;
  return ps;
}
function renderBossLive(st) {
  const boss = bossOf(st.id);
  const ps = bossStage(st);
  $('#tq-kicker').textContent = `Klasse ${st.class_name} · ${st.minutes} Minuten · Stärke ${RATE_NAME[st.boss_rate] || ''} · ${questWords(st)}`;
  if (st.status === 'open') {
    $('#tq-title').textContent = `${boss.name} wartet auf euch!`;
    $('#tq-sub').innerHTML = 'Vokabelduell öffnen → <b>Arena</b> → bei „Le Boss“ auf <b>⚔️ Mitkämpfen</b> tippen.';
    $('#tb-heroes').innerHTML = `<div class="tq-joined">${ps.map((p) => `<span class="tq-chip" style="--h:${p.hue ?? 220}">${esc(p.name)}</span>`).join('')
      || '<p class="muted">Noch niemand da …</p>'}</div><p class="tq-count">${ps.length} dabei</p>`;
    $('#tq-feed').innerHTML = '';
    $('#tq-actions').innerHTML = `<button class="btn btn-duel btn-xl" data-q="start" ${ps.length < 2 ? 'disabled' : ''}>⚔️ Kampf starten${ps.length >= 2 ? ` (${ps.length})` : ''}</button>
      <button class="btn btn-ghost" data-q="full">Vollbild</button><button class="btn btn-ghost" data-q="close">Raum schließen</button>`;
  } else if (st.status === 'running') {
    $('#tq-title').textContent = boss.name;
    $('#tq-sub').textContent = `${ps.length} Heldinnen und Helden kämpfen`;
    $('#tb-heroes').innerHTML = rankList(ps.slice(0, 10), false);
    $('#tq-feed').innerHTML = (st.events || []).slice(0, 4).map((e) => `<li>${esc((QEV[e.kind] || (() => ''))(e))}</li>`).join('');
    if (!$('#tq-actions [data-q="end"]')) $('#tq-actions').innerHTML = '<button class="btn btn-ghost" data-q="full">Vollbild</button><button class="btn btn-ghost" data-q="end">Vorzeitig beenden</button>';
  } else {
    $('#tq-title').textContent = st.boss_won ? `🏆 Victoire ! ${boss.name} ist besiegt!` : `${boss.icon} ${boss.name} a gagné …`;
    $('#tq-sub').textContent = st.boss_won ? 'Bravo, la classe ! Alle mit mind. 3 richtigen bekommen +20 Punkte.' : 'Knapp! Nächstes Mal schafft ihr es.';
    $('#tb-heroes').innerHTML = rankList(ps, true);
    $('#tq-feed').innerHTML = '';
    $('#tq-actions').innerHTML = '<button class="btn btn-duel btn-xl" data-q="new">Neue Runde</button><button class="btn btn-ghost" data-q="full">Vollbild</button>';
  }
  $('#quest').classList.toggle('boss-won', st.status === 'finished' && !!st.boss_won);
}
// Angriff des Bosses am Beamer (wird mit der Uhr alle 250 ms aufgerufen)
function bossAlert(st, left) {
  const al = $('#tb-alert');
  if (!al) return;
  const r = st.status === 'running' && left != null ? bossRage(st.minutes * 60 - left) : { on: false, warn: false };
  $('#quest').classList.toggle('rage', r.on);
  al.className = `tb-alert ${r.on ? 'on' : r.warn ? 'warn' : ''}`;
  al.textContent = r.on ? `⚠️ Le boss attaque ! Noch ${r.left} s – jeder Fehler heilt ihn!` : r.warn ? `Achtung, gleich greift der Boss an … ${r.left}` : '';
}

function renderClock() {
  const st = QM.st, el = $('#tq-clock');
  if (st?.kind !== 'boss' || st.status !== 'running') $('#quest').classList.remove('rage');
  if (!st || st.status === 'open') { el.textContent = ''; el.className = 'tq-clock'; return; }
  if (st.status === 'finished') { el.textContent = st.kind === 'boss' && st.boss_won ? 'Victoire !' : 'Fini !'; el.className = 'tq-clock done'; if (st.kind === 'boss') bossAlert(st, null); return; }
  const now = performance.now();
  if (now < QM.start) { el.textContent = `Start in ${Math.ceil((QM.start - now) / 1000)}`; el.className = 'tq-clock soon'; return; }
  const left = Math.max(0, (QM.end - now) / 1000);
  el.textContent = mmss(Math.ceil(left));
  el.className = `tq-clock ${left < 20 ? 'hurry' : ''}`;
  if (st.kind === 'boss') bossAlert(st, left);
}

$('#tq-actions').onclick = async (e) => {
  const b = e.target.closest('[data-q]');
  if (!b) return;
  const act = b.dataset.q;
  if (act === 'full') {
    if (document.fullscreenElement) document.exitFullscreen?.(); else $('#quest').requestFullscreen?.().catch(() => {});
    return;
  }
  if (act === 'new') { QM.token = null; $('#quest').classList.remove('rage', 'boss-won'); renderQuestSetup(); return; }
  if (act === 'end' && !confirm('Runde jetzt beenden? Sie wird ganz normal ausgewertet.')) return;
  b.disabled = true;
  const fn = act === 'start' ? 'teacher_quest_start' : 'teacher_quest_close';
  const { error } = await sb.rpc(fn, { p_token: QM.token });
  if (error) { b.disabled = false; $('#tq-sub').textContent = qmsg(error); return; }
  if (!QM.timer) startQuestPoll(); else pollQuest();
};
$('#btn-quest').onclick = () => showQuest($('#quest').hidden);

/* =====================================================================
   Bingo mit der Klasse: Wörter aufrufen (anzeigen und vorlesen), Gewinner sehen
   ===================================================================== */
const BG = { token: null, st: null, timer: 0, req: 0, showDe: false, lastCalled: -1 };
const Voice = {
  v: null,
  pick() {
    const vs = window.speechSynthesis?.getVoices() || [];
    this.v = vs.find((x) => /^fr(-|_)FR/i.test(x.lang) && /google|amélie|thomas|audrey|marie/i.test(x.name))
      || vs.find((x) => /^fr(-|_)FR/i.test(x.lang)) || vs.find((x) => /^fr/i.test(x.lang)) || null;
  },
  say(text) {
    if (!window.speechSynthesis || !text) return;
    if (!this.v) this.pick();
    const u = new SpeechSynthesisUtterance(String(text).replace(/\s*\([^)]*\)/g, '').replace(/\bqc\b/g, 'quelque chose').replace(/\bqn\b/g, "quelqu'un").replace(/\//g, ', '));
    u.lang = 'fr-FR';
    if (this.v) u.voice = this.v;
    u.rate = 0.85;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  },
};
window.speechSynthesis?.addEventListener?.('voiceschanged', () => Voice.pick());

async function openBingo(seq, part) {
  $('#tq-open').disabled = true;
  const { data, error } = await sb.rpc('teacher_bingo_open', {
    p_code: code, p_class: +$('#tq-class').value, p_seq: seq ? +seq : null, p_part: part || null,
  });
  $('#tq-open').disabled = false;
  if (error) { $('#tq-err').textContent = qmsg(error); return; }
  BG.token = data.token;
  BG.lastCalled = -1;
  startBingo();
}
function startBingo() {
  stopBingo();
  pollBingo();
  BG.timer = setInterval(pollBingo, 3000);
}
function stopBingo() { clearInterval(BG.timer); BG.timer = 0; }
async function pollBingo(data) {
  if (!data) {
    const id = ++BG.req, token = BG.token;
    const r = await sb.rpc('teacher_bingo_state', { p_token: token });
    if (id !== BG.req || token !== BG.token) return;
    if (r.error) { $('#tq-sub').textContent = qmsg(r.error); return; }
    data = r.data;
  }
  BG.st = data;
  if (data.status === 'finished') stopBingo();
  renderBingoLive();
}
function renderBingoLive() {
  const st = BG.st;
  if (!st) return;
  $('#tq-setup').hidden = true;
  $('#tq-live').hidden = false;
  $('#tq-clock').textContent = st.status === 'finished' ? 'Fini !' : `${st.called} / ${st.total}`;
  $('#tq-clock').className = `tq-clock ${st.status === 'finished' ? 'done' : ''}`;
  $('#tq-kicker').textContent = `Klasse ${st.class_name} · 🎯 Bingo · ${st.players} ${st.players === 1 ? 'Karte' : 'Karten'} im Spiel`;
  const cur = st.calls[st.called - 1];
  const fresh = st.called !== BG.lastCalled;
  BG.lastCalled = st.called;
  if (st.status === 'finished') {
    $('#tq-title').textContent = st.winners.length ? `🏆 Bingo für ${st.winners[0].name}!` : 'Bingo beendet';
    $('#tq-sub').textContent = `${st.called} Wörter aufgerufen`;
  } else if (!st.called) {
    $('#tq-title').textContent = 'Holt euch eure Bingo-Karte!';
    $('#tq-sub').innerHTML = 'Vokabelduell öffnen → <b>🎲 Jeux</b> → bei „Bingo“ auf <b>🎯 Mitspielen</b> tippen. Dann das erste Wort aufrufen.';
  } else {
    $('#tq-title').textContent = 'Wer hat das Wort auf der Karte?';
    $('#tq-sub').textContent = st.winners.length ? `${st.winners.length} × Bingo – das Spiel läuft weiter, bis Sie es beenden.` : 'Tippt das deutsche Wort auf eurer Karte an.';
  }
  $('#tq-board').innerHTML = `
    ${cur ? `<div class="bg-word ${fresh ? 'fresh' : ''}">
      <small>Wort ${st.called} von ${st.total}</small>
      <b lang="fr">${esc(cur.fr)}</b>
      <span class="bg-de" ${BG.showDe ? '' : 'hidden'}>${esc(cur.de)}</span>
    </div>` : ''}
    ${st.winners.length ? `<ol class="bg-win">${st.winners.map((w) => `<li>${['🥇', '🥈', '🥉'][w.place - 1] || `${w.place}.`} <b>${esc(w.name)}</b></li>`).join('')}</ol>` : ''}
    ${st.called > 1 ? `<details class="bg-calls"><summary>Schon aufgerufen (${st.called - 1})</summary><ol>${st.calls.slice(0, -1).reverse().map((c) => `<li><b lang="fr">${esc(c.fr)}</b> – ${esc(c.de)}</li>`).join('')}</ol></details>` : ''}`;
  $('#tq-feed').innerHTML = '';
  if (st.status === 'finished') {
    $('#tq-actions').innerHTML = '<button class="btn btn-duel btn-xl" data-b="new">Neues Bingo</button><button class="btn btn-ghost" data-b="full">Vollbild</button>';
  } else {
    const last = st.called >= st.total;
    $('#tq-actions').innerHTML = `
      <button class="btn btn-duel btn-xl" data-b="call" ${last ? 'disabled' : ''}>${st.called ? (last ? 'Alle Wörter aufgerufen' : 'Nächstes Wort ▶') : 'Erstes Wort ▶'}</button>
      ${cur ? '<button class="btn btn-ghost" data-b="say">🔊 Nochmal</button><button class="btn btn-ghost" data-b="de">Deutsch ' + (BG.showDe ? 'verbergen' : 'zeigen') + '</button>' : ''}
      <button class="btn btn-ghost" data-b="full">Vollbild</button><button class="btn btn-ghost" data-b="end">Beenden</button>`;
  }
  if (fresh && cur && st.status !== 'finished') Voice.say(cur.fr);
}
$('#tq-actions').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-b]');
  if (!b) return;
  const act = b.dataset.b;
  if (act === 'full') { if (document.fullscreenElement) document.exitFullscreen?.(); else $('#quest').requestFullscreen?.().catch(() => {}); return; }
  if (act === 'say') { Voice.say(BG.st?.calls[BG.st.called - 1]?.fr); return; }
  if (act === 'de') { BG.showDe = !BG.showDe; renderBingoLive(); return; }
  if (act === 'new') { BG.token = null; BG.st = null; renderQuestSetup(); return; }
  if (act === 'end' && !confirm('Bingo jetzt beenden?')) return;
  b.disabled = true;
  if (act === 'call') {
    const { data, error } = await sb.rpc('teacher_bingo_call', { p_token: BG.token });
    if (error) { b.disabled = false; $('#tq-sub').textContent = qmsg(error); return; }
    BG.req++;
    pollBingo(data);
    return;
  }
  if (act === 'end') {
    const { error } = await sb.rpc('teacher_bingo_close', { p_token: BG.token });
    if (error) { b.disabled = false; $('#tq-sub').textContent = qmsg(error); return; }
    pollBingo();
  }
});
// Leertaste / Pfeil rechts am Beamer: nächstes Wort
document.addEventListener('keydown', (e) => {
  if (!BG.st || BG.st.status !== 'running' || $('#quest').hidden || /INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)) return;
  if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); $('#tq-actions [data-b="call"]:not(:disabled)')?.click(); }
});


/* =====================================================================
   Vokabelwelten: Einstellungen je Klasse, Fortschritt und häufige Fehler (teacher_world in schema.sql)
   Private Dinge der Schüler (z. B. Kosmetik) gibt die Datenbank hier gar nicht erst heraus.
   ===================================================================== */
const TW = { cls: null, d: null, req: 0 };
const STATIONS = [
  ['markt', '🏪 Marktplatz', 'Wörter erkennen'],
  ['schnell', '🏎️ Schnellstraße', '8 Sekunden pro Wort'],
  ['schmiede', '🔨 Wortschmiede', 'auf Französisch schreiben'],
  ['hoer', '🦇 Hörhöhle', 'hören und verstehen'],
  ['pruefung', '🏆 Prüfung', 'gemischt, ohne Hilfen'],
];
$('#tw-stations').insertAdjacentHTML('beforeend', STATIONS.map(([k, n, d]) =>
  `<label class="tw-check"><input type="checkbox" value="${k}"> <span><b>${n}</b> <small>${d}</small></span></label>`).join(''));
const twmsg = (e) => {
  const m = `${e?.code || ''} ${e?.message || e}`;
  if (/BAD_TEACHER/.test(m)) return 'Das Passwort stimmt nicht.';
  if (/NO_STATION/.test(m)) return 'Mindestens eine Station muss an bleiben.';
  if (/BAD_UNIT/.test(m)) return 'Diese Unité passt nicht zum Band der Klasse.';
  if (/PGRST202/.test(m)) return 'Bitte zuerst die neue schema.sql in Supabase ausführen.';
  return fail(e);
};

async function showWorlds(on) {
  setView(on ? 'worlds' : 'activity');
  if (!on) return;
  $('#tw-err').textContent = '';
  try { await loadLists(); } catch (err) { $('#tw-err').textContent = twmsg(err); return; }
  if (TW.cls === null || !QM.classes.some((c) => c.id === TW.cls)) TW.cls = (cls && QM.classes.some((c) => c.id === cls) ? cls : QM.classes[0]?.id) ?? null;
  $('#tw-class').innerHTML = QM.classes.map((c) => `<button class="seg-btn" data-class="${c.id}">${esc(c.name)}</button>`).join('');
  loadWorld();
}

async function loadWorld() {
  if (TW.cls === null) { $('#tw-err').textContent = 'Noch keine Klasse angelegt.'; return; }
  document.querySelectorAll('#tw-class .seg-btn').forEach((b) => { const on = +b.dataset.class === TW.cls; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  const id = ++TW.req;
  const { data, error } = await sb.rpc('teacher_world', { p_code: code, p_class: TW.cls });
  if (id !== TW.req) return;
  if (error) { $('#tw-err').textContent = twmsg(error); return; }
  $('#tw-err').textContent = '';
  TW.d = data;
  renderWorldSettings();
  renderWorldProgress();
}

function renderWorldSettings() {
  const s = TW.d.settings;
  $('#tw-cname').textContent = QM.classes.find((c) => c.id === TW.cls)?.name || '';
  $('#tw-on').checked = s.enabled;
  document.querySelectorAll('#tw-stations input').forEach((i) => { i.checked = s.stations.includes(i.value); });
  $('#tw-timer').checked = s.timer;
  $('#tw-n').value = s.n ? String(s.n) : '';
  $('#tw-dir').value = s.direction;
  const band = TW.d.band;
  $('#tw-focus').innerHTML = '<option value="">nichts hervorheben</option>'
    + QM.units.filter((u) => u.band === band).map((u) => `<option value="${u.seq}">À plus! ${u.band} · ${esc(unitShort(u))}</option>`).join('');
  $('#tw-focus').value = s.focus_seq ? String(s.focus_seq) : '';
  $('#tw-msg').textContent = '';
  syncWorldForm();
}
// Ausgeschaltete Teile ausgrauen, damit klar ist, was gerade gilt
function syncWorldForm() {
  const on = $('#tw-on').checked;
  document.querySelectorAll('#worlds .tw-set :is(fieldset, .tq-form)').forEach((x) => x.classList.toggle('tw-dim', !on));
  const fast = document.querySelector('#tw-stations input[value="schnell"]');
  fast.closest('label').classList.toggle('tw-dim', !$('#tw-timer').checked);
  fast.closest('label').title = $('#tw-timer').checked ? '' : 'Ohne Zeitdruck ist die Schnellstraße aus.';
}
$('#worlds .tw-set').addEventListener('change', () => { syncWorldForm(); $('#tw-msg').textContent = 'Noch nicht gespeichert'; });

$('#tw-save').onclick = async () => {
  const b = $('#tw-save');
  b.disabled = true;
  $('#tw-err').textContent = '';
  const { data, error } = await sb.rpc('teacher_world_set', {
    p_code: code, p_class: TW.cls, p_enabled: $('#tw-on').checked,
    p_stations: [...document.querySelectorAll('#tw-stations input:checked')].map((i) => i.value),
    p_timer: $('#tw-timer').checked, p_n: $('#tw-n').value ? +$('#tw-n').value : null,
    p_direction: $('#tw-dir').value, p_focus_seq: $('#tw-focus').value ? +$('#tw-focus').value : null,
  });
  b.disabled = false;
  if (error) { $('#tw-err').textContent = twmsg(error); return; }
  TW.d.settings = data;
  renderWorldSettings();
  $('#tw-msg').textContent = '✓ Gespeichert – gilt ab der nächsten Runde';
};

function renderWorldProgress() {
  const ps = TW.d.players;
  $('#tw-body').innerHTML = ps.map((p) => {
    const st = p.stages || {};
    const all = (st.uebung || 0) + (st.sicher || 0) + (st.faellig || 0);
    const bar = all ? ['uebung', 'sicher', 'faellig'].map((k) => (st[k] ? `<i class="tw-k ${k}" style="flex:${st[k]}"></i>` : '')).join('') : '';
    return `<tr>
      <td class="l"><b>${esc(p.name)}</b></td><td>${p.rounds}</td><td>${p.answers}</td>
      <td>${p.answers ? `${pct(p.ok, p.answers)} %` : '–'}</td><td>${p.stars}</td><td>${p.exams}</td>
      <td class="l"><span class="tw-bar" title="${st.uebung || 0} in Übung · ${st.sicher || 0} sicher · ${st.faellig || 0} fällig">${bar}</span> <small>${st.sicher || 0} sicher</small></td>
      <td class="l">${p.last ? date(p.last) : '–'}</td></tr>`;
  }).join('') || '<tr><td class="l" colspan="8">In dieser Klasse ist noch niemand angemeldet.</td></tr>';
  const SN = Object.fromEntries(STATIONS.map(([k, n]) => [k, n.split(' ')[0]]));
  $('#tw-errors').innerHTML = TW.d.errors.map((e) => `<li><b lang="fr">${esc(e.fr)}</b> – ${esc(e.de)}
      <small>${e.n}× falsch bei ${e.people} ${e.people === 1 ? 'Person' : 'Personen'} · ${e.stations.map((k) => SN[k] || '').join(' ')}</small></li>`).join('')
    || '<li>Noch keine Fehler in den Vokabelwelten.</li>';
}

$('#tw-class').onclick = (e) => { const b = e.target.closest('[data-class]'); if (b) { TW.cls = +b.dataset.class; loadWorld(); } };
$('#btn-worlds').onclick = () => showWorlds($('#worlds').hidden);
