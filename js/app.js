import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// Supabase-Bibliothek liegt lokal in js/vendor/supabase.js (wird in index.html geladen)
const { createClient } = window.supabase;

/* =====================================================================
   Konstanten – müssen zu supabase/schema.sql passen
   ===================================================================== */
const Q_TIME = 12;        // Sekunden pro Frage
const Q_COUNT = 10;
const CHALLENGE_SECS = 45;
const BLITZ_SECS = 60;    // Blitz-Runde und Blitz-Battle
// Varianten der Blitz-Runde: secs = Uhr (Survie: pro Frage), best = Rekord-Spalte in players
const RUN_MODES = {
  blitz:  { icon: '⚡', name: 'Partie éclair', secs: 60, best: 'blitz_best' },
  survie: { icon: '❤️', name: 'Survie', secs: 10, best: 'survie_best' },
  risque: { icon: '🎲', name: 'Risque', secs: 90, best: 'risque_best' },
};
const hearts = (n) => '❤️'.repeat(Math.max(0, n)) + '🤍'.repeat(Math.max(0, 3 - n));
const MASTER = 3;         // so oft richtig ⇒ Wort ist "sicher"
const VOLET_MIN = 5;
const WORD_DAY_MAX = 3;   // so oft pro Tag bringt ein Wort Punkte (muss mit word_fresh in schema.sql übereinstimmen)
const MIX_BONUS = 10;     // Abwechslungs-Bonus (muss mit mix_bonus in schema.sql übereinstimmen)      // Volets mit weniger Wörtern zählen nicht für den Erfolg "Volet complet"

const LEVELS = [
  { min: 0,    name: 'Baguette',      icon: '🥖', c: ['#e3b27a', '#8a5a2b'] },
  { min: 50,   name: 'Croissant',     icon: '🥐', c: ['#ffc37a', '#c27a24'] },
  { min: 130,  name: 'Fromage',       icon: '🧀', c: ['#ffe58f', '#d9a11e'] },
  { min: 250,  name: 'Crêpe',         icon: '🥞', c: ['#ffc2a1', '#e0663f'] },
  { min: 400,  name: 'Vélo',          icon: '🚲', c: ['#9ff2cb', '#169e69'] },
  { min: 1000, name: 'Bateau-mouche', icon: '⛵', c: ['#9fd8ff', '#2a74d6'] },
  { min: 1600, name: 'Tour Eiffel',   icon: '🗼', c: ['#c9b8ff', '#6743e6'] },
  { min: 2200, name: 'Château',       icon: '🏰', c: ['#ffa3c9', '#c22a70'] },
  { min: 2800, name: 'Couronne',      icon: '👑', c: ['#fff0a8', '#e09a00'] },
  { min: 3400, name: 'Diamant',       icon: '💎', c: ['#b5f5f7', '#1795a8'] },
  { min: 4000, name: 'Légende',       icon: '🌟', c: ['#ffffff', '#ff4fa3'] },
];

const levelOf = (p) => { let l = 0; LEVELS.forEach((L, i) => { if (p >= L.min) l = i; }); return l; };

// Abzug für einen Tag ohne Üben (muss mit settle_missed in schema.sql übereinstimmen)
const missLoss = (p) => Math.min(p, Math.max(20, Math.ceil(p / 10)));

// Serien-Booster: Extrapunkte für so viele Tage am Stück (muss mit streak_bonus in schema.sql übereinstimmen)
const STREAK_BONUS = { 3: 30, 5: 100, 7: 150, 14: 300, 21: 400 };
const streakBonus = (d) => STREAK_BONUS[d] || (d > 0 && d % 30 === 0 ? 600 : 0);
const nextBoost = (d) => { let n = d + 1; while (!streakBonus(n)) n++; return n; };

function pointsDelta(my, opp, outcome) {
  const d = opp - my;
  if (outcome === 'win') return d > 0 ? 20 + 10 * d : Math.max(5, 20 + 5 * d);
  if (outcome === 'loss') return d < 0 ? -(10 + 8 * -d) : -Math.max(2, 10 - 4 * d);
  return 4 * d;
}

// Erfolge – werden aus den Zählern in der Datenbank berechnet
const ACH = [
  { id: 'first',    icon: '⚔️', name: 'Premier duel',         desc: 'Ton premier duel',                       val: (m) => m.duels, goal: 1 },
  { id: 'blitz1',   icon: '⚡', name: 'Éclair',               desc: 'Ta première partie éclair',                 val: (m) => m.blitz_runs, goal: 1 },
  { id: 'serie3',   icon: '🔥', name: 'En série',             desc: '3 victoires de suite',                        val: (m) => m.best_streak, goal: 3 },
  { id: 'perfect',  icon: '✨', name: 'Parfait !',            desc: 'Un duel à 10 sur 10',                 val: (m) => m.perfect, goal: 1 },
  { id: 'giant',    icon: '🗼', name: 'David contre Goliath', desc: 'Gagner contre un niveau plus haut',           val: (m) => m.giant_wins, goal: 1 },
  { id: 'day3',     icon: '📅', name: 'Fidèle',               desc: '3 jours de suite',          val: (m) => m.best_day_streak, goal: 3 },
  { id: 'fast',     icon: '🏎️', name: 'Vite, vite !',         desc: '15 bonnes réponses en partie éclair',        val: (m) => m.blitz_best_correct, goal: 15 },
  { id: 'words50',  icon: '📖', name: 'Bon vocabulaire',      desc: '50 mots maîtrisés {{sicher}}',        val: (m) => m.mastered, goal: 50 },
  { id: 'volet',    icon: '🎯', name: 'Volet complet',        desc: 'Tous les mots d’un volet maîtrisés',         val: () => S.groupsDone, goal: 1 },
  { id: 'battle',   icon: '👑', name: 'Numéro un',            desc: 'Gagner une bataille éclair',             val: (m) => m.battle_wins, goal: 1 },
  { id: 'quest',    icon: '💰', name: 'Chasseur de trésor',   desc: 'Gagner une chasse au trésor',          val: (m) => m.quest_wins, goal: 1 },
  { id: 'boss',     icon: '🐉', name: 'Chevalier',            desc: 'Battre {{besiegen}} un boss avec la classe',       val: (m) => m.boss_wins, goal: 1 },
  { id: 'duels25',  icon: '🤺', name: 'Mousquetaire',         desc: '25 duels joués',                      val: (m) => m.duels, goal: 25 },
  { id: 'serie7',   icon: '🌪️', name: 'Imbattable',           desc: '7 victoires de suite',                        val: (m) => m.best_streak, goal: 7 },
  { id: 'volt',     icon: '🎆', name: "Feu d'artifice",       desc: '500 points en partie éclair',         val: (m) => m.blitz_best, goal: 500 },
  { id: 'day7',     icon: '🥐', name: 'Tous les jours',       desc: '7 jours de suite',          val: (m) => m.best_day_streak, goal: 7 },
  { id: 'words250', icon: '📚', name: 'Dictionnaire vivant',  desc: '250 mots maîtrisés',                       val: (m) => m.mastered, goal: 250 },
  { id: 'legend',   icon: '🌟', name: 'Légende',              desc: 'Niveau Légende atteint {{erreicht}}',                 val: (m) => m.points, goal: 4000 },
];

// Le Boss: Endgegner für die ganze Klasse (Namen müssen zu js/lehrer.js -> BOSSES passen)
const BOSSES = [
  { icon: '🐉', name: 'Le Dragon de la Seine' },
  { icon: '👹', name: "L'Ogre des Ardennes" },
  { icon: '🐙', name: 'La Pieuvre de Marseille' },
  { icon: '🧌', name: 'Le Troll des Catacombes' },
  { icon: '🦖', name: 'Le Dino du Louvre' },
];
const bossOf = (id) => BOSSES[Number(id) % BOSSES.length];
// Greift der Boss an? In jeder Minute die Sekunden 45–59 (wie boss_rage in schema.sql). warn: 5 Sekunden vorher
const bossRage = (elapsed) => {
  const s = elapsed >= 0 ? elapsed % 60 : -1;
  return { on: s >= 45, warn: s >= 40 && s < 45, left: s >= 45 ? Math.ceil(60 - s) : s >= 40 ? Math.ceil(45 - s) : 0 };
};

const ERR = {
  NO_HEAL: 'Tu n’as pas de potion {{Heiler}} ou rien à récupérer.',
  ALREADY_CLAIMED: 'Tu as déjà ouvert ton cadeau {{Geschenk}} aujourd’hui – reviens demain !',
  BAD_CODE: 'Le code de la classe est faux.',
  NAME_TAKEN: 'Ce prénom existe déjà dans ta classe. C’est toi ? Alors touche « J’ai déjà un compte ».',
  BAD_NAME: 'Ton prénom doit avoir 2 à 24 caractères {{Zeichen}}.',
  BAD_PIN: 'Le code PIN doit avoir exactement 4 chiffres {{Ziffern}}.',
  BAD_UNIT: 'Choisis jusqu’à quelle unité vous avez appris.',
  CLASS_NOT_FOUND: 'Cette classe n’existe pas.',
  NO_PLAYER: 'Ce prénom n’existe pas dans la classe.',
  WRONG_PIN: 'Le code PIN est faux.',
  LOCKED: 'Trop d’essais faux – attends 10 minutes.',
  IN_DUEL: 'Tu es déjà dans un duel.',
  OPP_IN_DUEL: 'Ton adversaire {{Gegner}} est déjà dans un autre duel.',
  CHALLENGE_GONE: 'Cette invitation n’est plus valable {{gültig}}.',
  NO_CHALLENGE: 'Cette invitation n’existe plus.',
  DUEL_OVER: 'Le duel est déjà fini.',
  NOT_AUTH: 'Tu n’es pas connecté·e. Recharge {{neu laden}} la page.',
  TEST_MISMATCH: 'Vous ne préparez pas le même contrôle {{Test}} – en mode contrôle, tu joues seulement contre des élèves avec le même volet.',
  BAD_TEST: 'Ce volet n’existe pas (ou il a trop peu de mots).',
  BATTLE_GONE: 'Cette salle n’existe plus (déjà commencée ou fermée).',
  BATTLE_FULL: 'La salle est pleine (8 personnes).',
  TOO_FEW: 'Pour une bataille, il faut au moins 2 personnes.',
  NOT_HOST: 'Seule la personne qui a ouvert la salle peut lancer {{starten}} la partie.',
  NO_BATTLE: 'Bataille introuvable {{nicht gefunden}}.',
  RUN_OVER: 'La partie est déjà finie.',
  JOKER_USED: 'Tu as déjà utilisé ce joker dans ce duel.',
  BAD_JOKER: 'Ce joker n’existe pas.',
  BAD_MODE: 'Ce mode de jeu n’existe pas.',
  WRONG_CLASS: 'Cette chasse au trésor est pour une autre classe.',
  QUEST_FULL: 'La chasse au trésor est pleine (40 personnes).',
  NO_QUEST: 'Chasse au trésor introuvable {{nicht gefunden}}.',
  BAD_MINUTES: 'Choisis 3, 5 ou 8 minutes.',
  BAD_TARGET: 'Ça n’a pas marché – essaie encore.',
  WORLD_LOCKED: 'Vous n’avez pas encore fait cette unité en classe.',
  NO_ADVENTURE: 'Cette aventure n’existe pas (ou plus).',
  BAD_STEP: 'Ton aventure a avancé ailleurs. Recharge la page pour continuer.',
  STATION_SOON: 'Cette station arrive bientôt.',
  BAD_STATION: 'Cette station n’existe pas.',
  EXAM_LOCKED: 'L’examen s’ouvre quand tu as ici une étoile au marché et une à la forge.',
  ITEM_LOCKED: 'Ce n’est pas encore débloqué {{freigeschaltet}}.',
  BAD_ITEM: 'Ça n’existe pas dans le sac à dos.',
  WORLDS_OFF: 'Les mondes sont désactivés {{ausgeschaltet}} pour ta classe en ce moment.',
  STATION_OFF: 'Votre prof a désactivé {{ausgeschaltet}} cette station.',
  NO_AUDIO: 'Ton appareil ne peut pas lire {{vorlesen}} le français – la grotte des sons ne marche pas ici.',
  NO_WORDS: 'Il n’y a pas encore de mots pour cette station.',
  NO_RUN: 'Cette partie n’existe plus. Commence-en une nouvelle.',
  BAD_N: 'Choisis 5, 10 ou 15 questions.',
  BAD_QUESTION: 'Cette question n’existe pas. Recommence la partie.',
  OTHER_CLASS: 'Les défis, c’est seulement dans ta classe.',
  DEFI_EXISTS: 'Tu as déjà envoyé un défi à cette personne.',
  DEFI_LIMIT: 'Tu as déjà 5 défis ouverts. Attends que quelqu’un joue.',
  DEFI_OVER: 'Ce défi est déjà fini.',
  NO_DEFI: 'Ce défi n’existe plus.',
  TOO_FEW_WORDS: 'Il n’y a pas encore assez de mots pour ça.',
  BAD_LENGTH: 'Le mot n’a pas la bonne longueur {{Länge}}.',
  BAD_WORD: 'Seulement des lettres, s’il te plaît.',
  MOT_DONE: 'C’est fini pour aujourd’hui. Demain, il y a un nouveau mot !',
  NO_WORD: 'Pas de mot aujourd’hui.',
  NO_BINGO: 'Ce bingo n’existe plus.',
  BINGO_OVER: 'Le bingo est déjà fini.',
  SLOW_DOWN: 'Pas si vite – attends un peu.',
  EXPLIQUE_LIMIT: 'Plus de nouveaux mots pour « Explique ! » aujourd’hui. À demain !',
  'Could not find the function': 'Lehrkraft: Bitte die neue schema.sql in Supabase ausführen (siehe ANLEITUNG.md).',
  'Anonymous sign-ins are disabled': 'Lehrkraft: Bitte in Supabase „Allow anonymous sign-ins“ aktivieren.',
  'Failed to fetch': 'Pas de connexion au serveur. Vérifie {{prüfen}} ton internet.',
};
const errText = (e) => {
  const m = e?.message || String(e);
  const k = Object.keys(ERR).find((key) => m.includes(key));
  return k ? ERR[k] : `Oups, il y a eu un problème. (${m})`;
};

/* =====================================================================
   Helfer
   ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '±0');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Deutsche Hilfen: „{{Wort}}“ in einem Text erscheint als „(Wort)“ – klein und heller (.gl in style.css).
// Ein Beobachter wandelt das überall um, egal ob der Text per innerHTML oder textContent kommt.
const GLOSS_RE = /\{\{([^{}]+)\}\}/g;
function glossify(root) {
  if (!root) return;
  if (root.nodeType === 3) root = root.parentNode;
  if (!root || !root.nodeType || !(root.textContent || '').includes('{{')) return;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const todo = [];
  while (walk.nextNode()) if (walk.currentNode.nodeValue.includes('{{')) todo.push(walk.currentNode);
  todo.forEach((n) => {
    const p = n.parentNode;
    if (!p) return;
    if (/^(OPTION|TITLE|TEXTAREA|SCRIPT|STYLE)$/.test(p.nodeName)) { n.nodeValue = n.nodeValue.replace(GLOSS_RE, '($1)'); return; }
    const frag = document.createDocumentFragment();
    n.nodeValue.split(/\{\{([^{}]+)\}\}/).forEach((part, i) => {
      if (!(i % 2)) { if (part) frag.append(part); return; }
      const s = document.createElement('span');
      s.className = 'gl'; s.lang = 'de'; s.textContent = `(${part})`;
      frag.append(s);
    });
    p.replaceChild(frag, n);
  });
}
new MutationObserver((muts) => {
  for (const m of muts) {
    if (m.type === 'characterData') glossify(m.target);
    else m.addedNodes.forEach((x) => glossify(x));
  }
}).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
glossify(document.body);
const unGloss = (s) => String(s).replace(GLOSS_RE, '($1)');   // für confirm() und Attribute

// Wochenwertung (Neustart montags) und Tages-Serie
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function mondayISO() { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDate(d); }
const todayISO = () => isoDate(new Date());
const daysText = (n) => (n === 1 ? '1 jour' : `${n} jours`);
const weekPts = (p) => (p.week_start === mondayISO() ? p.week_points || 0 : 0);
const weekBlitz = (p) => (p.week_start === mondayISO() ? p.week_blitz || 0 : 0);

const S = {
  me: null, classes: [], units: [], parts: [], players: new Map(), online: new Map(),
  scope: 'class', board: 'class', blitzScope: 'class', variant: localStorage.getItem('vd-variant') || 'blitz', tab: 'arena', out: null, incoming: null, duel: null,
  run: null, room: null, quest: null, world: null, adv: null, defi: null, game: null, focus: null, battles: [], quests: [], lobbyChan: null, dbChan: null, coll: null, groupsDone: 0,
};
const busy = () => !!(S.duel || S.out || S.run || S.room || S.quest || S.world || S.adv || S.defi || S.game);

const sb = (SUPABASE_URL.includes('DEIN-PROJEKT') ? null : createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'vokabelduell-auth' },
  realtime: { params: { eventsPerSecond: 20 } },
}));

async function rpc(fn, args = {}) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data;
}

function show(view) {
  document.body.dataset.view = view;
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === `v-${view}`));
  window.scrollTo({ top: 0 });
  Music.view(view);
}

function toast(msg, ms = 3200) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  $('#toast-root').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
}

// Volle Namen nur innerhalb der eigenen Klasse; aus anderen Klassen nur zwei Buchstaben, z. B. „Te…“
const shortName = (name) => `${[...String(name).replace(/…$/, '').trim()].slice(0, 2).join('')}…`;
const hideName = (p) => (p?.name && p.class_id !== S.me?.class_id ? { ...p, name: shortName(p.name) } : p);

function initials(name) {
  const parts = String(name).trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();
}

function avatar(p, dot = null) {
  const h = p?.hue ?? 220;
  const d = dot ? `<i class="dot ${dot}"></i>` : '';
  return `<span class="avatar" style="background:linear-gradient(135deg,hsl(${h} 60% 68%),hsl(${(h + 40) % 360} 50% 50%))">${esc(initials(p?.name || '?'))}${d}</span>`;
}

let badgeId = 0;
function badge(lvl, size = 56, glow = false) {
  const L = LEVELS[lvl];
  const id = `bg${++badgeId}`;
  return `<span class="badge ${glow ? 'glow-on' : ''}" style="width:${size}px;height:${size}px;--glow:${L.c[0]}aa" title="Niveau ${lvl + 1}: ${L.name}">
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${L.c[0]}"/><stop offset="1" stop-color="${L.c[1]}"/></linearGradient></defs>
      <path d="M50 3 L91 26 L91 74 L50 97 L9 74 L9 26 Z" fill="url(#${id})"/>
      <path d="M50 13 L82 31 L82 69 L50 87 L18 69 L18 31 Z" fill="rgba(255,255,255,.72)" stroke="rgba(255,255,255,.95)" stroke-width="1.5"/>
      ${size >= 40 ? `<circle cx="50" cy="90" r="11" fill="url(#${id})" stroke="#ffffff" stroke-width="3"/>
      <text x="50" y="94.3" font-size="12" text-anchor="middle" font-weight="900" fill="#ffffff" font-family="Nunito, sans-serif">${lvl + 1}</text>` : ''}
    </svg>
    <span class="emoji" style="font-size:${Math.round(size * 0.4)}px">${L.icon}</span>
  </span>`;
}

const unitShort = (u) => (u.unit === 0 ? "C'est parti" : u.band === 4 && u.unit >= 4 ? `Module ${'ABCD'[u.unit - 4]}` : `Unité ${u.unit}`);
function unitLong(seq) {
  const u = S.units.find((x) => x.seq === seq);
  return u ? `À plus! ${u.band} · ${unitShort(u)}` : '–';
}
/* ---------- Testmodus ---------- */
const PART_NAME = { 1: 'Volet 1', 2: 'Volet 2', 3: 'Volet 3', A: 'Approches', V: 'Vocabulaire', '*': 'unité entière' };
const testLabel = (seq, part) => `${unitLong(seq)} · ${PART_NAME[part] || part}`;
const inTest = (p) => p?.test_seq != null;
const sameTest = (a, b) => (a?.test_seq ?? null) === (b?.test_seq ?? null) && (a?.test_part ?? null) === (b?.test_part ?? null);
const className = (id) => S.classes.find((c) => c.id === id)?.name || '';

/* ---------- Punkte pro Wort und Tag begrenzt ---------- */
// richtige Antworten dieser Runde, davon ohne Punkte (Wort heute schon 3× richtig)
const RT = { correct: 0, unpaid: 0 };
const resetTally = () => { RT.correct = 0; RT.unpaid = 0; };
function tally(r) {
  if (!r?.correct) return;
  RT.correct++;
  if (r.paid === false) RT.unpaid++;
}
// Kennzeichen an der Frage: Bonuswort (⭐) oder „heute schon 3× richtig“ (0 P.)
function bonusTag(q, long = false) {
  if (q.fresh === false) return ` <span class="pill soft q-bonus" title="Ce mot était déjà juste ${WORD_DAY_MAX}× aujourd’hui">0 pt · déjà ${WORD_DAY_MAX}× aujourd’hui</span>`;
  return q.bonus > 1 ? ` <span class="pill gold q-bonus">${'⭐'.repeat(q.bonus - 1)} ${long ? `mot bonus +${q.bonus}` : `×${q.bonus}`}</span>` : '';
}

function animateNumber(el, from, to, dur = 900, fmt = (n) => n) {
  if (reduceMotion || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(Math.round(from + (to - from) * e));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// rAF-Countdown (funktioniert auch mit "Bewegung reduzieren")
function countdown(seconds, onTick, onEnd) {
  const end = performance.now() + seconds * 1000;
  let raf, stopped = false;
  const loop = (t) => {
    if (stopped) return;
    const left = Math.max(0, (end - t) / 1000);
    onTick(left / seconds, left);
    if (left <= 0) { onEnd?.(); return; }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => { stopped = true; cancelAnimationFrame(raf); };
}

/* =====================================================================
   Sound (kleiner Synthesizer – keine Dateien nötig)
   ===================================================================== */
const Sound = {
  ctx: null,
  on: localStorage.getItem('vd-sound') !== 'off',
  tone(f, dur = 0.12, type = 'sine', vol = 0.1, when = 0) {
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      const t = this.ctx.currentTime + when;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.ctx.destination);
      o.start(t); o.stop(t + dur + 0.02);
    } catch { /* kein Audio */ }
  },
  play(name, arg = 0) {
    if (!this.on) return;
    if (name === 'combo') { const f = 520 * Math.pow(2, Math.min(arg, 14) / 12); this.tone(f, 0.09, 'triangle', 0.09); this.tone(f * 1.5, 0.14, 'triangle', 0.07, 0.06); return; }
    const seq = {
      mult: [[784, 0.1, 'square', 0.06], [1047, 0.1, 'square', 0.06, 0.07], [1568, 0.3, 'triangle', 0.1, 0.14]],
      tap: [[520, 0.05, 'triangle', 0.05]],
      right: [[660, 0.1, 'triangle'], [990, 0.18, 'triangle', 0.1, 0.08]],
      wrong: [[180, 0.22, 'sawtooth', 0.06], [140, 0.25, 'sawtooth', 0.05, 0.1]],
      ping: [[880, 0.15, 'sine', 0.12], [1320, 0.25, 'sine', 0.12, 0.12], [880, 0.15, 'sine', 0.1, 0.45], [1320, 0.3, 'sine', 0.1, 0.57]],
      tick: [[700, 0.08, 'square', 0.04]],
      go: [[523, 0.12, 'square', 0.05], [784, 0.3, 'square', 0.06, 0.1]],
      win: [[523, 0.14, 'triangle'], [659, 0.14, 'triangle', 0.1, 0.12], [784, 0.14, 'triangle', 0.1, 0.24], [1047, 0.4, 'triangle', 0.12, 0.36]],
      lose: [[392, 0.2, 'triangle'], [330, 0.2, 'triangle', 0.1, 0.18], [262, 0.4, 'triangle', 0.1, 0.36]],
      level: [[523, 0.1, 'square', 0.05], [659, 0.1, 'square', 0.05, 0.08], [784, 0.1, 'square', 0.05, 0.16], [1047, 0.1, 'square', 0.05, 0.24], [1319, 0.5, 'triangle', 0.12, 0.32]],
    }[name] || [];
    seq.forEach(([f, d, ty, v, w]) => this.tone(f, d, ty, v ?? 0.1, w ?? 0));
  },
  toggle() {
    this.on = !this.on;
    localStorage.setItem('vd-sound', this.on ? 'on' : 'off');
    setSoundBtn();
    if (this.on) this.play('tap');
  },
};
function setSoundBtn() { const b = $('#btn-sound'); if (b) b.textContent = Sound.on ? '🔊' : '🔇'; }

/* =====================================================================
   Musik (im Browser erzeugt – keine Dateien, keine Lizenzen)
   Läuft nur in den Spielen, jedes Spiel hat seinen eigenen Stil.
   Standard: aus. Ein-/Ausschalten mit 🎵 (wird gemerkt).
   ===================================================================== */
const Music = (() => {
  // Akkorde = Halbtöne über dem Grundton; Muster = 16 Sechzehntel pro Takt
  const STY = {
    duel: { bpm: 118, root: 60, prog: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]],
      bass: '0...0.0.0...0.2.', bassWave: 'triangle', arp: '0.1.2.1.0.1.2.1.', arpWave: 'triangle', arpOct: 1,
      k: 'x...x...x...x...', s: '....x.......x...', h: '..x...x...x...x.', lead: 'square', leadVol: 0.05, density: 0.8, seed: 11 },
    blitz: { bpm: 148, root: 57, prog: [[0, 3, 7], [-4, 0, 3], [3, 7, 10], [-2, 2, 5]],
      bass: '0.0.0.0.0.0.0.2.', bassWave: 'sawtooth', bassCut: 700, arp: '0120120120120120', arpWave: 'square', arpOct: 1, arpVol: 0.025,
      k: 'x...x...x...x...', s: '....x.......x..x', h: 'xxxxxxxxxxxxxxxx', lead: 'square', leadVol: 0.045, density: 0.9, seed: 23 },
    boss: { bpm: 96, root: 50, prog: [[0, 3, 7], [-4, 0, 3], [-2, 2, 5], [-5, -1, 2]],
      bass: '0.0.0.0.00.0.0.0', bassWave: 'sawtooth', bassCut: 500, pad: 'sawtooth', padCut: 900,
      k: 'x.....x.x.....x.', s: '....x.......x...', h: '..x...x...x...x.', t: '............xxx.', lead: 'sawtooth', leadCut: 1800, leadVol: 0.05, density: 0.7, seed: 5 },
    quest: { bpm: 112, root: 53, prog: [[0, 4, 7], [7, 11, 14], [2, 5, 9], [5, 9, 12]],
      bass: '0..0..0.0..0..2.', bassWave: 'triangle', arp: '0.1.2.3.2.1.0.1.', arpWave: 'triangle', arpOct: 1, pad: 'triangle', padCut: 1400,
      k: 'x.....x.x.......', s: '....x.......x...', h: '..x...x...x...x.', lead: 'square', leadVol: 0.045, density: 0.75, seed: 31 },
    world: { bpm: 90, root: 60, prog: [[0, 4, 7, 11], [-3, 0, 4, 7], [5, 9, 12, 16], [7, 11, 14, 16]],
      bass: '0.......0.1.....', bassWave: 'sine', bassVol: 0.14, arp: '0.2.1.3.2.1.3.2.', arpWave: 'sine', arpOct: 1, arpVol: 0.04,
      k: 'x.......x.x.....', s: '....x.......x...', h: '..x...x...x...x.', drumVol: 0.6, lead: 'triangle', leadVol: 0.06, density: 0.55, seed: 47, swing: 0.12 },
    mot: { bpm: 76, root: 62, prog: [[0, 4, 7, 11], [-3, 0, 4, 7], [5, 9, 12, 16], [7, 11, 14, 16]],
      bass: '0.........1.....', bassWave: 'sine', bassVol: 0.12, pad: 'triangle', padCut: 1100, padVol: 0.018,
      k: 'x.........x.....', s: '....x.......x...', h: '..x...x...x...x.', drumVol: 0.4, lead: 'sine', leadVol: 0.06, density: 0.45, seed: 59, swing: 0.18 },
    expl: { bpm: 126, root: 65, prog: [[0, 4, 7], [-3, 0, 4], [2, 5, 9], [7, 11, 14]],
      bass: '0..2..0.0..2..1.', bassWave: 'square', bassCut: 900, arp: '..0...1...2...1.', arpWave: 'square', arpOct: 1, arpVol: 0.03,
      k: 'x...x...x...x...', c: '....x.......x...', h: '..x...x...x...xx', lead: 'triangle', leadVol: 0.06, density: 0.85, seed: 71, swing: 0.15 },
  };
  const RHY = ['x.x.x...x.x.x...', 'x..x..x.x.......', 'x...x.x.x...x...', 'x.x...x...x.x.x.', 'x.......x.x.x...', 'x.x.x.x.x...x...'];
  const END = ['x...x...x.......', 'x.x.x...x.......', 'x.......x.......'];
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const rng = (seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Eine Melodie über 4 Takte: Index in die Akkordtöne (immer passend), Länge in Sechzehnteln
  function phrase(seed, density) {
    const r = rng(seed);
    const out = new Array(64).fill(null);
    let idx = 2 + Math.floor(r() * 3);
    for (let b = 0; b < 4; b++) {
      const pat = (b === 3 ? END : RHY)[Math.floor(r() * (b === 3 ? END.length : RHY.length))];
      const on = [];
      for (let s = 0; s < 16; s++) if (pat[s] === 'x' && (s === 0 || r() < density)) on.push(s);
      on.forEach((s, k) => {
        const nx = k + 1 < on.length ? on[k + 1] : 16;
        idx = Math.max(0, Math.min(6, idx + [-2, -1, -1, 0, 1, 1, 2][Math.floor(r() * 7)]));
        if (b === 3 && k === on.length - 1) idx = r() < 0.5 ? 0 : 3;
        out[b * 16 + s] = { i: idx, len: Math.min(nx - s, 6) };
      });
    }
    return out;
  }

  const M = {
    on: localStorage.getItem('vd-music') === 'on',
    want: null, style: null, st: null, bus: null, timer: 0, n: 0, next: 0, noise: null, A: null, B: null,
    ctx() { return (Sound.ctx ||= new (window.AudioContext || window.webkitAudioContext)()); },

    // Welche Musik passt zur Ansicht?
    view(v) {
      const s = { duel: 'duel', blitz: 'blitz', world: 'world', adv: 'world', mot: 'mot', expl: 'expl' }[v]
        || (v === 'quest' ? (S.quest?.boss ? 'boss' : 'quest') : null);
      this.want = s;
      this.apply();
    },
    apply() {
      const s = this.on && !document.hidden ? this.want : null;
      if (s === this.style) return;
      this.stop();
      if (s) this.start(s);
    },
    start(name) {
      try {
        const c = this.ctx();
        if (c.state === 'suspended') c.resume();
        if (!this.noise) {
          this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
          const d = this.noise.getChannelData(0);
          for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        const st = STY[name];
        this.style = name; this.st = st;
        this.A = phrase(st.seed, st.density); this.B = phrase(st.seed + 101, st.density);
        const g = c.createGain(), comp = c.createDynamicsCompressor();
        g.gain.setValueAtTime(0, c.currentTime);
        g.gain.linearRampToValueAtTime(0.3, c.currentTime + 1.2);
        g.connect(comp).connect(c.destination);
        this.bus = g; this.n = 0; this.next = c.currentTime + 0.1;
        this.timer = setInterval(() => this.tick(), 25);
      } catch { this.style = null; }
    },
    stop() {
      clearInterval(this.timer); this.timer = 0;
      const g = this.bus, c = Sound.ctx;
      if (g && c) {
        g.gain.cancelScheduledValues(c.currentTime);
        g.gain.setValueAtTime(g.gain.value, c.currentTime);
        g.gain.linearRampToValueAtTime(0, c.currentTime + 0.5);
        setTimeout(() => g.disconnect(), 800);
      }
      this.bus = null; this.style = null;
    },
    toggle() {
      this.on = !this.on;
      localStorage.setItem('vd-music', this.on ? 'on' : 'off');
      if (this.on) { try { const c = this.ctx(); if (c.state === 'suspended') c.resume(); } catch { /* kein Audio */ } }
      setMusicBtn();
      this.apply();
      if (this.on && !this.want) toast('🎵 Musique activée – elle joue pendant les jeux.');
    },

    tick() {
      const c = Sound.ctx;
      if (!c || !this.bus) return;
      const dt = 60 / this.st.bpm / 4;
      if (this.next < c.currentTime - 0.2) this.next = c.currentTime + 0.05;   // nach Hänger neu ansetzen
      while (this.next < c.currentTime + 0.15) { this.step(this.n, this.next, dt); this.next += dt; this.n++; }
    },
    step(n, t, dt) {
      const st = this.st, s = n % 16, bar = Math.floor(n / 16), block = Math.floor(bar / 4);
      const ch = st.prog[bar % st.prog.length], root = st.root;
      if (s % 2 && st.swing) t += st.swing * dt;
      const dv = st.drumVol ?? 1;
      if (st.k?.[s] === 'x') this.kick(t, 0.5 * dv);
      if (st.s?.[s] === 'x') this.snare(t, 0.16 * dv);
      if (st.c?.[s] === 'x') this.clap(t, 0.2 * dv);
      if (st.h?.[s] === 'x') this.hat(t, (s % 4 === 2 ? 0.06 : 0.035) * dv);
      if (st.t?.[s] === 'x' && bar % 4 === 3) this.tom(t, 0.3 * dv, 110 - (s - 12) * 15);
      const b = st.bass[s];
      if (b && b !== '.') this.voice(root + ch[0] - 24 + (b === '1' ? 7 : b === '2' ? 12 : 0), t, dt * 1.7, st.bassWave, st.bassVol ?? 0.11, { cut: st.bassCut });
      if (st.pad && s === 0) ch.forEach((x, i) => this.voice(root + x, t, dt * 15, st.pad, st.padVol ?? 0.022, { att: 0.35, cut: st.padCut, det: i % 2 ? 6 : -6 }));
      const a = st.arp?.[s];
      if (a && a !== '.' && block % 4 !== 3) {
        const d = +a;
        this.voice(root + ch[d % ch.length] + 12 * (Math.floor(d / ch.length) + (st.arpOct || 0)), t, dt * 1.2, st.arpWave, st.arpVol ?? 0.035, { cut: 3000 });
      }
      if (block === 0) return;   // die ersten 4 Takte ohne Melodie
      const ph = block % 2 ? this.A : this.B;
      const note = ph[n % 64];
      if (note) {
        const pool = [];
        for (let o = 0; pool.length < 7; o += 12) ch.forEach((x) => pool.push(x + o));
        this.voice(root + 12 + pool[note.i], t, dt * note.len * 0.9, st.lead, st.leadVol, { cut: st.leadCut || 2600 });
      }
    },

    voice(m, t, dur, wave, vol, { att = 0.01, cut = 0, det = 0 } = {}) {
      const c = Sound.ctx, o = c.createOscillator(), g = c.createGain();
      o.type = wave; o.frequency.value = mtof(m); if (det) o.detune.value = det;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + att);
      g.gain.setTargetAtTime(0, t + Math.max(att, dur * 0.6), dur * 0.25 + 0.02);
      let src = o;
      if (cut) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; o.connect(f); src = f; }
      src.connect(g).connect(this.bus);
      o.start(t); o.stop(t + dur + 0.4);
    },
    burst(t, vol, dec, type, freq) {
      const c = Sound.ctx, n = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      n.buffer = this.noise; f.type = type; f.frequency.value = freq;
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
      n.connect(f).connect(g).connect(this.bus);
      n.start(t); n.stop(t + dec + 0.05);
    },
    kick(t, vol) {
      const c = Sound.ctx, o = c.createOscillator(), g = c.createGain();
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      o.connect(g).connect(this.bus);
      o.start(t); o.stop(t + 0.3);
    },
    tom(t, vol, f) {
      const c = Sound.ctx, o = c.createOscillator(), g = c.createGain();
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.6, t + 0.2);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      o.connect(g).connect(this.bus);
      o.start(t); o.stop(t + 0.3);
    },
    snare(t, vol) { this.burst(t, vol, 0.14, 'highpass', 1200); this.voice(55, t, 0.06, 'triangle', vol * 0.6); },
    clap(t, vol) { [0, 0.012, 0.024].forEach((d) => this.burst(t + d, vol, 0.08, 'bandpass', 1500)); },
    hat(t, vol) { this.burst(t, vol, 0.035, 'highpass', 7000); },
  };
  document.addEventListener('visibilitychange', () => M.apply());
  // iPhone: Audio darf erst nach einer Berührung starten → beim ersten Tippen freischalten
  const unlock = () => { if (M.on) { try { const c = M.ctx(); if (c.state !== 'running') c.resume(); } catch { /* kein Audio */ } } };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
  return M;
})();
function setMusicBtn() {
  $$('.btn-music').forEach((b) => {
    b.classList.toggle('is-off', !Music.on);
    b.title = Music.on ? 'Couper la musique' : 'Mettre la musique';
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-pressed', String(Music.on));
  });
}

/* =====================================================================
   Hintergrund: schwebende französische Wörter
   ===================================================================== */
function startBackground() {
  const cv = $('#bg');
  const ctx = cv.getContext('2d');
  const words = ['bonjour', 'merci', 'salut', 'la baguette', "c'est parti", 'allez !', 'super', 'bravo', 'à plus', 'le collège', 'magnifique', 'oui', 'génial', 'la victoire', 'le duel', 'champion', 'les mots', 'bien joué', 'voilà', 'courage'];
  let W, H, items;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const resize = () => {
    W = cv.width = innerWidth * dpr; H = cv.height = innerHeight * dpr;
    items = Array.from({ length: Math.round(Math.min(26, innerWidth / 50)) }, () => ({
      w: words[Math.floor(Math.random() * words.length)],
      x: Math.random() * W, y: Math.random() * H,
      s: (12 + Math.random() * 22) * dpr,
      v: (0.08 + Math.random() * 0.22) * dpr,
      a: 0.05 + Math.random() * 0.06,
      gold: Math.random() < 0.35,
    }));
  };
  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    for (const it of items) {
      ctx.font = `italic 700 ${it.s}px 'Playfair Display', Georgia, serif`;
      ctx.fillStyle = it.gold ? `rgba(168,132,60,${it.a})` : `rgba(74,98,196,${it.a})`;
      ctx.fillText(it.w, it.x, it.y);
    }
  };
  const loop = () => {
    if (!document.hidden) {
      for (const it of items) { it.y -= it.v; if (it.y < -40) { it.y = H + 40; it.x = Math.random() * W; } }
      draw();
    }
    requestAnimationFrame(loop);
  };
  resize();
  addEventListener('resize', resize);
  if (reduceMotion) draw(); else requestAnimationFrame(loop);
}

/* =====================================================================
   Konfetti
   ===================================================================== */
function confetti(n = 180) {
  if (reduceMotion) return;
  const cv = $('#confetti');
  const ctx = cv.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  const colors = ['#5f79db', '#9fb2f2', '#c2a05a', '#e8d6a6', '#ffffff', '#d0607a'];
  const ps = Array.from({ length: n }, () => ({
    x: cv.width / 2 + (Math.random() - 0.5) * cv.width * 0.3,
    y: cv.height * 0.35,
    vx: (Math.random() - 0.5) * 22 * dpr,
    vy: (-Math.random() * 18 - 6) * dpr,
    r: (4 + Math.random() * 6) * dpr,
    c: colors[Math.floor(Math.random() * colors.length)],
    rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    life: 0,
  }));
  const t0 = performance.now();
  const loop = (t) => {
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const p of ps) {
      p.vy += 0.45 * dpr; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      ctx.restore();
    }
    if (t - t0 < 3800) requestAnimationFrame(loop); else ctx.clearRect(0, 0, cv.width, cv.height);
  };
  requestAnimationFrame(loop);
}

/* =====================================================================
   Modal
   ===================================================================== */
function openModal(html, { onClose, dismissable = true } = {}) {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="card modal" role="dialog" aria-modal="true">${html}</div>`;
  if (dismissable) back.addEventListener('click', (e) => { if (e.target === back) closeModal(); });
  back._onClose = onClose;
  $('#modal-root').append(back);
  return back.firstElementChild;
}
function closeModal() {
  const m = $('#modal-root .modal-back');
  if (!m) return;
  m._stop?.();
  m._onClose?.();
  m.remove();
}
const ringSVG = () => `
  <svg viewBox="0 0 120 120"><defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c2a05a"/><stop offset="1" stop-color="#5f79db"/></linearGradient></defs>
    <circle class="track" cx="60" cy="60" r="54"/><circle class="bar" cx="60" cy="60" r="54" stroke-dasharray="339.3" stroke-dashoffset="0"/></svg>`;

/* =====================================================================
   Start / Setup
   ===================================================================== */
async function init() {
  startBackground();
  renderHeroBadges();
  setSoundBtn();
  setMusicBtn();
  document.addEventListener('click', (e) => { if (e.target.closest('.btn-music')) Music.toggle(); });
  if (!sb) return show('config');
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw error;
    }
    const [classes, units, parts] = await Promise.all([
      rpc('list_classes'), rpc('list_units'),
      rpc('list_parts').catch(() => []),   // ältere Datenbank ohne Testmodus
    ]);
    S.classes = classes || [];
    S.units = units || [];
    S.parts = parts || [];
    S.me = await rpc('get_me');
    if (S.me) enterLobby(); else showSetup();
  } catch (e) {
    console.error(e);
    show('setup');
    $('#f-new .form-error').textContent = errText(e);
  }
}

function renderHeroBadges() {
  const items = LEVELS.map((_, i) => badge(i, 54)).join('');
  $('#hero-badges').innerHTML = `<div class="track">${items}${items}</div>`;
}

function showSetup() {
  show('setup');
  const opts = '<option value="" disabled selected>Choisis ta classe…</option>' +
    S.classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $$('.class-select').forEach((s) => { s.innerHTML = opts; });
  if (!S.classes.length) $('#f-new .form-error').textContent = 'Aucune classe pour l’instant (prof : voir ANLEITUNG.md).';

  $$('#v-setup .seg-btn').forEach((b) => b.onclick = () => {
    $$('#v-setup .seg-btn').forEach((x) => x.classList.toggle('is-on', x === b));
    $('#f-new').hidden = b.dataset.mode !== 'new';
    $('#f-login').hidden = b.dataset.mode !== 'login';
    Sound.play('tap');
  });

  const fNew = $('#f-new');
  let getSeq = () => null;
  fNew.elements.namedItem('class').onchange = () => {
    const c = S.classes.find((x) => x.id === +fNew.elements.namedItem('class').value);
    getSeq = unitPicker($('.unit-picker', fNew), c.band, null);
  };
  $$('input[name=pin]').forEach((i) => i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, '').slice(0, 4); }));

  fNew.onsubmit = async (e) => {
    e.preventDefault();
    const err = $('.form-error', fNew);
    err.textContent = '';
    const seq = getSeq();
    if (!fNew.elements.namedItem('class').value) return (err.textContent = 'Choisis ta classe.');
    if (seq == null) return (err.textContent = ERR.BAD_UNIT);
    if (!/^\d{4}$/.test(fNew.elements.namedItem('pin').value)) return (err.textContent = ERR.BAD_PIN);
    const btn = $('button[type=submit]', fNew);
    btn.disabled = true;
    try {
      await rpc('register_player', {
        p_name: fNew.elements.namedItem('name').value, p_class: +fNew.elements.namedItem('class').value, p_code: fNew.elements.namedItem('code').value,
        p_pin: fNew.elements.namedItem('pin').value, p_unit_seq: seq,
      });
      S.me = await rpc('get_me');
      Sound.play('win');
      confetti(120);
      enterLobby();
      toast(`Bienvenue, ${S.me.name} ! Défie {{herausfordern}} quelqu’un ⚔️`);
    } catch (ex) { err.textContent = errText(ex); } finally { btn.disabled = false; }
  };

  const fLog = $('#f-login');
  fLog.onsubmit = async (e) => {
    e.preventDefault();
    const err = $('.form-error', fLog);
    err.textContent = '';
    if (!fLog.elements.namedItem('class').value) return (err.textContent = 'Choisis ta classe.');
    const btn = $('button[type=submit]', fLog);
    btn.disabled = true;
    try {
      const r = await rpc('login_player', { p_class: +fLog.elements.namedItem('class').value, p_name: fLog.elements.namedItem('name').value, p_pin: fLog.elements.namedItem('pin').value });
      if (!r.ok) {
        err.textContent = errText({ message: r.error }) + (r.error === 'WRONG_PIN' ? ` Encore ${r.left} essai(s).` : '');
        return;
      }
      S.me = await rpc('get_me');
      Sound.play('go');
      enterLobby();
      toast(`Re-bonjour, ${S.me.name}! 👋`);
    } catch (ex) { err.textContent = errText(ex); } finally { btn.disabled = false; }
  };
}

function unitPicker(container, band, selected) {
  let sel = selected;
  const bands = [...new Set(S.units.map((u) => u.band))].filter((b) => b <= band);
  container.innerHTML = bands.map((b) => `
    <div class="unit-band">
      <div class="unit-band-title">À plus! ${b}</div>
      <div class="unit-chips">${S.units.filter((u) => u.band === b)
        .map((u) => `<button type="button" class="chip" data-seq="${u.seq}">${unitShort(u)}</button>`).join('')}</div>
    </div>`).join('');
  const paint = () => $$('.chip', container).forEach((c) => {
    const s = +c.dataset.seq;
    c.classList.toggle('is-on', s === sel);
    c.classList.toggle('is-in', sel != null && s < sel);
  });
  container.onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    sel = +c.dataset.seq;
    paint();
    Sound.play('tap');
  };
  paint();
  return () => sel;
}

/* =====================================================================
   Lobby
   ===================================================================== */
async function enterLobby() {
  show('lobby');
  renderMe();
  bindLobbyUI();
  await loadPlayers();
  renderLists();
  subscribeLobby();
  checkPendingIncoming().finally(() => setTimeout(() => { openDailyGift(); setTimeout(remindStreak, 900); }, 500));
  loadCollection().then(() => { renderBadges(); checkAchievements(true); });
  loadFocus();
  loadBattles();
  clearInterval(S.battlePoll);
  S.battlePoll = setInterval(() => { if (!busy()) loadBattles(); }, 20000);
  loadDefis();
  loadMotBox();
  checkBingo(true);
  clearInterval(S.defiPoll);
  S.defiPoll = setInterval(() => { if (!busy() && !document.hidden) loadDefis(); }, 90000);
  if (S.me.active_duel) startDuel(S.me.active_duel, { resume: true });
}

async function loadPlayers() {
  const cols = 'id,name,class_id,points,wins,losses,draws,streak,best_streak,hue,unit_seq';
  const extra = ['test_seq,test_part', 'week_start,week_points,week_blitz,blitz_best,day_streak,last_day'];
  let data, error;
  // neueste Spalten zuerst; ältere Datenbank (schema.sql noch nicht neu ausgeführt) → weniger Spalten
  for (let k = extra.length; k >= 0; k--) {
    ({ data, error } = await sb.from('players').select([cols, ...extra.slice(0, k)].join(','))
      .order('points', { ascending: false }).limit(2000));
    if (!error) break;
  }
  if (error) { toast(errText(error)); return; }
  S.players = new Map(data.map((p) => [p.id, hideName(p)]));
}

// Sammlung / Lernstand (nur Wörter, die man schon gesehen hat)
async function loadCollection() {
  try {
    S.coll = await rpc('my_collection');
    S.groupsDone = (S.coll.groups || []).filter((g) => g.n >= VOLET_MIN && g.stable === g.n).length;
  } catch (e) { console.warn(e); }
}

let lobbyBound = false;
function bindLobbyUI() {
  if (lobbyBound) return;
  lobbyBound = true;
  $$('#v-lobby .tab').forEach((t) => t.onclick = () => switchTab(t.dataset.tab));
  $$('.scope-seg .seg-btn').forEach((b) => b.onclick = () => {
    S.scope = b.dataset.scope;
    $$('.scope-seg .seg-btn').forEach((x) => x.classList.toggle('is-on', x.dataset.scope === S.scope));
    renderLists();
    Sound.play('tap');
  });
  $('#board-seg').onclick = (e) => {
    const b = e.target.closest('.seg-btn'); if (!b) return;
    S.board = b.dataset.board; segOn('#board-seg', b); renderBoard();
  };
  $('#blitz-scope').onclick = (e) => {
    const b = e.target.closest('.seg-btn'); if (!b) return;
    S.blitzScope = b.dataset.scope; segOn('#blitz-scope', b); renderBlitzTab();
  };
  $('#btn-blitz').onclick = () => startBlitz(S.variant);
  $('#blitz-variant').onclick = (e) => {
    const b = e.target.closest('.seg-btn'); if (!b) return;
    S.variant = b.dataset.v; localStorage.setItem('vd-variant', S.variant);
    segOn('#blitz-variant', b); renderBlitzTab();
  };
  $('#collection').onclick = (e) => { const w = e.target.closest('.wchip'); if (w) openWordModal(+w.dataset.id); };
  $('#btn-sound').onclick = () => Sound.toggle();
  $('#btn-settings').onclick = openSettings;
  $('#arena-list').onclick = (e) => {
    const b = e.target.closest('[data-challenge]');
    if (b) challenge(b.dataset.challenge);
    const df = e.target.closest('[data-defi-to]');
    if (df) confirmDefi(df.dataset.defiTo);
    if (e.target.closest('[data-blitz]')) startBlitz('blitz');
  };
  $('#test-banner').onclick = (e) => {
    if (e.target.closest('[data-test-off]')) saveTest(null, null);
    if (e.target.closest('[data-vary]')) openVaryModal(false);
  };
  $('#battle-card').onclick = (e) => {
    const b = e.target.closest('[data-battle]');
    if (b) joinBattle(+b.dataset.battle);
    if (e.target.closest('#btn-battle-open')) openBattle();
  };
  $('#quest-card').onclick = (e) => {
    const b = e.target.closest('[data-quest]');
    if (b) joinQuest(+b.dataset.quest);
    if (e.target.closest('#btn-quest-open')) openQuest();
  };
  $('#btn-room-leave').onclick = leaveRoom;
}
function segOn(sel, btn) { $$(`${sel} .seg-btn`).forEach((x) => x.classList.toggle('is-on', x === btn)); Sound.play('tap'); }

function switchTab(tab) {
  S.tab = tab;
  $$('#v-lobby .tab').forEach((x) => x.classList.toggle('is-on', x.dataset.tab === tab));
  $$('#v-lobby .tab-panel').forEach((p) => p.classList.toggle('is-on', p.dataset.panel === tab));
  if (tab === 'history') renderHistory();
  if (tab === 'collection') { renderCollection(); loadCollection().then(renderCollection); }
  if (tab === 'badges') renderBadges();
  if (tab === 'blitz') renderBlitzTab();
  if (tab === 'welten') { renderWorldMap(); loadWorldMap(); }
  if (tab === 'jeux') { renderJeux(); loadDefis(); loadMotBox(); checkBingo(); }
  Sound.play('tap');
}

function renderMe() {
  const me = S.me;
  if (!me) return;
  const lvl = levelOf(me.points);
  const L = LEVELS[lvl];
  const next = LEVELS[lvl + 1];
  const frac = next ? (me.points - L.min) / (next.min - L.min) : 1;
  const dayStreak = me.streak_alive ? me.day_streak || 0 : 0;
  const el = $('#me-card');
  el.style.setProperty('--lvl-c', `${L.c[0]}66`);
  el.innerHTML = `
    ${badge(lvl, 112, true)}
    <div class="me-name">${esc(me.name)}</div>
    <div class="me-sub">Classe ${esc(me.class_name)}</div>
    <div class="lvl-name">Niveau ${lvl + 1} · ${L.name}</div>
    <div class="big-points"><span id="me-pts">${me.points}</span> <small>points</small></div>
    <div class="progress"><i style="transform:scaleX(${Math.max(0.02, frac)})"></i></div>
    <div class="next-lvl">${next ? `Encore <b>${next.min - me.points}</b> points jusqu’à ${next.icon} ${next.name}` : 'Tu es une légende ! 🌟'}</div>
    ${me.at_risk && me.missed_loss > 0 ? `<div class="streak-warn miss">📉 <b>−${me.missed_loss} points</b> : tu n’as pas joué {{nicht geübt}} pendant ${me.missed_days === 1 ? 'un jour' : `${me.missed_days} jours`}.</div>` : ''}
    ${streakBox(me)}
    <div class="stats">
      <div class="stat"><b>${me.wins}</b><span>Victoires</span></div>
      <div class="stat"><b>${me.streak}${me.streak >= 3 ? '🔥' : ''}</b><span>Série</span></div>
      <div class="stat"><b>${dayStreak}${dayStreak >= 3 ? '📅' : ''}</b><span>Jours</span></div>
      <div class="stat"><b>${me.mastered ?? 0}</b><span>Maîtrisés</span></div>
    </div>
    <button class="btn btn-blitz quick-blitz" id="btn-quick-blitz">⚡ Partie éclair · 60 s</button>
    <div class="unit-line">📚 Appris jusqu’à : <b>${esc(unitLong(me.unit_seq))}</b> <button class="link-btn" id="btn-unit">changer</button></div>
    ${!S.parts.length ? '' : inTest(me) ? `
    <div class="test-card">
      <div class="test-card-head">📝 Mode contrôle</div>
      <div class="test-card-what">${esc(testLabel(me.test_seq, me.test_part))}</div>
      <div class="test-card-actions"><button class="link-btn" id="btn-test">changer</button><button class="link-btn" id="btn-test-off">arrêter</button></div>
    </div>` : '<button class="btn btn-test" id="btn-test">📝 Préparer un contrôle {{Test}}</button>'}`;
  $('#btn-unit').onclick = openUnitModal;
  $('#btn-quick-blitz').onclick = () => startBlitz('blitz');
  if ($('#btn-heal')) $('#btn-heal').onclick = openHeal;
  if ($('#btn-test')) $('#btn-test').onclick = openTestModal;
  if ($('#btn-test-off')) $('#btn-test-off').onclick = () => saveTest(null, null);
}

/* ---------- Tages-Serie: Anzeige, Erinnerung, Booster ---------- */
const liveStreak = (me) => (me.streak_alive ? me.day_streak || 0 : 0);

// Karte mit Serie, Weg zum nächsten Booster und Warnung
function streakBox(me) {
  if (me.practiced_today === undefined) return '';   // schema.sql noch nicht aktualisiert
  const d = liveStreak(me), n = nextBoost(d);
  const from = [0, 3, 5, 7, 14, 21].filter((x) => x <= d).pop();
  const start = d >= 30 ? d - (d % 30) : from;
  const todo = !me.practiced_today;
  const dots = n - start <= 9
    ? `<div class="streak-dots" aria-hidden="true">${Array.from({ length: n - start }, (_, i) => `<i class="${start + i < d ? 'on' : start + i === d && todo ? 'now' : ''}"></i>`).join('')}<b>🎁</b></div>` : '';
  return `<div class="streak-box ${todo ? 'todo' : 'done'}">
    <div class="streak-title">${d ? `🔥 ${daysText(d)} d’affilée {{am Stück}}` : '🔥 Commence ta série !'}</div>
    ${dots}
    <div>${n - d === 1 && todo ? `Joue aujourd’hui et gagne le booster : <b>+${streakBonus(n)} points</b> !` : `Encore <b>${daysText(n - d)}</b> avant le booster <b>+${streakBonus(n)}</b>`}</div>
    ${todo ? (me.at_risk && me.points > 0 ? `<div class="streak-risk">⏰ Pas encore joué aujourd’hui – sinon, à minuit <b>−${missLoss(me.points)} points</b>${d ? ' et ta série est cassée' : ''}.</div>`
      : d ? '<div class="streak-risk">⏰ Pas encore joué aujourd’hui – sinon, ta série est cassée.</div>' : '')
      : '<div class="streak-ok">✓ Déjà joué aujourd’hui – à demain !</div>'}
    ${healLine(me, d)}
  </div>`;
}

// Heiler: alle 7 Tage am Stück einer; holt die durch verpasste Tage verlorenen Punkte zurück
function healLine(me, d) {
  if (me.heal_ready === undefined) return '';   // schema.sql noch nicht aktualisiert
  if (me.heal_ready && me.lost_pool > 0) return `<button class="btn btn-heal" id="btn-heal">💚 Potion {{Heiler}} : récupérer +${me.lost_pool} points</button>`;
  if (me.heal_ready) return '<div class="streak-heal">💚 Potion {{Heiler}} prête – si un jour tu oublies de jouer.</div>';
  return `<div class="streak-heal">💚 Encore ${daysText(7 - (d % 7))} avant la potion {{Heiler}}${me.lost_pool > 0 ? ` : récupérer <b>${me.lost_pool} points perdus</b>` : ''}</div>`;
}

function openHeal() {
  if (busy()) return;
  const m = openModal(`
    <div class="levelup">
      <div style="font-size:4rem;line-height:1">💚</div>
      <h2>Utiliser la potion {{Heiler}} ?</h2>
      <p>Tu récupères <b>+${S.me.lost_pool} points</b>, perdus pendant les jours sans jeu.</p>
      <p class="muted small">Ça marche une fois. Prochaine potion : après 7 jours d’affilée.</p>
      <div class="actions"><button class="btn btn-ghost" data-x>Garder {{aufheben}}</button><button class="btn btn-heal" data-go>Récupérer</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-go]', m).onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const before = levelOf(S.me.points);
      const got = await rpc('use_heal');
      S.me = await rpc('get_me');
      closeModal();
      renderMe();
      loadPlayers().then(renderLists);
      const now = levelOf(S.me.points);
      if (now > before) levelUp(now); else { Sound.play('level'); confetti(); }
      toast(`💚 +${got} points récupérés !`, 4500);
    } catch (err) { closeModal(); toast(errText(err)); }
  };
}

// Einmal am Tag beim Öffnen der Lobby an die Serie erinnern (nie über ein anderes Fenster oder Spiel)
function remindStreak() {
  const me = S.me;
  if (!me || me.practiced_today !== false || busy() || me.active_duel) return;
  if ($('#modal-root .modal-back') || !$('#v-lobby').classList.contains('is-active')) return;
  const key = `vd-remind-${me.id}`;
  try { if (localStorage.getItem(key) === todayISO()) return; localStorage.setItem(key, todayISO()); } catch { return; }
  const d = liveStreak(me), n = nextBoost(d);
  const m = openModal(`
    <div class="levelup">
      <div style="font-size:4rem;line-height:1">🔥</div>
      <h2>${d ? `${daysText(d)} d’affilée !` : 'Commence ta série aujourd’hui !'}</h2>
      <p>${n - d === 1 ? `Ton booster t’attend aujourd’hui : <b>+${streakBonus(n)} points</b> !` : `${d ? 'Continue' : 'Joue chaque jour'} : après <b>${n} jours d’affilée</b>, tu gagnes <b>+${streakBonus(n)} points</b>.`}</p>
      <p class="muted small">60 secondes suffisent – une seule bonne réponse compte déjà.</p>
      <div class="actions"><button class="btn btn-ghost" data-x>Plus tard</button><button class="btn btn-blitz" data-go>⚡ C’est parti !</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-go]', m).onclick = () => startBlitz();
}

// Hat diese Runde die Serie verlängert und einen Booster ausgelöst? → Punkte, sonst 0
const boostSince = (before) => (S.me.practiced_today && before.practiced_today === false ? streakBonus(S.me.day_streak) : 0);

function showBoost(days, pts) {
  const n = nextBoost(days);
  const m = openModal(`
    <div class="levelup">
      <div style="font-size:4.5rem;line-height:1">🎁</div>
      <p class="muted" style="font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin:16px 0 0">Booster de série !</p>
      <h2>🔥 ${days} jours d’affilée : +${pts} points</h2>
      ${days % 7 === 0 && S.me.heal_ready ? `<p>💚 Ta <b>potion</b> {{Heiler}} est prête${S.me.lost_pool > 0 ? ` : récupère <b>${S.me.lost_pool} points perdus</b> dans le menu !` : '.'}</p>` : ''}
      <p class="muted">Prochain booster après ${n} jours : +${streakBonus(n)}. Continue comme ça !</p>
      <div class="actions single"><button class="btn btn-gold" data-x>Merci !</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
  Sound.play('level');
  confetti(240);
}

// Tagesgeschenk: beim Öffnen ein Mal pro Tag, vier Geschenke, eins anklicken, immer ein Preis
function openDailyGift() {
  const me = S.me;
  if (!me || !me.gift_available || busy() || me.active_duel) return;
  if ($('#modal-root .modal-back') || !$('#v-lobby').classList.contains('is-active')) return;
  let claimed = false;
  const m = openModal(`
    <div class="levelup">
      <div style="font-size:3.4rem;line-height:1">🎉</div>
      <h2>Content de te revoir ! {{Wie schön, dich zu sehen}}</h2>
      <p>Comme récompense, tu as une chance de gagner <b>jusqu’à 100 points</b> en plus ! Choisis un cadeau {{Geschenk}} :</p>
      <div class="gift-grid">${[0, 1, 2, 3].map((i) => `<button class="gift-box" data-gift="${i}" aria-label="Cadeau ${i + 1}"><span class="gift-icon">🎁</span></button>`).join('')}</div>
      <p class="muted small gift-hint">&nbsp;</p>
      <div class="actions single" hidden><button class="btn btn-gold" data-x>Merci !</button></div>
    </div>`);
  $$('.gift-box', m).forEach((btn) => btn.onclick = async () => {
    if (claimed) return;
    claimed = true;
    $$('.gift-box', m).forEach((b) => { b.disabled = true; });
    btn.classList.add('is-open');
    Sound.play('tap');
    let amount;
    try { amount = await rpc('claim_daily_gift'); }
    catch (e) { closeModal(); toast(errText(e)); return; }
    S.me.gift_available = false;
    S.me.points += amount;
    btn.querySelector('.gift-icon').textContent = amount >= 100 ? '🏆' : '✨';
    $('.gift-hint', m).innerHTML = `<b>+${amount} points !</b>`;
    $('.actions', m).hidden = false;
    $('[data-x]', m).onclick = closeModal;
    renderMe();
    loadPlayers().then(renderLists);
    Sound.play(amount >= 100 ? 'level' : 'win');
    confetti(amount >= 100 ? 240 : 140);
  });
}

let renderTimer;
function renderListsSoon() { clearTimeout(renderTimer); renderTimer = setTimeout(renderLists, 120); }
function renderLists() {
  renderArena(); renderBattles(); renderQuests(); renderBoard(); renderLadder();
  if (S.tab === 'blitz') renderBlitzTab();
}

function scopedPlayers() {
  const all = [...S.players.values()];
  return S.scope === 'class' ? all.filter((p) => p.class_id === S.me.class_id) : all;
}

function stakesFor(opp) {
  const my = levelOf(S.me.points), ol = levelOf(opp.points);
  return { win: pointsDelta(my, ol, 'win'), loss: pointsDelta(my, ol, 'loss') };
}

function renderArena() {
  const testing = inTest(S.me);
  const others = scopedPlayers().filter((p) => p.id !== S.me.id);
  const list = others.filter((p) => sameTest(p, S.me));   // nur gleicher Modus / gleicher Test
  const elsewhere = others.filter((p) => !sameTest(p, S.me) && S.online.get(p.id)).length;
  $('#arena-title').textContent = testing ? 'Qui prépare le même contrôle ?' : 'Qui veux-tu défier {{herausfordern}} ?';
  $('#test-banner').hidden = !testing;
  if (testing) $('#test-banner').innerHTML = `📝 <b>Mode contrôle :</b> ${esc(testLabel(S.me.test_seq, S.me.test_part))} – tu joues seulement contre des élèves avec le même volet. <button class="link-btn" data-test-off>Arrêter le mode contrôle</button>${focusLine()}`;
  const status = (p) => S.online.get(p.id);
  list.sort((a, b) => {
    const sa = status(a) ? (status(a) === 'idle' ? 0 : 1) : 2;
    const sb2 = status(b) ? (status(b) === 'idle' ? 0 : 1) : 2;
    return sa - sb2 || b.points - a.points;
  });
  const onlineCount = list.filter((p) => status(p)).length;
  const rows = list.map((p, i) => {
    const st = status(p);
    const lvl = levelOf(p.points);
    const k = stakesFor(p);
    const dot = st === 'idle' ? 'on' : st ? 'busy' : null;
    const higher = lvl > levelOf(S.me.points);
    return `<div class="p-row ${st === 'idle' ? 'is-online' : ''}" style="animation-delay:${Math.min(i, 12) * 30}ms">
      ${avatar(p, dot || '')}
      <div class="p-info">
        <div class="p-name">${esc(p.name)}</div>
        <div class="p-meta">${badge(lvl, 22)} ${LEVELS[lvl].name} · ${p.points} pts
          ${S.scope === 'all' ? `· ${esc(className(p.class_id))}` : ''}
          ${p.streak >= 3 ? `<span class="hot">🔥 ${p.streak} victoires de suite</span>` : ''}
          ${higher ? '<span class="hot">⭐ Adversaire bonus</span>' : ''}</div>
      </div>
      <div class="stakes"><span class="pill good" title="si tu gagnes">${signed(k.win)}</span><span class="pill bad" title="si tu perds">${signed(k.loss)}</span></div>
      ${st !== 'idle' && p.class_id === S.me.class_id
        ? `<button class="btn-challenge defi" data-defi-to="${p.id}" title="Envoyer un défi : ${esc(p.name)} jouera les mêmes questions plus tard">📨 Défi</button>`
        : `<button class="btn-challenge" data-challenge="${p.id}" ${st === 'idle' ? '' : 'disabled'}>${st === 'idle' ? '⚔️ Défier' : st ? 'en duel' : 'hors ligne'}</button>`}
    </div>`;
  }).join('');
  const who = S.scope === 'class' ? 'de ta classe ' : '';
  const emptyMsg = testing
    ? `Personne ${who}n’est en ligne pour <b>${esc(testLabel(S.me.test_seq, S.me.test_part))}</b>.<br>Dis à tes camarades de toucher « 📝 Préparer un contrôle » et de choisir le même volet !`
    : `Personne ${who}n’est en ligne.<br>Préviens {{Bescheid sagen}} tes camarades – à deux, c’est plus drôle ! 😉`;
  const soloBtn = '<div class="empty-actions"><button class="btn btn-blitz" data-blitz>⚡ Jouer seul·e : partie éclair</button></div>';
  const note = elsewhere ? `<p class="muted small arena-note">${elsewhere} ${elsewhere === 1 ? 'personne est' : 'personnes sont'} en ligne, ${testing ? 'mais pas dans ton mode contrôle' : 'mais en mode contrôle'}.</p>` : '';
  $('#arena-list').innerHTML = (onlineCount ? '' : `<div class="empty">${emptyMsg}${soloBtn}</div>`) + (rows || '') + note;
}

/* ---------- Ranglisten ---------- */
// Klassenansicht: voller Name. Schulweite Ranglisten: alle nur als Kürzel (die Klasse steht daneben)
const boardName = (p, school) => `${esc(school ? shortName(p.name) : p.name)}${school && p.id === S.me.id ? ' (toi)' : ''}`;

function boardRow(p, i, value, meta, school) {
  return `<li class="${p.id === S.me.id ? 'me' : ''}">
    <span class="rank">${i}</span>
    ${badge(levelOf(p.points), 34)}
    <span class="p-info"><span class="p-name">${boardName(p, school)}</span><span class="p-meta">${meta}</span></span>
    <span class="pts">${value}</span>
  </li>`;
}

function renderBoard() {
  if (S.board === 'cup') return renderCup();
  $('#board-wrap').classList.remove('cup');
  const all = [...S.players.values()];
  let list, val;
  if (S.board === 'week') {
    list = all.filter((p) => weekPts(p) > 0).sort((a, b) => weekPts(b) - weekPts(a));
    val = weekPts;
  } else {
    list = all.filter((p) => S.board === 'all' || p.class_id === S.me.class_id).sort((a, b) => b.points - a.points || b.wins - a.wins);
    val = (p) => p.points;
  }
  const school = S.board !== 'class';
  const top = list.slice(0, 3);
  const order = [top[1], top[0], top[2]];
  const cls = ['r2', 'r1', 'r3'];
  const rank = [2, 1, 3];
  $('#podium').innerHTML = list.length ? order.map((p, i) => p ? `
    <div class="podium-slot ${cls[i]}">
      ${badge(levelOf(p.points), i === 1 ? 64 : 50, i === 1)}
      <div class="p-name">${boardName(p, school)}</div>${school ? `<div class="muted small">${esc(className(p.class_id))}</div>` : ''}
      <div class="podium-pts">${val(p)} pts</div>
      <div class="podium-block">${rank[i]}</div>
    </div>` : '<div></div>').join('') : '';
  const meta = (p) => `${LEVELS[levelOf(p.points)].name}${S.board !== 'class' ? ` · ${esc(className(p.class_id))}` : ''} · ${p.wins} Siege`;
  $('#board').innerHTML = list.length
    ? list.slice(3, 80).map((p, i) => boardRow(p, i + 4, val(p), meta(p), school)).join('')
    : '<div class="empty">Personne n’a encore de points cette semaine – sois le premier ou la première ! ⚡</div>';
}

// Klassen-Cup: durchschnittliche Wochenpunkte pro angemeldeter Person
function renderCup() {
  const all = [...S.players.values()];
  const rows = S.classes.map((c) => {
    const ps = all.filter((p) => p.class_id === c.id);
    const sum = ps.reduce((s, p) => s + weekPts(p), 0);
    return { c, n: ps.length, active: ps.filter((p) => weekPts(p) > 0).length, avg: ps.length ? sum / ps.length : 0 };
  }).filter((r) => r.n > 0).sort((a, b) => b.avg - a.avg);
  const max = Math.max(1, ...rows.map((r) => r.avg));
  $('#board-wrap').classList.add('cup');
  $('#podium').innerHTML = '<p class="muted small cup-note">On compte la <b>moyenne</b> {{Durchschnitt}} par élève inscrit·e – chaque partie compte pour votre classe ! On recommence chaque lundi.</p>';
  $('#board').innerHTML = rows.length ? rows.map((r, i) => `
    <li class="cup-row ${r.c.id === S.me.class_id ? 'me' : ''}">
      <span class="rank">${['🥇', '🥈', '🥉'][i] || i + 1}</span>
      <span class="cup-name">${esc(r.c.name)}</span>
      <span class="cup-bar"><i style="transform:scaleX(${Math.max(0.02, r.avg / max)})"></i><em>${r.active} actifs sur ${r.n}</em></span>
      <span class="pts">${r.avg.toFixed(1)}</span>
    </li>`).join('') : '<div class="empty">Pas encore de données.</div>';
}

/* ---------- Blitz-Tab ---------- */
function renderBlitzTab() {
  const me = S.me;
  const list = [...S.players.values()]
    .filter((p) => (S.blitzScope === 'all' || p.class_id === me.class_id) && weekBlitz(p) > 0)
    .sort((a, b) => weekBlitz(b) - weekBlitz(a));
  const myRank = list.findIndex((p) => p.id === me.id) + 1;
  const v = RUN_MODES[S.variant] ? S.variant : 'blitz';
  $$('#blitz-variant .seg-btn').forEach((x) => x.classList.toggle('is-on', x.dataset.v === v));
  $('#blitz-desc').innerHTML = {
    blitz: 'Seul·e, pendant 60 secondes : le plus de mots possible. Chaque bonne réponse rapporte des points (jusqu’à 20 parties par jour). Cinq justes de suite ⇒ <b>×2</b>, dix de suite ⇒ <b>×3</b>. Une erreur – plus de combo.',
    survie: 'Trois vies {{Leben}}, <b>10 secondes</b> par mot. Une erreur – ou trop lent·e – coûte {{kostet}} une vie. Ton record : le plus de bonnes réponses.',
    risque: '90 secondes. Avant chaque mot, tu choisis ta mise {{Einsatz}} : <b>×1</b>, <b>×2</b> ou <b>×3</b>. Juste ⇒ points × mise. Faux ⇒ tu perds {{verlierst}} ta mise.',
  }[v];
  $('#btn-blitz').textContent = { blitz: '⚡ C’est parti – 60 secondes !', survie: '❤️ C’est parti – 3 vies !', risque: '🎲 C’est parti – 90 secondes !' }[v];
  $('#blitz-stats').innerHTML = `
    <div class="stat"><b>${me[RUN_MODES[v].best] || 0}</b><span>Record${v === 'blitz' ? '' : ` ${RUN_MODES[v].icon}`}</span></div>
    <div class="stat"><b>${weekBlitz(S.players.get(me.id) || me)}</b><span>Cette semaine</span></div>
    <div class="stat"><b>${myRank ? `#${myRank}` : '–'}</b><span>Place (semaine)</span></div>`;
  $('#blitz-mode-note').innerHTML = inTest(me)
    ? `Seulement des mots de ton contrôle : <b>${esc(testLabel(me.test_seq, me.test_part))}</b>.`
    : `Des mots jusqu’à <b>${esc(unitLong(me.unit_seq))}</b>. Les mots que tu ne maîtrises pas encore reviennent plus souvent.`;
  $('#blitz-board').innerHTML = list.length
    ? list.slice(0, 50).map((p, i) => boardRow(p, i + 1, weekBlitz(p), `${S.blitzScope === 'all' ? `${esc(className(p.class_id))} · ` : ''}Rekord ${p.blitz_best || 0}`, S.blitzScope === 'all')).join('')
    : '<div class="empty">Pas encore de record cette semaine. À toi de jouer ! ⚡</div>';
}

function renderLadder() {
  const my = levelOf(S.me.points);
  $('#ladder').innerHTML = LEVELS.map((L, i) => ({ L, i })).reverse().map(({ L, i }) => {
    const count = scopedPlayers().filter((p) => levelOf(p.points) === i).length;
    return `<li class="${i <= my ? 'reached' : ''} ${i === my ? 'current' : ''}">
      ${badge(i, 46, i === my)}
      <div><div class="l-name">${L.name}${i === my ? '<span class="you">TOI</span>' : ''}</div>
        <div class="muted small">${count} ${count === 1 ? 'personne' : 'personnes'}</div></div>
      <div class="l-min">${L.min} pts</div>
    </li>`;
  }).join('');
}

async function renderHistory() {
  const box = $('#history');
  box.innerHTML = '<p class="muted">Chargement…</p>';
  try {
    const h = await rpc('my_history');
    box.innerHTML = h.length ? h.slice(0, 40).map((r) => r.kind === 'aventure' ? `
      <div class="h-row">
        <span class="h-res world">${esc(r.icon || '📜')}</span>
        <div><b>📜 ${esc(r.title)}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${esc(unitLong(r.seq))} · ${r.correct} sur ${r.n} du premier coup</div></div>
        <span class="h-score w-hstars" aria-label="${r.stars} étoiles sur 3">${starStr(r.stars)}</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : r.kind === 'world' ? `
      <div class="h-row">
        <span class="h-res world">${(STATIONS[r.station] || STATIONS.markt).icon}</span>
        <div><b>${(STATIONS[r.station] || STATIONS.markt).name} · ${esc(unitLong(r.seq))}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${r.correct} justes sur ${r.n}${r.almost ? ` · ${r.almost} presque` : ''}</div></div>
        <span class="h-score w-hstars" aria-label="${r.stars} étoiles sur 3">${starStr(r.stars)}</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : r.kind === 'quest' && r.game === 'boss' ? `
      <div class="h-row">
        <span class="h-res quest">${r.won ? '🏆' : bossOf(r.id).icon}</span>
        <div><b>Le Boss · ${r.won ? 'battu !' : 'il s’est échappé'}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${esc(bossOf(r.id).name)} · ${r.correct} justes${r.test_seq != null ? ` · 📝 ${esc(testLabel(r.test_seq, r.test_part))}` : ''}</div></div>
        <span class="h-score">${r.gold} dégâts</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : r.kind === 'blitz' ? `
      <div class="h-row">
        <span class="h-res blitz">⚡</span>
        <div><b>Partie éclair · ${r.correct} justes</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · meilleur combo ${r.best}${r.test_seq != null ? ` · 📝 ${esc(testLabel(r.test_seq, r.test_part))}` : ''}</div></div>
        <span class="h-score">${r.my_score} pts</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : r.kind === 'quest' ? `
      <div class="h-row">
        <span class="h-res quest">${['🥇', '🥈', '🥉'][r.place - 1] || '💰'}</span>
        <div><b>Chasse au trésor · ${r.place}e place sur ${r.n}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${r.correct} justes${r.by_teacher ? ' · 🎓 avec la classe' : ''}${r.test_seq != null ? ` · 📝 ${esc(testLabel(r.test_seq, r.test_part))}` : ''}</div></div>
        <span class="h-score">${r.gold} or</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : r.kind === 'battle' ? `
      <div class="h-row">
        <span class="h-res battle">${['🥇', '🥈', '🥉'][r.place - 1] || '⚡'}</span>
        <div><b>Bataille éclair · ${r.place}e place sur ${r.n}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${r.correct} justes${r.test_seq != null ? ` · 📝 ${esc(testLabel(r.test_seq, r.test_part))}` : ''}</div></div>
        <span class="h-score">${r.my_score} pts</span>
        <span class="pill ${r.delta > 0 ? 'good' : 'soft'}">${signed(r.delta ?? 0)}</span>
      </div>` : `
      <div class="h-row">
        <span class="h-res ${r.result}">${r.result === 'win' ? 'V' : r.result === 'loss' ? 'D' : 'N'}</span>
        <div><b>contre ${esc(r.opp_name)}</b><div class="muted small">${new Date(r.finished_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}${r.test_seq != null ? ` · 📝 ${esc(testLabel(r.test_seq, r.test_part))}` : ''}</div></div>
        <span class="h-score">${r.my_score} : ${r.opp_score}</span>
        <span class="pill ${r.delta > 0 ? 'good' : r.delta < 0 ? 'bad' : 'soft'}">${signed(r.delta)}</span>
      </div>`).join('') : '<div class="empty">Rien joué pour l’instant. Va dans l’arène, en partie éclair ou dans les mondes ! ⚔️⚡🌍</div>';
  } catch (e) { box.innerHTML = `<p class="muted">${esc(errText(e))}</p>`; }
}

/* ---------- Sammlung ----------
   Zeigt Fortschritt pro Unité/Volet als Zahlen und nur die Wörter, die man im Spiel
   schon gesehen hat – die vollständige À-plus!-Liste wird nie angezeigt (Lizenz). */
const wordState = (w) => (w.ok >= MASTER ? 's3' : w.ok > 0 ? 's1' : 's0 tried');
function renderCollection() {
  const box = $('#collection');
  if (!S.coll) { box.innerHTML = '<p class="muted">Chargement…</p>'; return; }
  const me = S.me;
  const groups = S.coll.groups || [];
  const words = S.coll.words || [];
  const total = groups.reduce((s, g) => s + g.n, 0);
  const stable = groups.reduce((s, g) => s + g.stable, 0);
  const seqs = [...new Set(groups.map((g) => g.seq))].sort((a, b) => b - a);
  const focus = inTest(me) ? me.test_seq : me.unit_seq;
  box.innerHTML = `
    <div class="coll-sum">
      <div class="coll-ring" style="--p:${total ? stable / total : 0}"><b>${total ? Math.round((100 * stable) / total) : 0}%</b></div>
      <div><b>${stable} sur ${total}</b> mots maîtrisés · ${words.length} déjà découverts {{entdeckt}}
        <div class="muted small">${S.groupsDone ? `🎯 ${plural(S.groupsDone, 'Volet', 'Volets')} complet(s) !` : 'Maîtrise un volet entier – tu gagnes un succès {{Erfolg}}.'}</div></div>
    </div>` + seqs.map((seq) => {
    const gs = groups.filter((g) => g.seq === seq);
    const u = S.units.find((x) => x.seq === seq);
    const n = gs.reduce((s, g) => s + g.n, 0);
    const m = gs.reduce((s, g) => s + g.stable, 0);
    const ws = words.filter((w) => w.seq === seq).sort((a, b) => a.ok - b.ok || b.ko - a.ko);
    const hidden = n - ws.length;
    const isFocus = seq === focus;
    const parts = gs.some((g) => g.part) ? `<div class="coll-parts">${gs.map((g) => `
      <span class="cpart ${g.stable === g.n ? 'done' : ''}">${esc(g.part ? PART_NAME[g.part] || g.part : 'sans volet')} <b>${g.stable}/${g.n}</b></span>`).join('')}</div>` : '';
    return `<section class="coll-group ${isFocus ? 'is-mode' : ''} ${ws.length ? '' : 'empty-group'}">
      <header><div><span class="coll-band">À plus! ${u?.band ?? ''}</span> <b>${u ? esc(unitShort(u)) : seq}</b>${isFocus ? ` <span class="pill soft">${inTest(me) ? 'ton contrôle' : 'actuel'}</span>` : ''}</div>
        <span class="coll-prog"><i style="transform:scaleX(${n ? m / n : 0})"></i></span><span class="muted small">${m}/${n}</span></header>
      ${parts}
      ${ws.length ? `<div class="wgrid">${ws.map((w) => `<button class="wchip ${wordState(w)}" data-id="${w.id}" title="${esc(w.de)}">${esc(w.fr)}${w.ok > 0 && w.ok < MASTER ? `<span class="pips">${'●'.repeat(w.ok)}${'○'.repeat(MASTER - w.ok)}</span>` : ''}</button>`).join('')}</div>` : ''}
      ${hidden > 0 ? `<p class="muted small coll-hidden">🔒 ${plural(hidden, 'mot', 'mots')} pas encore découverts – ils apparaissent ici dès que tu les rencontres dans le jeu.</p>` : ''}
    </section>`;
  }).join('');
}

function openWordModal(id) {
  const w = S.coll?.words?.find((x) => x.id === id);
  if (!w) return;
  const state = w.ok >= MASTER ? '✅ maîtrisé' : w.ok > 0 ? `encore ${MASTER - w.ok}× juste pour « maîtrisé »` : 'seulement faux jusqu’ici – courage !';
  const m = openModal(`
    <div class="term-modal">
      <p class="wiz-kicker">${esc(unitLong(w.seq))}${w.part ? ` · ${esc(PART_NAME[w.part] || w.part)}` : ''}</p>
      <h2>${esc(w.fr)}</h2>
      <p class="term-def">${esc(w.de)}</p>
      <div class="term-stats"><span class="pill good">${w.ok}× juste</span><span class="pill bad">${w.ko}× faux</span></div>
      <p class="muted small">${state}</p>
      <div class="actions single"><button class="btn btn-ghost" data-x>Fermer</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
}

/* ---------- Erfolge ---------- */
function renderBadges() {
  const m = S.me;
  if (!m) return;
  const done = ACH.filter((a) => (a.val(m) || 0) >= a.goal).length;
  $('#badge-count').textContent = `${done} / ${ACH.length}`;
  $('#ach-grid').innerHTML = ACH.map((a) => {
    const v = Math.min(a.goal, a.val(m) || 0);
    const ok = v >= a.goal;
    return `<div class="ach ${ok ? 'done' : ''}">
      <div class="ach-icon">${a.icon}</div>
      <div class="ach-txt"><b>${a.name}</b><span>${a.desc}</span>
        ${ok ? '<em>✓ réussi</em>' : `<div class="ach-bar"><i style="transform:scaleX(${Math.max(0.03, v / a.goal)})"></i></div><em>${v} / ${a.goal}</em>`}</div>
    </div>`;
  }).join('');
}
// Neue Erfolge seit dem letzten Mal (gemerkt im Browser). Beim allerersten Laden ohne Feier.
function checkAchievements(silentFirst = false) {
  if (!S.me) return [];
  const key = `vd-ach-${S.me.id}`;
  const now = ACH.filter((a) => (a.val(S.me) || 0) >= a.goal).map((a) => a.id);
  const seenRaw = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify(now));
  if (seenRaw == null && silentFirst) return [];
  const seen = new Set(JSON.parse(seenRaw || '[]'));
  return ACH.filter((a) => now.includes(a.id) && !seen.has(a.id));
}
function showAchievements(list) {
  if (!list?.length) return;
  const m = openModal(`
    <div class="levelup">
      <div class="ach-pop">${list.map((a) => `<span>${a.icon}</span>`).join('')}</div>
      <p class="muted" style="font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin:16px 0 0">${list.length === 1 ? 'Nouveau succès !' : `${list.length} nouveaux succès !`}</p>
      ${list.map((a) => `<h2>${a.name}</h2><p class="muted">${a.desc}</p>`).join('')}
      <div class="actions single"><button class="btn btn-gold" data-x>Super ! 💪</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
  Sound.play('level');
  confetti(160);
}

function openUnitModal() {
  const m = openModal(`
    <h2>Jusqu’où avez-vous appris ?</h2>
    <p class="muted small">En duel, il n’y a que des mots que vous avez appris <b>tous les deux</b>. Les mots des tomes {{Bände}} suivants rapportent plus : À plus! 2–3 <b>+2</b>, À plus! 4 <b>+3</b> par bonne réponse.</p>
    <div class="unit-picker" style="text-align:left;margin-top:14px"></div>
    <div class="actions"><button class="btn btn-ghost" data-x>Annuler</button><button class="btn btn-primary" data-ok>Enregistrer</button></div>`);
  const get = unitPicker($('.unit-picker', m), S.me.band, S.me.unit_seq);
  $('[data-x]', m).onclick = closeModal;
  $('[data-ok]', m).onclick = async () => {
    try {
      await rpc('set_unit', { p_unit_seq: get() });
      S.me.unit_seq = get();
      closeModal();
      renderMe();
      toast('Enregistré ✅');
    } catch (e) { toast(errText(e)); }
  };
}

async function saveTest(seq, part) {
  try {
    await rpc('set_test', { p_seq: seq, p_part: part });
    S.me = { ...S.me, test_seq: seq, test_part: part };
    S.players.set(S.me.id, { ...S.players.get(S.me.id), test_seq: seq, test_part: part });
    closeModal();
    renderMe();
    renderLists();
    Sound.play(seq == null ? 'tap' : 'go');
    loadFocus();
    toast(seq == null ? 'Mode contrôle terminé – tu es de retour dans l’arène normale.' : `📝 Mode contrôle : ${testLabel(seq, part)}`);
  } catch (e) { toast(errText(e)); }
}

/* ---------- „Üb mal was anderes“ ----------
   Pro Wort gibt es höchstens 3× am Tag Punkte. Bringt eine Runde überwiegend Wörter ohne Punkte,
   schlägt das Spiel andere Volets bzw. eine ältere Unité zum Auffrischen vor (my_focus in schema.sql). */
async function loadFocus() {
  if (!S.me) return null;
  try { S.focus = await rpc('my_focus'); } catch { S.focus = null; }   // ältere Datenbank: einfach nichts anzeigen
  if (!busy()) renderArena();
  return S.focus;
}
const mixSince = (before) => (S.me.mix_day === todayISO() && before.mix_day !== todayISO() ? MIX_BONUS : 0);
const varyKey = () => `vd-vary-${S.me.id}`;
const varyScope = () => `${todayISO()}|${S.me.test_seq ?? ''}|${S.me.test_part ?? ''}`;
// nach einer Runde: mindestens 4 richtige, davon die Hälfte ohne Punkte – höchstens einmal pro Tag und Modus
const needVary = () => RT.correct >= 4 && RT.unpaid * 2 >= RT.correct && localStorage.getItem(varyKey()) !== varyScope();

// Zeile im Testtraining-Banner: wie viele Wörter des Volets bringen heute noch Punkte?
function focusLine() {
  const sc = S.focus?.scope;
  if (!sc?.words || !inTest(S.me)) return '';
  const frac = sc.open / sc.words;
  return `<div class="focus-line ${frac <= 0.3 ? 'done' : ''}">
    <span class="focus-bar"><i style="transform:scaleX(${Math.max(0.02, frac)})"></i></span>
    <span>Encore des points aujourd’hui pour <b>${sc.open}</b> mots sur ${sc.words}</span>
    ${frac <= 0.3 ? '<b>💪 C’est bon pour aujourd’hui !</b> <button class="link-btn" data-vary>Change un peu</button>' : ''}
  </div>`;
}

async function openVaryModal(auto) {
  if (auto) localStorage.setItem(varyKey(), varyScope());
  const f = (await loadFocus()) || S.focus || {};
  const testing = inTest(S.me);
  const sc = f.scope;
  const label = (x) => (x.part === '*' ? `${unitLong(x.seq)} (ganze Unité)` : `${unitLong(x.seq)} · ${PART_NAME[x.part] || x.part}`);
  const items = (f.suggest || []).map((x) => `
    <button class="vary-item" data-seq="${x.seq}" data-part="${esc(x.part)}">
      <span class="vary-ic">${x.kind === 'refresh' ? '🔁' : '📘'}</span>
      <span><b>${x.kind === 'refresh' ? `réviser ${esc(unitLong(x.seq))}` : esc(label(x))}</b>
        <small>${x.kind === 'refresh' && x.stale ? `${x.stale} mots pas vus depuis longtemps · ` : ''}${x.stable} maîtrisés sur ${x.words} · ${x.open} rapportent des points aujourd’hui</small></span>
    </button>`);
  if (testing) {
    items.push(`<button class="vary-item" data-normal>
      <span class="vary-ic">🎲</span><span><b>Entraînement normal</b><small>tout mélangé jusqu’à ${esc(unitLong(S.me.unit_seq))}</small></span></button>`);
  }
  const mix = f.mix || {};
  const m = openModal(`
    <div class="vary">
      <h2>💪 ${auto ? 'C’est bon pour aujourd’hui !' : 'Change un peu'}</h2>
      <p class="muted">${auto ? `Beaucoup de ces mots étaient déjà justes ${WORD_DAY_MAX}× aujourd’hui – ils ne rapportent plus de points. ` : ''}Chaque mot rapporte des points ${WORD_DAY_MAX}× par jour au maximum. Demain, ils comptent à nouveau.
        ${testing && sc?.words ? `<br>Dans ton volet, <b>${sc.open} mots sur ${sc.words}</b> rapportent encore des points aujourd’hui.` : ''}</p>
      <div class="vary-list">${items.join('') || '<p class="muted">Pas de proposition pour l’instant – demain, tous les mots comptent à nouveau.</p>'}</div>
      <p class="vary-mix ${mix.done ? 'ok' : ''}">🎨 <b>Bonus variété</b> {{Abwechslung}} : ${mix.done
    ? `déjà réussi aujourd’hui (+${MIX_BONUS}) ✓`
    : `10 bonnes réponses dans 2 volets différents ⇒ +${MIX_BONUS} points. Aujourd’hui : ${Math.min(2, mix.groups || 0)} sur 2.`}</p>
      <div class="actions single"><button class="btn btn-ghost" data-x>Plus tard</button></div>
    </div>`);
  m.onclick = (e) => {
    if (e.target.closest('[data-x]')) { closeModal(); return; }
    if (e.target.closest('[data-normal]')) { saveTest(null, null); return; }
    const b = e.target.closest('[data-seq]');
    if (b) saveTest(+b.dataset.seq, b.dataset.part);
  };
}

function openTestModal() {
  const me = S.me;
  const classmates = [...S.players.values()].filter((p) => p.class_id === me.class_id && p.id !== me.id && inTest(p));
  const countFor = (s, pt) => classmates.filter((p) => p.test_seq === s && (pt == null || p.test_part === pt)).length;
  // Welche Tests übt die Klasse gerade?
  const popular = Object.values(classmates.reduce((acc, p) => {
    const k = `${p.test_seq}|${p.test_part}`;
    (acc[k] ||= { seq: p.test_seq, part: p.test_part, n: 0, on: 0 }).n++;
    if (S.online.get(p.id)) acc[k].on++;
    return acc;
  }, {})).sort((a, b) => b.on - a.on || b.n - a.n).slice(0, 4);

  const bands = [...new Set(S.units.map((u) => u.band))].filter((b) => b <= me.band).reverse();
  const bandOf = (sq) => S.units.find((u) => u.seq === sq)?.band ?? null;
  // Zustand: 1 = Band, 2 = Unité, 3 = Volet
  let band = null, seq = null, part = null, step = 1, dir = 1;
  if (bands.length === 1) { band = bands[0]; step = 2; }

  const m = openModal(`
    <div class="wiz-head">
      <button type="button" class="wiz-back" data-back aria-label="Retour">←</button>
      <div class="wiz-dots"><i></i><i></i><i></i></div>
      <button type="button" class="wiz-close" data-x aria-label="Fermer">✕</button>
    </div>
    <div class="wiz-body"></div>`);
  m.classList.add('test-modal');
  const body = $('.wiz-body', m);

  const chip = (attrs, label, sub = '', on = false) =>
    `<button type="button" class="wiz-chip ${on ? 'is-on' : ''}" ${attrs}><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}</button>`;
  const people = (n) => (n ? `👥 ${n} ${n === 1 ? 'élève' : 'élèves'}` : '');

  const render = () => {
    $$('.wiz-dots i', m).forEach((d, i) => { d.classList.toggle('is-on', i + 1 === step); d.classList.toggle('is-done', i + 1 < step); });
    $('[data-back]', m).style.visibility = step > (bands.length === 1 ? 2 : 1) ? 'visible' : 'hidden';
    let html = '';
    if (step === 1) {
      html = `
        <p class="wiz-kicker">Mode contrôle · étape {{Schritt}} 1 sur 3</p>
        <h2>Quel livre ?</h2>
        <p class="muted small">En duel, il n’y a que des mots de ton contrôle – et tu joues seulement contre des élèves qui préparent <b>exactement le même</b> contrôle.</p>
        <div class="wiz-grid">${bands.map((b) => chip(`data-band="${b}"`, `À plus! ${b}`, b === me.band ? 'ton tome' : '', b === band)).join('')}</div>
        ${popular.length ? `<div class="test-popular"><div class="unit-band-title">Ou rejoins directement ta classe – elle travaille en ce moment :</div>${popular.map((t) =>
          `<button type="button" class="chip pop-chip" data-seq="${t.seq}" data-part="${t.part}">${esc(testLabel(t.seq, t.part))} <small>👥 ${t.n}${t.on ? ` · ${t.on} online` : ''}</small></button>`).join('')}</div>` : ''}`;
    } else if (step === 2) {
      html = `
        <p class="wiz-kicker">À plus! ${band} · étape 2 sur 3</p>
        <h2>Welche Unité?</h2>
        <div class="wiz-grid">${S.units.filter((u) => u.band === band).map((u) =>
          chip(`data-unit="${u.seq}"`, unitShort(u), people(countFor(u.seq)), u.seq === seq)).join('')}</div>`;
    } else {
      const u = S.units.find((x) => x.seq === seq);
      const opts = S.parts.filter((p) => p.seq === seq && p.words >= 4).sort((a, b) => (a.part === '*') - (b.part === '*'));
      html = `
        <p class="wiz-kicker">À plus! ${band} · ${unitShort(u)} · étape 3 sur 3</p>
        <h2>Welches Volet?</h2>
        <div class="wiz-grid">${opts.map((p) => chip(`data-part="${p.part}"`, PART_NAME[p.part] || p.part,
          `${p.words} mots${countFor(p.seq, p.part) ? ` · 👥 ${countFor(p.seq, p.part)}` : ''}`, p.part === part)).join('')}</div>
        <div class="actions single"><button class="btn btn-primary" data-ok ${part ? '' : 'disabled'}>C’est parti !</button></div>`;
    }
    body.innerHTML = `<div class="wiz-page ${dir > 0 ? 'from-right' : 'from-left'}">${html}</div>`;
    const ok = $('[data-ok]', m);
    if (ok) ok.onclick = () => saveTest(seq, part);
  };
  const go = (n) => { dir = n > step ? 1 : -1; step = n; Sound.play('tap'); render(); };

  m.addEventListener('click', (e) => {
    const t = (sel) => e.target.closest(sel);
    if (t('[data-back]')) return go(bands.length === 1 ? Math.max(2, step - 1) : step - 1);
    if (t('[data-band]')) { const b = +t('[data-band]').dataset.band; if (b !== band) { seq = null; part = null; } band = b; return go(2); }
    if (t('[data-unit]')) { const sq = +t('[data-unit]').dataset.unit; if (sq !== seq) part = null; seq = sq; return go(3); }
    if (t('.wiz-chip[data-part]')) {
      part = t('.wiz-chip[data-part]').dataset.part;
      $$('.wiz-chip[data-part]', m).forEach((c) => c.classList.toggle('is-on', c.dataset.part === part));
      $('[data-ok]', m).disabled = false;
      Sound.play('tap');
      return;
    }
    if (t('.pop-chip')) {
      const c = t('.pop-chip');
      seq = +c.dataset.seq; part = c.dataset.part; band = bandOf(seq);
      return go(3);
    }
  });
  $('[data-x]', m).onclick = closeModal;
  render();
}

function openSettings() {
  const m = openModal(`
    <h2>Réglages</h2>
    <div style="display:grid;gap:10px;margin-top:16px">
      <button class="btn btn-ghost" data-unit>📚 Changer d’unité</button>
      ${S.parts.length ? `<button class="btn btn-ghost" data-test>📝 ${inTest(S.me) ? 'Changer de contrôle' : 'Préparer un contrôle {{Test}}'}</button>` : ''}
      <button class="btn btn-ghost" data-sound>${Sound.on ? '🔇 Couper le son' : '🔊 Activer le son'}</button>
      <button class="btn btn-ghost" data-logout>🚪 Se déconnecter</button>
    </div>
    <p class="muted small" style="margin-top:14px">Pour te reconnecter, il te faut ton prénom et ton code PIN.</p>`);
  $('[data-unit]', m).onclick = openUnitModal;
  if ($('[data-test]', m)) $('[data-test]', m).onclick = openTestModal;
  $('[data-sound]', m).onclick = () => { Sound.toggle(); closeModal(); };
  $('[data-logout]', m).onclick = async () => {
    if (!confirm('Vraiment te déconnecter ? Après, il te faut ton prénom et ton code PIN.')) return;
    await rpc('logout_player').catch(() => {});
    location.reload();
  };
}

/* =====================================================================
   Echtzeit
   ===================================================================== */
function subscribeLobby() {
  if (S.lobbyChan) return;
  S.lobbyChan = sb.channel('lobby', { config: { presence: { key: S.me.id } } });
  S.lobbyChan
    .on('presence', { event: 'sync' }, () => {
      const st = S.lobbyChan.presenceState();
      S.online = new Map(Object.entries(st).map(([k, v]) => [k, v.some((x) => x.status === 'duel') ? 'duel' : 'idle']));
      renderListsSoon();
    })
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') await S.lobbyChan.track({ status: busy() ? 'duel' : 'idle' });
    });

  S.dbChan = sb.channel(`db-${S.me.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'challenges', filter: `to_player=eq.${S.me.id}` },
      (p) => onIncoming(p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'challenges', filter: `from_player=eq.${S.me.id}` },
      (p) => onOutgoingUpdate(p.new))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, (p) => onPlayerChange(p.new))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'battles' }, () => loadBattlesSoon())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'battle_players' }, () => loadBattlesSoon())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'quests' }, () => loadBattlesSoon())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bingos', filter: `class_id=eq.${S.me.class_id}` }, (p) => onBingoRow(p.new))
    .subscribe();
}

function setPresence(status) { S.lobbyChan?.track({ status }).catch(() => {}); }

function onPlayerChange(row) {
  if (!row?.id) return;
  S.players.set(row.id, { ...S.players.get(row.id), ...hideName(row) });
  if (row.id === S.me.id && !busy()) {
    S.me = { ...S.me, ...row };
    renderMe();
  }
  renderListsSoon();
}

/* ---------- Herausfordern ---------- */
async function challenge(pid) {
  const opp = S.players.get(pid);
  if (!opp || busy()) return;
  Sound.play('tap');
  try {
    const id = await rpc('create_challenge', { p_to: pid });
    S.out = { id, opp };
    const k = stakesFor(opp);
    const m = openModal(`
      <div class="ring">${ringSVG()}<div class="ring-inner">${avatar(opp)}</div></div>
      <h2>Invitation envoyée !</h2>
      <p class="muted">On attend <b>${esc(opp.name)}</b>…</p>
      ${inTest(S.me) ? `<p class="test-tag">📝 ${esc(testLabel(S.me.test_seq, S.me.test_part))}</p>` : ''}
      <div class="stake-big"><span class="pill good">Victoire ${signed(k.win)}</span><span class="pill bad">Défaite ${signed(k.loss)}</span></div>
      <div class="actions single"><button class="btn btn-ghost" data-x>Annuler</button></div>`,
    { dismissable: false, onClose: () => { if (S.out?.id === id) { rpc('cancel_challenge', { p_id: id }).catch(() => {}); S.out = null; } } });
    const bar = $('.ring .bar', m);
    const stopRing = countdown(CHALLENGE_SECS, (f) => { bar.style.strokeDashoffset = 339.3 * (1 - f); }, () => {
      if (S.out?.id === id) { closeModal(); toast(`${opp.name} n’a pas répondu. Essaie encore !`); }
    });
    // Fallback falls Echtzeit hakt: alle 2,5 s nachsehen
    const poll = setInterval(async () => {
      if (S.out?.id !== id) return clearInterval(poll);
      const { data } = await sb.from('challenges').select('*').eq('id', id).maybeSingle();
      if (data) onOutgoingUpdate(data);
    }, 2500);
    m.parentElement._stop = () => { stopRing(); clearInterval(poll); };
    $('[data-x]', m).onclick = closeModal;
  } catch (e) { toast(errText(e)); }
}

function onOutgoingUpdate(row) {
  if (!S.out || row.id !== S.out.id) return;
  const opp = S.out.opp;
  if (row.status === 'accepted' && row.duel_id) {
    S.out = null;
    closeModal();
    startDuel(row.duel_id);
  } else if (row.status === 'declined') {
    S.out = null;
    closeModal();
    toast(`${opp.name} a refusé 😅 – peut-être plus tard !`);
  }
}

/* ---------- Herausgefordert werden ---------- */
async function checkPendingIncoming() {
  const { data } = await sb.from('challenges').select('*')
    .eq('to_player', S.me.id).eq('status', 'pending')
    .order('created_at', { ascending: false }).limit(1);
  if (data?.[0] && new Date(data[0].expires_at) > Date.now() - 5000) onIncoming(data[0]);
}

let titleFlash;
function onIncoming(row) {
  if (!row) return;
  if (row.status !== 'pending') {
    if (S.incoming?.id === row.id) { S.incoming = null; closeModal(); if (row.status === 'cancelled') toast('L’invitation a été annulée.'); }
    return;
  }
  if (busy() || S.incoming) return;
  const from = S.players.get(row.from_player);
  if (!from) { loadPlayers().then(() => S.players.get(row.from_player) && onIncoming(row)); return; }
  S.incoming = row;
  const k = stakesFor(from);
  const lvl = levelOf(from.points);
  Sound.play('ping');
  if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
  if (document.hidden) {
    const t = document.title; let on = false;
    clearInterval(titleFlash);
    titleFlash = setInterval(() => { document.title = (on = !on) ? '⚔️ Duel !' : t; if (!document.hidden) { clearInterval(titleFlash); document.title = t; } }, 900);
  }
  const m = openModal(`
    <div class="ring shake-in">${ringSVG()}<div class="ring-inner">${avatar(from)}</div></div>
    <h2>${esc(from.name)} te défie !</h2>
    <p class="muted">${badge(lvl, 22)} ${LEVELS[lvl].name} · ${from.points} points</p>
    ${inTest(S.me) ? `<p class="test-tag">📝 Testtraining: ${esc(testLabel(S.me.test_seq, S.me.test_part))}</p>` : ''}
    <div class="stake-big"><span class="pill good">Victoire ${signed(k.win)}</span><span class="pill bad">Défaite ${signed(k.loss)}</span></div>
    <div class="actions"><button class="btn btn-ghost" data-no>Refuser</button><button class="btn btn-duel" data-yes>⚔️ Accepter</button></div>`,
  { dismissable: false, onClose: () => { if (S.incoming?.id === row.id) S.incoming = null; } });
  const bar = $('.ring .bar', m);
  const secs = Math.max(5, Math.min(CHALLENGE_SECS, (new Date(row.expires_at) - Date.now()) / 1000 || CHALLENGE_SECS));
  m.parentElement._stop = countdown(secs, (f) => { bar.style.strokeDashoffset = 339.3 * (1 - f); }, () => { if (S.incoming?.id === row.id) closeModal(); });
  $('[data-no]', m).onclick = async () => {
    rpc('respond_challenge', { p_id: row.id, p_accept: false }).catch(() => {});
    closeModal();
  };
  $('[data-yes]', m).onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const duelId = await rpc('respond_challenge', { p_id: row.id, p_accept: true });
      S.incoming = null;
      closeModal();
      startDuel(duelId);
    } catch (ex) { closeModal(); toast(errText(ex)); }
  };
}

/* =====================================================================
   Duell
   ===================================================================== */
async function startDuel(duelId, { resume = false } = {}) {
  if (!resume) resetTally();
  if (S.duel?.id === duelId) return;
  closeModal();
  S.out = null; S.incoming = null;
  const { data: d, error } = await sb.from('duels').select('*').eq('id', duelId).single();
  if (error) { toast(errText(error)); return; }
  const iAmP1 = d.p1 === S.me.id;
  const oppId = iAmP1 ? d.p2 : d.p1;
  if (!S.players.get(oppId)) await loadPlayers();
  const opp = S.players.get(oppId) || { id: oppId, name: '???', points: 0, hue: 0 };
  S.duel = {
    id: duelId, d, iAmP1, opp, q: null, locked: false, done: false, ended: false,
    myScore: iAmP1 ? d.p1_score : d.p2_score, oppScore: iAmP1 ? d.p2_score : d.p1_score,
    stopTimer: null, poll: null, waitPoll: null, chan: null,
  };
  setPresence('duel');

  S.duel.chan = sb.channel(`duel-${duelId}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'duels', filter: `id=eq.${duelId}` },
      (p) => onDuelRow(p.new))
    .subscribe();
  S.duel.poll = setInterval(async () => {
    if (!S.duel || S.duel.id !== duelId) return;
    const { data } = await sb.from('duels').select('*').eq('id', duelId).maybeSingle();
    if (data) onDuelRow(data);
  }, 3000);

  show('duel');
  $('#duel-test').hidden = d.test_seq == null;
  if (d.test_seq != null) $('#duel-test').textContent = `📝 Mode contrôle · ${testLabel(d.test_seq, d.test_part)}`;
  $('#q-stage').hidden = false;
  $('#wait-stage').hidden = true;
  renderFighters();
  if (d.status === 'finished') return endDuel();
  if (!resume) await playIntro();
  nextQuestion();
}

function renderFighters() {
  const D = S.duel;
  const lvlMe = levelOf(S.me.points), lvlOpp = levelOf(D.opp.points);
  $('#d-me').innerHTML = `<div class="f-top">${avatar(S.me)}<span class="f-name">${esc(S.me.name)}</span><span class="f-score" id="f-score-me">${D.myScore}</span></div><div class="lane" id="lane-me">${'<i></i>'.repeat(Q_COUNT)}</div>`;
  $('#d-opp').innerHTML = `<div class="f-top">${avatar(D.opp)}<span class="f-name">${esc(D.opp.name)}</span><span class="f-score" id="f-score-opp">${D.oppScore}</span></div><div class="lane" id="lane-opp">${'<i></i>'.repeat(Q_COUNT)}</div>`;
  $('#d-me').title = `${LEVELS[lvlMe].name}`;
  $('#d-opp').title = `${LEVELS[lvlOpp].name}`;
  paintLanes();
}

function paintLanes() {
  const D = S.duel;
  const mine = D.iAmP1 ? D.d.p1_answers : D.d.p2_answers;
  const theirs = D.iAmP1 ? D.d.p2_answers : D.d.p1_answers;
  const paint = (lane, arr, cur) => $$('i', lane).forEach((el, i) => {
    el.className = i < arr.length ? (arr[i].c ? 'ok' : 'ko') : i === cur ? 'now' : '';
  });
  paint($('#lane-me'), mine, D.q && !D.done ? D.q.idx : -1);
  paint($('#lane-opp'), theirs, theirs.length < Q_COUNT ? theirs.length : -1);
}

function onDuelRow(row) {
  const D = S.duel;
  if (!D || row.id !== D.id) return;
  // eigene Antworten nicht durch einen älteren Stand überschreiben
  const mineKey = D.iAmP1 ? 'p1_answers' : 'p2_answers';
  if ((row[mineKey]?.length || 0) < (D.d[mineKey]?.length || 0)) row = { ...row, [mineKey]: D.d[mineKey] };
  D.d = row;
  const oppScore = D.iAmP1 ? row.p2_score : row.p1_score;
  if (oppScore !== D.oppScore) {
    animateNumber($('#f-score-opp'), D.oppScore, oppScore, 500);
    D.oppScore = oppScore;
  }
  paintLanes();
  if (D.done) updateWaitText();
  if (row.status === 'finished') endDuel();
}

async function playIntro(opp = S.duel.opp) {
  const intro = $('#intro');
  const side = (p) => {
    const l = levelOf(p.points);
    return `${avatar(p)}<div class="intro-name">${esc(p.name)}</div><div class="intro-lvl">${LEVELS[l].icon} ${LEVELS[l].name} · ${p.points} pts</div>`;
  };
  $('#intro-me').innerHTML = side(S.me);
  $('#intro-opp').innerHTML = side(opp);
  $('#intro-count').innerHTML = '';
  intro.hidden = false;
  // Animationen neu starten
  $$('.intro-side, .intro-vs span', intro).forEach((el) => { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; });
  Sound.play('go');
  await sleep(1300);
  for (const t of ['3', '2', '1']) {
    $('#intro-count').innerHTML = `<span>${t}</span>`;
    Sound.play('tick');
    await sleep(620);
  }
  $('#intro-count').innerHTML = '<span>Allez !</span>';
  Sound.play('go');
  await sleep(500);
  intro.hidden = true;
}

async function nextQuestion() {
  const D = S.duel;
  if (!D || D.ended) return;
  let q;
  for (let attempt = 0; ; attempt++) {
    try { q = await rpc('next_question', { p_duel: D.id }); break; } catch (e) {
      if (attempt >= 3) { toast(errText(e)); return; }
      await sleep(1200);
    }
  }
  if (!S.duel || S.duel !== D) return;
  if (q.done) return showWaiting();
  D.q = q;
  D.locked = false;
  $('#q-count').innerHTML = `${q.idx + 1} / ${Q_COUNT}` + bonusTag(q, true);
  $('#q-dir').textContent = q.direction === 'de_fr' ? '🇩🇪 → 🇫🇷 En français ?' : '🇫🇷 → 🇩🇪 En allemand ?';
  const card = $('#q-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#q-prompt').textContent = q.prompt;
  $('#options').innerHTML = q.options.map((o, i) =>
    `<button class="opt" data-i="${i}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('');
  $('#q-card .q-hint')?.remove();
  D.used = new Set(q.jokers || []);
  D.qTotal = Q_TIME + (q.extra || 0);
  renderJokers(D);
  paintLanes();
  duelTimer(D, Math.max(1, D.qTotal - (q.elapsed || 0)));
}

function duelTimer(D, left) {
  const fill = $('#timer-fill');
  let warned = false;
  D.stopTimer?.();
  D.stopTimer = countdown(left, (f, secs) => {
    D.secsLeft = secs;
    fill.style.transform = `scaleX(${Math.min(1, secs / D.qTotal).toFixed(4)})`;
    if (!warned && secs < 3.2) { warned = true; Sound.play('tick'); }
  }, () => answer(-1));
}

// Joker im Duell: jeder einmal pro Duell (der Server passt auf)
const JOKERS = [['fifty', '50:50', 'Deux fausses réponses disparaissent'], ['lettre', '🔤 Lettre', 'La première lettre de la réponse'], ['temps', '⏱ +8 s', '8 secondes de plus']];
function renderJokers(D) {
  const box = $('#jokers');
  box.hidden = false;
  box.innerHTML = JOKERS.map(([k, label, tip]) =>
    `<button class="joker" data-j="${k}" title="${tip}" ${D.used.has(k) ? 'disabled' : ''}>${label}</button>`).join('');
}
async function useJoker(kind) {
  const D = S.duel;
  if (S.defi || !D || D.locked || !D.q || D.used?.has(kind)) return;
  const q = D.q;
  D.used.add(kind);
  renderJokers(D);
  Sound.play('tap');
  let r;
  try { r = await rpc('duel_joker', { p_duel: D.id, p_idx: q.idx, p_kind: kind }); } catch (e) { toast(errText(e)); return; }
  if (S.duel !== D || D.q !== q || D.locked) return;
  (r.hide || []).forEach((i) => { const b = $(`#options .opt[data-i="${i}"]`); if (b) { b.disabled = true; b.classList.add('gone'); } });
  if (r.letter) {
    const h = document.createElement('span');
    h.className = 'q-hint';
    h.textContent = `💡 ${r.letter}…`;
    $('#q-card').append(h);
  }
  if (r.extra) { D.qTotal += r.extra; duelTimer(D, (D.secsLeft ?? 0) + r.extra); }
}

async function answer(choice) {
  if (S.defi) return defiAnswer(choice);
  const D = S.duel;
  if (!D || D.locked || !D.q) return;
  D.locked = true;
  D.stopTimer?.();
  const btns = $$('#options .opt');
  btns.forEach((b) => { b.disabled = true; });
  if (choice >= 0) Sound.play('tap');
  let r;
  try {
    r = await rpc('submit_answer', { p_duel: D.id, p_idx: D.q.idx, p_choice: choice });
  } catch (e) {
    if (String(e.message).includes('DUEL_OVER')) return endDuel();
    toast(errText(e));
    D.locked = false;
    return nextQuestion();
  }
  tally(r);
  btns.forEach((b, i) => {
    if (i === r.correct_index) b.classList.add('right');
    else if (i === choice) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  const fp = document.createElement('div');
  fp.className = `float-pts ${r.correct ? '' : 'miss'}`;
  fp.textContent = r.correct ? `+${r.points}` : choice < 0 ? 'Temps écoulé !' : 'Raté !';
  $('#q-card').append(fp);
  setTimeout(() => fp.remove(), 1100);
  Sound.play(r.correct ? 'right' : 'wrong');
  if (!r.correct && navigator.vibrate) navigator.vibrate(120);

  const key = D.iAmP1 ? 'p1_answers' : 'p2_answers';
  D.d = { ...D.d, [key]: [...D.d[key], { c: r.correct, s: r.points }] };
  animateNumber($('#f-score-me'), D.myScore, D.myScore + r.points, 500);
  D.myScore += r.points;
  D.q = r.finished ? null : D.q;
  paintLanes();

  await sleep(r.correct ? 850 : 1700);
  if (S.duel !== D || D.ended) return;
  if (r.finished) showWaiting(); else nextQuestion();
}

function showWaiting() {
  const D = S.duel;
  if (!D || D.ended) return;
  D.done = true;
  D.stopTimer?.();
  $('#q-stage').hidden = true;
  $('#wait-stage').hidden = false;
  paintLanes();
  updateWaitText();
  clearInterval(D.waitPoll);
  D.waitPoll = setInterval(async () => {
    if (S.duel !== D || D.ended) return clearInterval(D.waitPoll);
    try {
      const ok = await rpc('claim_timeout', { p_duel: D.id });
      if (ok) endDuel();
    } catch { /* weiter warten */ }
  }, 5000);
}

function updateWaitText() {
  const D = S.duel;
  const theirs = D.iAmP1 ? D.d.p2_answers : D.d.p1_answers;
  $('#wait-text').textContent = theirs.length >= Q_COUNT
    ? 'Calcul du résultat…'
    : `On attend ${D.opp.name}… (${theirs.length} / ${Q_COUNT} réponses)`;
}

async function endDuel() {
  const D = S.duel;
  if (!D || D.ended) return;
  D.ended = true;
  D.stopTimer?.();
  clearInterval(D.poll);
  clearInterval(D.waitPoll);
  if (D.chan) sb.removeChannel(D.chan);
  $('#intro').hidden = true;

  let d = D.d;
  if (d.status !== 'finished') {
    for (let i = 0; i < 6; i++) {
      const { data } = await sb.from('duels').select('*').eq('id', D.id).single();
      d = data;
      if (d?.status === 'finished') break;
      await sleep(800);
    }
  }
  const review = await rpc('get_duel_review', { p_duel: D.id }).catch(() => []);
  const before = { ...S.me };
  S.me = await rpc('get_me');
  S.duel = null;
  setPresence('idle');
  await loadPlayers();
  renderLists();
  renderMe();
  showResult(d, D, before, review || []);
}

function showResult(d, D, before, review) {
  const iAmP1 = D.iAmP1;
  const myScore = iAmP1 ? d.p1_score : d.p2_score;
  const oppScore = iAmP1 ? d.p2_score : d.p1_score;
  const myCorrect = iAmP1 ? d.p1_correct : d.p2_correct;
  const oppCorrect = iAmP1 ? d.p2_correct : d.p1_correct;
  const delta = (iAmP1 ? d.p1_delta : d.p2_delta) ?? 0;
  const oppBefore = iAmP1 ? d.p2_points_before : d.p1_points_before;
  const outcome = d.winner == null ? 'draw' : d.winner === S.me.id ? 'win' : 'loss';
  const lvlBefore = levelOf(before.points);
  const beatHigher = outcome === 'win' && levelOf(oppBefore ?? 0) > lvlBefore;
  const opp = D.opp;

  const hero = {
    win: ['🏆', 'Victoire !', beatHigher ? `Incroyable ! Tu as battu ${esc(opp.name)}, qui a un niveau plus haut – points bonus ! 🚀` : `Bravo ! Tu as battu ${esc(opp.name)}.`],
    loss: ['💪', 'Défaite…', `${esc(opp.name)} a été plus rapide cette fois. Revanche ?`],
    draw: ['🤝', 'Égalité !', 'Même score – c’était serré {{knapp}} !'],
  }[outcome];
  const rh = $('#result-hero');
  rh.className = `result-hero ${outcome}`;
  rh.innerHTML = `<div class="emblem">${hero[0]}</div><h1>${hero[1]}</h1><p>${hero[2]}</p>`;

  $('#result-score').className = 'card result-score';
  $('#result-score').innerHTML = `
    <div class="rs-side ${outcome === 'win' ? 'winner' : ''}">${avatar(S.me)}<b>${esc(S.me.name)}</b><span class="num">${myScore}</span><span class="sub">${myCorrect} / ${Q_COUNT} justes</span></div>
    <div class="rs-mid">VS</div>
    <div class="rs-side ${outcome === 'loss' ? 'winner' : ''}">${avatar(opp)}<b>${esc(opp.name)}</b><span class="num">${oppScore}</span><span class="sub">${oppCorrect} / ${Q_COUNT} justes</span></div>`;

  const notes = [];
  const myBonus = (iAmP1 ? d.p1_bonus : d.p2_bonus) ?? myCorrect;
  if (myBonus) notes.push(`dont +${myBonus} bonus mots pour ${myCorrect} bonnes réponses`);
  if (d.counted === false) notes.push(`Déjà 3 duels contre ${esc(opp.name)} aujourd’hui – seul le bonus mots compte. Défie quelqu’un d’autre !`);
  if (myCorrect >= Q_COUNT) rh.querySelector('p').textContent += ' ✨ 10 sur 10 – parfait !';
  const queue = pointsCard(before, delta, notes);

  $('#review').innerHTML = review.map((r) => `
    <li>
      <span class="mark ${r.mine ? 'ok' : 'ko'}">${r.mine ? '✓' : '✗'}</span>
      <div><div class="q">${esc(r.prompt)}</div><div><span class="a">${esc(r.answer)}</span>
        ${!r.mine && r.mine_text ? ` <span class="yours">${esc(r.mine_text)}</span>` : ''}</div></div>
      <span class="oppm" title="${esc(opp.name)}">${esc(initials(opp.name))} ${r.opp ? '✓' : '✗'}</span>
    </li>`).join('');

  $('#btn-rematch').textContent = '⚔️ Revanche';
  $('.review h3').textContent = 'À revoir';
  $('#btn-back').textContent = 'Retour à l’arène';
  $('#btn-back').onclick = () => { show('lobby'); Sound.play('tap'); };
  $('#btn-rematch').onclick = () => {
    show('lobby');
    if (S.online.get(opp.id) === 'idle') challenge(opp.id);
    else toast(`${opp.name} n’est pas disponible en ce moment.`);
  };

  show('result');
  Sound.play(outcome === 'win' ? 'win' : outcome === 'loss' ? 'lose' : 'tap');
  if (outcome === 'win') confetti();
  afterResult(queue);
}

// Punktekarte auf dem Ergebnis-Bildschirm (Duell, Blitz-Runde, Blitz-Battle)
function pointsCard(before, delta, notes) {
  const lvlBefore = levelOf(before.points), lvlAfter = levelOf(S.me.points);
  const L = LEVELS[lvlAfter], next = LEVELS[lvlAfter + 1];
  const boost = boostSince(before), days = S.me.day_streak;
  if (boost) notes.push(`🎁 en plus : booster de série +${boost} (${days} jours d’affilée)`);
  const mix = mixSince(before);
  if (mix) notes.push(`🎨 en plus : +${MIX_BONUS} bonus variété {{Abwechslung}}`);
  if (RT.unpaid) notes.push(`${RT.unpaid} de tes ${RT.correct} bons mots étaient déjà justes ${WORD_DAY_MAX}× aujourd’hui – pas de points pour eux`);
  const fracOf = (p) => { const l = levelOf(p); const n = LEVELS[l + 1]; return n ? (p - LEVELS[l].min) / (n.min - LEVELS[l].min) : 1; };
  $('#result-points').innerHTML = `
    <div class="muted small" style="font-weight:800;text-transform:uppercase;letter-spacing:.08em">Tes points</div>
    <div class="delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}" id="delta-num">±0</div>
    <div class="delta-note">${notes.join(' · ')}</div>
    <div class="lvl-change">${badge(lvlAfter, 48, true)} <div style="text-align:left"><div>${L.name}</div><div class="muted small"><span id="res-pts">${before.points}</span> points</div></div></div>
    <div class="progress"><i id="res-bar" style="transform:scaleX(${lvlAfter === lvlBefore ? Math.max(0.02, fracOf(before.points)) : 0.02})"></i></div>
    <div class="next-lvl">${next ? `Encore <b>${next.min - S.me.points}</b> points jusqu’à ${next.icon} ${next.name}` : 'Légende atteinte ! 🌟'}</div>
    ${lvlAfter < lvlBefore ? `<p class="muted small">Niveau perdu : ${LEVELS[lvlBefore].name} → ${L.name}. Reprends-le !</p>` : ''}`;
  setTimeout(() => {
    animateNumber($('#delta-num'), 0, delta, 1200, signed);
    animateNumber($('#res-pts'), before.points, S.me.points, 1200);
    $('#res-bar').style.transform = `scaleX(${Math.max(0.02, fracOf(S.me.points))})`;
  }, 350);
  return [...(boost ? [() => showBoost(days, boost)] : []), ...(lvlAfter > lvlBefore ? [() => levelUp(lvlAfter)] : [])];
}

// Nach dem Ergebnis: erst Niveau-Aufstieg, dann neue Erfolge – nacheinander
function afterResult(queue) {
  loadFocus();
  loadCollection().then(() => {
    const fresh = checkAchievements();
    const q = [...queue];
    if (fresh?.length) q.push(() => showAchievements(fresh));
    if (needVary()) q.push(() => openVaryModal(true));   // zuletzt: öffnet erst nach dem Laden der Vorschläge
    const runNext = () => {
      const f = q.shift(); if (!f) return;
      f();
      const back = $('#modal-root .modal-back');
      if (back && q.length) { const prev = back._onClose; back._onClose = () => { prev?.(); setTimeout(runNext, 250); }; }
    };
    setTimeout(runNext, 1900);
  });
}

function levelUp(lvl) {
  const L = LEVELS[lvl];
  const m = openModal(`
    <div class="levelup">
      ${badge(lvl, 150, true)}
      <p class="muted" style="font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin:16px 0 0">Nouveau niveau !</p>
      <h2>${L.icon} ${L.name}</h2>
      <p class="muted">Niveau ${lvl + 1} sur ${LEVELS.length}. Félicitations ! 🎉</p>
      <div class="actions single"><button class="btn btn-gold" data-x>Continue comme ça !</button></div>
    </div>`);
  $('[data-x]', m).onclick = closeModal;
  Sound.play('level');
  confetti(240);
}

/* =====================================================================
   Blitz-Battle: bis zu 8 Leute, dieselben Fragen, 60 Sekunden
   ===================================================================== */
let battlesTimer, knownBattles = null;
function loadBattlesSoon() { clearTimeout(battlesTimer); battlesTimer = setTimeout(loadBattles, 300); }
async function loadBattles() {
  if (!S.me) return;
  const [bs, qs] = await Promise.all([rpc('battle_list').catch(() => []), rpc('quest_list').catch(() => [])]);
  S.battles = (bs || []).map((b) => ({ ...b, host_name: hideName({ name: b.host_name, class_id: b.class_id }).name }));
  S.quests = (qs || []).map((q) => ({ ...q, host_name: q.by_teacher ? 'Prof' : hideName({ name: q.host_name, class_id: q.class_id }).name }));
  if (knownBattles && !busy() && $('#v-lobby').classList.contains('is-active')) {
    const fresh = joinableBattles().find((b) => !knownBattles.has(`b${b.id}`) && b.class_id === S.me.class_id);
    const freshQ = joinableQuests().find((q) => !knownBattles.has(`q${q.id}`) && q.class_id === S.me.class_id);
    if (freshQ?.by_teacher) {
      Sound.play('ping');
      toast(freshQ.kind === 'boss' ? `${bossOf(freshQ.id).icon} Votre prof lance le combat contre le boss – viens jouer !`
        : '💰 Votre prof a ouvert une chasse au trésor – viens jouer !', 6000);
    } else if (fresh || freshQ) {
      Sound.play('ping');
      toast(fresh ? `⚡ ${fresh.host_name} a ouvert une bataille éclair – viens jouer !`
        : `💰 ${freshQ.host_name} a ouvert une chasse au trésor – viens jouer !`, 4500);
    }
  }
  knownBattles = new Set([...S.battles.map((b) => `b${b.id}`), ...S.quests.map((q) => `q${q.id}`)]);
  renderBattles();
  renderQuests();
}
// Räume, bei denen ich mitmachen kann: gleiches Testtraining (oder beide ohne); bei „Meine Klasse“ nur die eigene Klasse
function joinableBattles() {
  const me = S.me;
  if (!me) return [];
  return (S.battles || []).filter((b) => !(b.members || []).includes(me.id) && sameTest(b, me)
    && (S.scope === 'all' || b.class_id === me.class_id));
}
function renderBattles() {
  const box = $('#battle-list');
  if (!box || !S.me) return;
  const rooms = joinableBattles();
  box.innerHTML = rooms.map((b) => `
    <div class="br-row">
      ${avatar(S.players.get(b.host) || { name: b.host_name })}
      <span class="br-who"><b>${esc(b.host_name)}</b> a ouvert une salle
        <small>${b.members.length} joueurs${b.class_id !== S.me.class_id ? ` · ${esc(className(b.class_id))}` : ''}</small></span>
      <button class="btn-challenge gold" data-battle="${b.id}">⚡ Jouer</button>
    </div>`).join('');
  $('#battle-card').classList.toggle('has-rooms', rooms.length > 0);
}

async function openBattle() {
  if (busy()) return;
  try { const id = await rpc('battle_open'); Sound.play('go'); enterRoom(id); } catch (e) { toast(errText(e)); }
}
async function joinBattle(id) {
  if (busy()) return;
  try { await rpc('battle_join', { p_battle: id }); Sound.play('go'); enterRoom(id); } catch (e) { toast(errText(e)); loadBattles(); }
}
// Warteraum: Blitz-Battle (kind 'battle') oder Chasse au trésor (kind 'quest')
const ROOMS = {
  battle: { table: 'battles', ptable: 'battle_players', fk: 'battle_id', arg: 'p_battle', leave: 'battle_leave', start: 'battle_start' },
  quest: { table: 'quests', ptable: 'quest_players', fk: 'quest_id', arg: 'p_quest', leave: 'quest_leave', start: 'quest_start' },
};
function enterRoom(id, kind = 'battle') {
  closeModal();
  const C = ROOMS[kind];
  const R = { id, kind, C, chan: null, poll: null, started: false, count: 0 };
  S.room = R;
  setPresence('duel');
  $('#room-players').innerHTML = '';
  $('#room-actions').innerHTML = '';
  $('#room-mode').textContent = '';
  $('#room-kicker').textContent = kind === 'quest' ? 'Chasse au trésor · salle d’attente' : 'Bataille éclair · salle d’attente';
  show('room');
  R.chan = sb.channel(`room-${kind}-${id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: C.table, filter: `id=eq.${id}` }, () => refreshRoom())
    .on('postgres_changes', { event: '*', schema: 'public', table: C.ptable, filter: `${C.fk}=eq.${id}` }, () => refreshRoom())
    .subscribe();
  R.poll = setInterval(refreshRoom, 2500);
  refreshRoom();
}
function closeRoom() {
  const R = S.room;
  if (!R) return;
  clearInterval(R.poll);
  if (R.chan) sb.removeChannel(R.chan);
  S.room = null;
}
async function leaveRoom() {
  const R = S.room;
  if (!R) return;
  closeRoom();
  await rpc(R.C.leave, { [R.C.arg]: R.id }).catch(() => {});
  setPresence('idle');
  show('lobby');
  loadBattles();
}
async function refreshRoom() {
  const R = S.room;
  if (!R) return;
  const [{ data: b }, { data: ps }] = await Promise.all([
    sb.from(R.C.table).select('*').eq('id', R.id).maybeSingle(),
    sb.from(R.C.ptable).select('player_id,name,hue,class_id,joined_at').eq(R.C.fk, R.id).order('joined_at'),
  ]);
  if (S.room !== R) return;
  if (!b || b.status === 'cancelled') {
    closeRoom(); setPresence('idle'); show('lobby'); loadBattles();
    toast('La salle a été fermée.');
    return;
  }
  if (b.status !== 'open') {
    if (!R.started) { R.started = true; closeRoom(); if (R.kind === 'quest') startQuestRun(b); else startBattleRun(b); }
    return;
  }
  if ((ps || []).length > R.count && R.count) Sound.play('tap');
  R.count = (ps || []).length;
  renderRoom(b, (ps || []).map(hideName), R.kind);
}
function renderRoom(b, ps, kind) {
  if (kind === 'quest') return renderQuestRoom(b, ps);
  const isHost = b.host === S.me.id;
  const host = ps.find((p) => p.player_id === b.host);
  $('#room-mode').textContent = b.test_seq != null ? `📝 Mode contrôle · ${testLabel(b.test_seq, b.test_part)}` : '📚 Mots que tout le monde a déjà appris';
  $('#room-players').innerHTML = ps.map((p) => `
    <div class="rp ${p.player_id === S.me.id ? 'me' : ''}">${avatar({ name: p.name, hue: p.hue })}<b>${esc(p.name)}</b>
      ${p.class_id !== S.me.class_id ? `<small>${esc(className(p.class_id))}</small>` : ''}
      ${p.player_id === b.host ? '<span class="crown" title="a ouvert la salle">👑</span>' : ''}</div>`).join('')
    + Array.from({ length: Math.max(0, 4 - ps.length) }, () => '<div class="rp free"><span class="avatar ghost">?</span><b>libre</b></div>').join('');
  const surv = b.mode === 'survie';
  if (surv && !isHost) $('#room-mode').textContent += ' · ❤️ Survie';
  $('#room-variant').innerHTML = isHost ? `<div class="seg small" id="room-var">
      <button class="seg-btn ${surv ? '' : 'is-on'}" data-m="blitz">⚡ Classique · 60 s</button>
      <button class="seg-btn ${surv ? 'is-on' : ''}" data-m="survie">❤️ Survie · 3 vies</button></div>` : '';
  const rv = $('#room-var');
  if (rv) rv.onclick = async (e) => {
    const x = e.target.closest('.seg-btn');
    if (!x || x.classList.contains('is-on')) return;
    segOn('#room-var', x);
    try { await rpc('battle_set_mode', { p_battle: b.id, p_mode: x.dataset.m }); } catch (err) { toast(errText(err)); }
    refreshRoom();
  };
  $('#room-count').textContent = `${ps.length} sur 8 max.`;
  $('#room-actions').innerHTML = isHost
    ? `<button class="btn btn-duel btn-xl" id="room-start" ${ps.length < 2 ? 'disabled' : ''}>⚡ Lancer la bataille${ps.length >= 2 ? ` (${ps.length})` : ''}</button>`
    : `<div class="room-wait"><div class="logo-mark"></div><span>On attend que <b>${esc(host?.name || 'l’hôte')}</b> lance la partie…</span></div>`;
  $('#room-hint').innerHTML = isHost
    ? (ps.length < 2 ? 'Il faut au moins 2 personnes. Ta salle apparaît dans l’<b>arène</b> de tous ceux qui travaillent la même chose – préviens-les !'
      : 'Tout le monde est là ? Alors, c’est parti ! D’autres peuvent encore arriver avant le début.')
    : surv ? 'Ça commence bientôt – tout le monde a <b>les mêmes mots</b> et trois vies {{Leben}}. La dernière personne en jeu gagne.'
      : 'Ça commence bientôt – tout le monde a <b>les mêmes mots</b>, pendant 60 secondes.';
  const st = $('#room-start');
  if (st) st.onclick = async () => {
    st.disabled = true;
    try { await rpc('battle_start', { p_battle: b.id }); refreshRoom(); } catch (e) { toast(errText(e)); st.disabled = false; }
  };
}

/* ---------- Blitz spielen: allein (Blitz-Runde) oder zusammen (Blitz-Battle) ---------- */
const newRun = (kind, id = null, mode = 'blitz') => ({ kind, id, mode, total: RUN_MODES[mode]?.secs || BLITZ_SECS, lives: 3, stake: 0, qEnd: 0,
  score: 0, combo: 0, mult: 1, end: 0, locked: true, over: false, q: null, raf: 0, live: new Map(), chan: null, poll: null });
const rpcNext = (R, stake) => (R.kind === 'battle' ? rpc('battle_next', { p_battle: R.id })
  : rpc('run_next', stake ? { p_run: R.id, p_stake: stake } : { p_run: R.id }));

// Kästchen neben den Punkten: Leben (Survie) oder Einsatz (Risque)
function updateSide(R) {
  if (R.mode === 'survie') { $('#b-side-l').textContent = 'Vies'; $('#b-side-v').textContent = hearts(R.lives); }
  else if (R.mode === 'risque') { $('#b-side-l').textContent = 'Mise'; $('#b-side-v').textContent = R.stake ? `×${R.stake}` : '–'; }
}
const rpcAnswer = (R, idx, choice) => (R.kind === 'battle'
  ? rpc('battle_answer', { p_battle: R.id, p_idx: idx, p_choice: choice })
  : rpc('run_answer', { p_run: R.id, p_idx: idx, p_choice: choice }));

function updateCombo(combo, mult) {
  $('#b-combo-n').textContent = combo;
  $('#b-mult').textContent = mult > 1 ? `×${mult}` : '';
  $('#b-combo').className = `b-combo m${mult}`;
  const toNext = combo >= 10 ? 1 : combo >= 5 ? (combo - 5) / 5 : combo / 5;
  $('#b-combo-bar').style.transform = `scaleX(${Math.max(0.02, toNext)})`;
}

function prepRunView(tag, battle, R) {
  show('blitz');
  $('#blitz-tag').textContent = tag;
  $('#b-score').textContent = '0';
  updateCombo(0, 1);
  $('#b-combo').hidden = R.mode !== 'blitz';
  $('#b-side').hidden = R.mode === 'blitz';
  $('#b-side').classList.remove('hit');
  updateSide(R);
  $('#b-secs').textContent = R.total;
  $('#b-ring').style.strokeDashoffset = 0;
  $('#b-prompt').textContent = '';
  $('#b-options').innerHTML = '';
  $('#b-live').hidden = !battle;
  $('#b-live').innerHTML = '';
  $('#btn-blitz-stop').textContent = battle ? 'Quitter la bataille' : 'Arrêter';
}

// 60-Sekunden-Uhr starten und erste Frage holen
// Survie: die Uhr läuft pro Frage (10 s), sonst für die ganze Runde
function beginRun(R) {
  R.end = performance.now() + (R.mode === 'survie' ? 600 : R.total) * 1000;
  const tick = () => {
    if (S.run !== R || R.over) return;
    const now = performance.now();
    const all = Math.max(0, (R.end - now) / 1000);
    let left = all;
    if (R.mode === 'survie') {
      left = R.qEnd ? Math.max(0, (R.qEnd - now) / 1000) : R.total;
      if (R.qEnd && left <= 0 && !R.locked && R.q) { R.qEnd = 0; blitzAnswer(-1); }
    }
    $('#b-secs').textContent = Math.ceil(left);
    $('#b-ring').style.strokeDashoffset = 326.7 * (1 - Math.min(1, left / R.total));
    $('#v-blitz').classList.toggle('hurry', left < (R.mode === 'survie' ? 3.5 : 10));
    if (all <= 0) { endBlitz(); return; }
    R.raf = requestAnimationFrame(tick);
  };
  R.raf = requestAnimationFrame(tick);
  nextBlitz();
}

// Blitz-Runde allein: 3-2-1, dann 60 Sekunden (oder Survie / Risque)
async function startBlitz(mode) {
  if (busy()) return;
  if (!RUN_MODES[mode]) mode = 'blitz';
  closeModal();
  const R = newRun('solo', null, mode);
  const M = RUN_MODES[mode];
  S.run = R;
  resetTally();
  setPresence('duel');
  prepRunView(inTest(S.me) ? `${M.icon} ${M.name} · 📝 ${testLabel(S.me.test_seq, S.me.test_part)}` : `${M.icon} ${M.name} · jusqu’à ${unitLong(S.me.unit_seq)}`, false, R);
  const go = $('#blitz-go');
  go.hidden = false;
  for (const t of ['3', '2', '1', 'Allez !']) {
    go.innerHTML = `<span>${t}</span>`;
    Sound.play(t === 'Allez !' ? 'go' : 'tick');
    await sleep(t === 'Allez !' ? 380 : 560);
  }
  go.hidden = true;
  if (S.run !== R || R.over) return;
  try { R.id = await rpc('run_start', mode === 'blitz' ? {} : { p_mode: mode }); } catch (e) { toast(errText(e)); S.run = null; setPresence('idle'); show('lobby'); return; }
  beginRun(R);
}

async function startBattleRun(b) {
  const R = newRun('battle', b.id, b.mode === 'survie' ? 'survie' : 'blitz');
  R.b = b;
  S.run = R;
  resetTally();
  setPresence('duel');
  const bt = R.mode === 'survie' ? '❤️ Bataille survie' : '⚡ Bataille éclair';
  prepRunView(b.test_seq != null ? `${bt} · 📝 ${testLabel(b.test_seq, b.test_part)}` : `${bt} · jusqu’à ${unitLong(b.unit_seq)}`, true, R);
  R.chan = sb.channel(`live-${b.id}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'battle_players', filter: `battle_id=eq.${b.id}` }, (p) => onLive(R, p.new))
    .subscribe();
  R.poll = setInterval(() => loadLive(R), 2500);
  loadLive(R);
  let q;
  try { q = await rpcNext(R); } catch (e) { toast(errText(e)); return endBlitz(true); }
  if (q.done) return endBlitz(q.cancelled);
  // Countdown nach der Startzeit des Servers – alle beginnen gleichzeitig
  const go = $('#blitz-go');
  go.hidden = false;
  const target = performance.now() + (q.wait || 0) * 1000;
  let last = null;
  for (;;) {
    const left = target - performance.now();
    if (left <= 0) break;
    const n = Math.ceil(left / 1000);
    if (n !== last) { go.innerHTML = `<span>${n}</span>`; Sound.play('tick'); last = n; }
    await sleep(Math.min(left, (left % 1000) || 1000));
  }
  go.innerHTML = '<span>Allez !</span>';
  Sound.play('go');
  await sleep(350);
  go.hidden = true;
  if (S.run !== R || R.over) return;
  beginRun(R);
}

async function loadLive(R) {
  const { data } = await sb.from('battle_players').select(`player_id,name,hue,class_id,score,correct${R.mode === 'survie' ? ',lives' : ''}`).eq('battle_id', R.id);
  if (S.run !== R || !data) return;
  data.forEach((row) => R.live.set(row.player_id, { ...R.live.get(row.player_id), ...hideName(row) }));
  renderLive(R);
}
function onLive(R, row) {
  if (S.run !== R || !row?.player_id) return;
  R.live.set(row.player_id, { ...R.live.get(row.player_id), ...hideName(row) });
  renderLive(R);
}
function renderLive(R) {
  const mine = R.live.get(S.me.id);
  if (mine) mine.score = Math.max(mine.score, R.score);
  const surv = R.mode === 'survie';
  if (surv && mine) mine.lives = Math.min(mine.lives ?? 3, R.lives);
  const alive = (p) => (surv && p.lives === 0 ? 0 : 1);
  const list = [...R.live.values()].sort((a, b) => alive(b) - alive(a) || b.score - a.score || b.correct - a.correct);
  $('#b-live').innerHTML = list.map((p, i) => `
    <li class="${p.player_id === S.me.id ? 'me' : ''} ${i === 0 && p.score > 0 ? 'lead' : ''} ${alive(p) ? '' : 'out'}">
      <span class="lr">${i === 0 && p.score > 0 ? '👑' : i + 1}</span><b>${esc(p.name)}</b>${surv
        ? `<span class="lh">${p.lives === 0 ? '💀' : '❤️'.repeat(p.lives ?? 3)}</span>` : ''}<span class="ls">${p.score}</span></li>`).join('');
}

async function nextBlitz(stake) {
  const R = S.run;
  if (!R || R.over) return;
  let q;
  try { q = await rpcNext(R, stake); } catch (e) { toast(errText(e)); return endBlitz(); }
  if (S.run !== R || R.over) return;
  if (q.done) return endBlitz(q.cancelled);
  if (q.wait) { await sleep(q.wait * 1000); return nextBlitz(); }
  if (q.left != null) R.end = Math.min(R.end, performance.now() + q.left * 1000 + 300);
  if (q.out) {   // Survie-Battle: keine Leben mehr – zuschauen, bis es vorbei ist
    R.q = null; R.locked = true; R.lives = 0; R.qEnd = 0; updateSide(R);
    $('#b-count').textContent = ''; $('#b-dir').textContent = '';
    $('#b-prompt').textContent = '💀';
    $('#b-options').innerHTML = '<p class="b-out">Éliminé·e {{ausgeschieden}} ! On attend la fin de la bataille…</p>';
    await sleep(2000);
    return nextBlitz();
  }
  if (q.need_stake) return askStake(R);
  if (q.lives != null) R.lives = q.lives;
  if (q.stake) R.stake = q.stake;
  if (R.mode === 'survie') R.qEnd = performance.now() + (q.limit ?? R.total) * 1000;
  updateSide(R);
  R.q = q; R.locked = false;
  $('#b-count').innerHTML = `#${q.idx + 1}` + bonusTag(q);
  $('#b-dir').textContent = q.direction === 'de_fr' ? '🇩🇪 → 🇫🇷 En français ?' : '🇫🇷 → 🇩🇪 En allemand ?';
  const card = $('#b-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#b-prompt').textContent = q.prompt;
  $('#b-options').innerHTML = q.options.map((o, i) => `<button class="opt" data-i="${i}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('');
}

// Risque: vor jeder Frage den Einsatz wählen
function askStake(R) {
  R.q = null; R.locked = true; R.stake = 0; R.stakeAsk = true;
  updateSide(R);
  $('#b-count').textContent = '';
  $('#b-dir').innerHTML = 'Combien tu mises {{setzt}} ?';
  const card = $('#b-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#b-prompt').textContent = '🎲';
  $('#b-options').innerHTML = [1, 2, 3].map((s) =>
    `<button class="opt stake" data-s="${s}"><span class="k">${s}</span>×${s}<small>faux : −${10 * s}</small></button>`).join('');
}
function pickStake(s) {
  const R = S.run;
  if (!R || !R.stakeAsk || R.over) return;
  R.stakeAsk = false;
  Sound.play('tap');
  $$('#b-options .opt').forEach((b) => { b.disabled = true; });
  nextBlitz(s);
}

async function blitzAnswer(choice) {
  const R = S.run;
  if (!R || R.locked || !R.q || R.over) return;
  R.locked = true;
  R.qEnd = 0;
  const btns = $$('#b-options .opt');
  btns.forEach((b) => { b.disabled = true; });
  let r;
  try { r = await rpcAnswer(R, R.q.idx, choice); } catch (e) {
    if (String(e.message).includes('RUN_OVER')) return endBlitz();
    toast(errText(e)); R.locked = false; return nextBlitz();
  }
  tally(r);
  if (S.run !== R) return;
  btns.forEach((b, i) => b.classList.add(i === r.correct_index ? 'right' : i === choice ? 'wrong' : 'dim'));
  const fp = document.createElement('div');
  fp.className = `float-pts ${r.correct ? '' : 'miss'}`;
  fp.textContent = r.correct ? `+${r.points}`
    : R.mode === 'risque' ? `−${Math.abs(r.points)}`
      : R.mode === 'survie' ? (choice < 0 ? 'Temps écoulé ! 💔' : 'Raté ! 💔')
        : R.combo >= 3 ? 'Combo perdu !' : 'Raté !';
  if (r.lives != null && r.lives < R.lives) {
    R.lives = r.lives; updateSide(R);
    const s = $('#b-side'); s.classList.remove('hit'); void s.offsetWidth; s.classList.add('hit');
  }
  if (R.mode === 'risque') { R.stake = 0; updateSide(R); }
  $('#b-card').append(fp);
  setTimeout(() => fp.remove(), 1100);
  if (r.correct) Sound.play(r.mult > R.mult ? 'mult' : 'combo', r.combo);
  else { Sound.play('wrong'); if (navigator.vibrate) navigator.vibrate(100); }
  if (r.mult > R.mult) { const c = $('#b-combo'); c.classList.add('boost'); setTimeout(() => c.classList.remove('boost'), 700); }
  animateNumber($('#b-score'), R.score, r.score, 400);
  R.score = r.score; R.combo = r.combo; R.mult = r.mult;
  updateCombo(r.combo, r.mult);
  if (R.kind === 'battle') renderLive(R);
  await sleep(r.correct ? 380 : 1400);
  if (S.run !== R || R.over) return;
  if (r.over) return endBlitz();
  if (performance.now() >= R.end) return endBlitz();
  nextBlitz();
}

async function endBlitz(aborted = false) {
  const R = S.run;
  if (!R || R.over) return;
  R.over = true;
  cancelAnimationFrame(R.raf);
  clearInterval(R.poll);
  if (R.chan) sb.removeChannel(R.chan);
  $('#v-blitz').classList.remove('hurry');
  $$('#b-options .opt').forEach((b) => { b.disabled = true; });
  if (aborted || !R.id) {
    $('#blitz-go').hidden = true; S.run = null; setPresence('idle'); show('lobby');
    if (R.kind === 'battle') loadBattles();
    // auch eine abgebrochene Runde kann schon als "heute geübt" zählen
    const was = S.me;
    rpc('get_me').then((me) => {
      if (!me || busy()) return;
      S.me = me; renderMe();
      const boost = boostSince(was);
      if (boost) toast(`🎁 ${me.day_streak} jours d’affilée : +${boost} points !`, 4500);
    }).catch(() => {});
    return;
  }
  $('#b-secs').textContent = '0';
  $('#blitz-go').hidden = false;
  $('#blitz-go').innerHTML = '<span>Fini !</span>';
  Sound.play('tick');
  let res = null;
  for (let i = 0; i < 10 && !res; i++) {
    try {
      res = await (R.kind === 'battle' ? rpc('battle_result', { p_battle: R.id }) : rpc('run_result', { p_run: R.id }));
    } catch (e) {
      if (!String(e.message).includes('NOT_FINISHED')) { toast(errText(e)); break; }
      await sleep(800);
    }
  }
  $('#blitz-go').hidden = true;
  const before = { ...S.me };
  S.me = await rpc('get_me');
  S.run = null;
  setPresence('idle');
  await loadPlayers();
  renderLists(); renderMe();
  if (!res) { show('lobby'); return; }
  if (R.kind === 'battle') showBattleResult(res, before); else showBlitzResult(res, before, R.mode);
}

// Wörter zum Nachlernen (Blitz-Runde und Battle)
function renderReview(review) {
  const wrong = review.filter((x) => !x.ok);
  $('.review h3').textContent = !review.length ? 'À revoir' : wrong.length ? 'À retravailler :' : 'Tout juste – parfait !';
  $('#review').innerHTML = (wrong.length ? wrong : review).map((x) => `
    <li>
      <span class="mark ${x.ok ? 'ok' : 'ko'}">${x.ok ? '✓' : '✗'}</span>
      <div><div class="q">${esc(x.prompt)}</div><div><span class="a">${esc(x.answer)}</span>
        ${!x.ok && x.mine_text ? ` <span class="yours">${esc(x.mine_text)}</span>` : ''}</div></div>
      <span></span>
    </li>`).join('') || '<li><span></span><div class="muted">Aucune réponse.</div><span></span></li>';
}

function showBlitzResult(r, before, mode = 'blitz') {
  const all = [...S.players.values()].filter((p) => p.class_id === S.me.class_id && weekBlitz(p) > 0).sort((a, b) => weekBlitz(b) - weekBlitz(a));
  const place = all.findIndex((p) => p.id === S.me.id) + 1;
  const best = before[RUN_MODES[mode].best] || 0;
  const val = mode === 'survie' ? r.correct : r.score;
  const hero = r.new_best ? ['🚀', 'Nouveau record !', mode === 'survie' ? `${r.correct} bonnes réponses – jamais aussi bien !` : `${r.score} points – jamais aussi bien !`]
    : val > 0 && val >= best * 0.8 ? [RUN_MODES[mode].icon, 'Bien joué !', `Presque ton record (${best}).`]
      : ['💪', 'Terminé !', best ? `Ton record : ${best}. Tu peux faire mieux !` : 'On recommence ?'];
  $('#result-hero').className = `result-hero ${r.new_best ? 'win' : 'draw'}`;
  $('#result-hero').innerHTML = `<div class="emblem">${hero[0]}</div><h1>${hero[1]}</h1><p>${hero[2]}</p>`;
  $('#result-score').className = 'card result-score blitz-sum';
  $('#result-score').innerHTML = `
    <div class="bs"><b id="bs-score">0</b><span>points</span></div>
    <div class="bs"><b>${r.correct}</b><span>justes</span></div>
    <div class="bs"><b>${r.best_combo}</b><span>meilleur combo</span></div>
    ${mode === 'blitz' ? `<div class="bs"><b>${place ? `#${place}` : '–'}</b><span>semaine (classe)</span></div>`
    : `<div class="bs"><b>${Math.max(best, val)}</b><span>record ${RUN_MODES[mode].icon}</span></div>`}`;
  const notes = ['+1…3 par bonne réponse (selon le tome)'];
  if (r.counted === false) notes.push('Déjà 20 parties éclair aujourd’hui – celle-ci compte seulement pour le record.');
  const queue = pointsCard(before, r.gained ?? 0, notes);
  renderReview(r.review || []);
  $('#btn-rematch').textContent = `${RUN_MODES[mode].icon} Encore !`;
  $('#btn-back').textContent = 'Retour à l’arène';
  $('#btn-back').onclick = () => { show('lobby'); Sound.play('tap'); };
  $('#btn-rematch').onclick = () => startBlitz(mode);
  show('result');
  setTimeout(() => animateNumber($('#bs-score'), 0, r.score, 1100), 200);
  Sound.play(r.new_best ? 'win' : 'tap');
  if (r.new_best) confetti();
  afterResult(queue);
}

function showBattleResult(r, before) {
  const ps = (r.players || []).map((p) => ({ ...p, name: S.players.get(p.id)?.name || shortName(p.name) }));
  const n = ps.length;
  const mine = ps.find((p) => p.id === S.me.id) || { place: n, score: 0, correct: 0, bonus: 0, gained: 0 };
  const surv = r.mode === 'survie';
  const won = mine.place === 1 && (mine.score > 0 || surv);
  const hero = won ? ['👑', 'Victoire !', `Tu as gagné la bataille éclair contre ${n - 1} ${n === 2 ? 'personne' : 'personnes'} !`]
    : mine.place === 2 ? ['🥈', '2e place !', 'De peu – la prochaine fois, la couronne est à toi.']
      : mine.place === 3 ? ['🥉', '3e place !', 'Sur le podium – bravo !']
        : ['💪', `${mine.place}e place`, 'Continue – chaque partie te rend plus rapide !'];
  $('#result-hero').className = `result-hero ${won ? 'win' : 'loss'}`;
  $('#result-hero').innerHTML = `<div class="emblem">${hero[0]}</div><h1>${hero[1]}</h1><p>${hero[2]}</p>`;
  $('#result-score').className = 'card result-score battle-rank';
  $('#result-score').innerHTML = `<ol>${ps.map((p, i) => `
    <li class="${p.id === S.me.id ? 'me' : ''}" style="animation-delay:${i * 90}ms">
      <span class="medal">${['🥇', '🥈', '🥉'][p.place - 1] || p.place}</span>${avatar(p)}
      <span class="bn"><b>${esc(p.name)}</b><small>${surv ? `${p.lives > 0 ? '❤️ en jeu' : '💀 éliminé·e'} · ${p.correct} justes` : `${p.correct} justes · meilleur combo ${p.best_combo}`}</small></span>
      <span class="num">${p.score}</span></li>`).join('')}</ol>`;
  const notes = [];
  if (mine.counted !== false) {
    if (mine.bonus) notes.push(`+${mine.bonus} bonus mots`);
    if (mine.score > 0 && n > mine.place) notes.push(`+${5 * (n - mine.place)} bonus de place`);
  } else notes.push('Déjà 5 batailles aujourd’hui – celle-ci, c’est juste pour le plaisir.');
  const queue = pointsCard(before, mine.gained ?? 0, notes);
  renderReview(r.review || []);
  $('#btn-rematch').textContent = '⚡ Nouvelle bataille';
  $('#btn-back').textContent = 'Retour à l’arène';
  $('#btn-back').onclick = () => { show('lobby'); Sound.play('tap'); };
  $('#btn-rematch').onclick = () => { show('lobby'); openBattle(); };
  show('result');
  Sound.play(won ? 'win' : mine.place <= 3 ? 'right' : 'tap');
  if (won) confetti();
  afterResult(queue);
  loadBattles();
}

/* =====================================================================
   Chasse au trésor: richtig antworten ⇒ eine von 3 Schatztruhen wählen ⇒ Gold.
   Den Inhalt der Truhen lost der Server erst nach der Wahl aus (quest_draw in schema.sql).
   ===================================================================== */
const CHEST = {
  gain: (c) => ({ icon: '💰', big: `+${c.amount}`, text: `${c.amount} pièces d’or trouvées !`, tone: 'good' }),
  double: () => ({ icon: '✨', big: '×2', text: 'Ton or est doublé !', tone: 'good' }),
  triple: () => ({ icon: '🌟', big: '×3', text: 'Ton or est triplé !', tone: 'good' }),
  lose: (c) => ({ icon: '💸', big: `−${c.pct} %`, text: `Oh non ! Tu perds ${c.pct} % de ton or.`, tone: 'bad' }),
  nothing: () => ({ icon: '🕸️', big: 'Rien', text: 'Vide … rien ne se passe cette fois.', tone: 'soft' }),
  steal: (c) => ({ icon: '🦊', big: `${c.pct} %`, text: `Tu peux voler {{klauen}} ${c.pct} % d’or à quelqu’un !`, tone: 'gold' }),
  swap: () => ({ icon: '🔄', big: 'Échange', text: 'Tu échanges {{tauschen}} ton or avec quelqu’un !', tone: 'gold' }),
};
const chestInfo = (c) => (CHEST[c?.kind] || CHEST.nothing)(c || {});
const fmtGold = (n) => Number(n || 0).toLocaleString('fr-FR');
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const CHEST_SVG = `<svg class="chest-svg" viewBox="0 0 100 86" aria-hidden="true">
  <g class="c-body"><rect x="10" y="38" width="80" height="44" rx="7" fill="#9c5f22"/><rect x="10" y="38" width="80" height="7" fill="#7d4a18"/>
    <rect x="22" y="38" width="9" height="44" fill="#d9b86c"/><rect x="69" y="38" width="9" height="44" fill="#d9b86c"/></g>
  <g class="c-lid"><path d="M10 40 V30 Q10 10 50 10 Q90 10 90 30 V40 Z" fill="#b5762f"/>
    <path d="M22 40 V15.5 Q26 13 31 12 V40 Z" fill="#e3c57c"/><path d="M69 12 Q74 13 78 15.5 V40 H69 Z" fill="#e3c57c"/></g>
  <rect class="c-lock" x="43" y="33" width="14" height="17" rx="3.5" fill="#f1dc9b" stroke="#a8843c" stroke-width="2"/>
</svg>`;

/* ---------- Lobby: Räume anzeigen, eröffnen, beitreten ---------- */
// Räume der Lehrkraft: nur die eigene Klasse (Testtraining egal). Sonst wie beim Blitz-Battle.
function joinableQuests() {
  const me = S.me;
  if (!me) return [];
  return (S.quests || []).filter((q) => !(q.members || []).includes(me.id) && (q.by_teacher
    ? q.class_id === me.class_id
    : sameTest(q, me) && (S.scope === 'all' || q.class_id === me.class_id)));
}
function renderQuests() {
  const box = $('#quest-list');
  if (!box || !S.me) return;
  const rooms = joinableQuests();
  box.innerHTML = rooms.map((q) => (q.by_teacher && q.kind === 'boss' ? `
    <div class="br-row teacher boss-row">
      <span class="avatar teacher-av" aria-hidden="true">${bossOf(q.id).icon}</span>
      <span class="br-who"><b>Le Boss:</b> ${esc(bossOf(q.id).name)} – toute la classe se bat ensemble
        <small>${q.members.length} joueurs · ${q.minutes} minutes</small></span>
      <button class="btn-challenge gold" data-quest="${q.id}">⚔️ Combattre</button>
    </div>` : q.by_teacher ? `
    <div class="br-row teacher">
      <span class="avatar teacher-av" aria-hidden="true">🎓</span>
      <span class="br-who"><b>Votre prof</b> invite toute la classe
        <small>${q.members.length} joueurs · ${q.minutes} minutes</small></span>
      <button class="btn-challenge gold" data-quest="${q.id}">💰 Jouer</button>
    </div>` : `
    <div class="br-row">
      ${avatar(S.players.get(q.host) || { name: q.host_name })}
      <span class="br-who"><b>${esc(q.host_name)}</b> cherche des chasseurs de trésor
        <small>${q.members.length} joueurs · ${q.minutes} minutes${q.class_id !== S.me.class_id ? ` · ${esc(className(q.class_id))}` : ''}</small></span>
      <button class="btn-challenge gold" data-quest="${q.id}">💰 Jouer</button>
    </div>`)).join('');
  $('#quest-card').classList.toggle('has-rooms', rooms.length > 0);
  $('#quest-card').classList.toggle('has-teacher', rooms.some((q) => q.by_teacher));
}

function openQuest() {
  if (busy()) return;
  const m = openModal(`
    <h2>💰 Chasse au trésor</h2>
    <p class="muted">Chaque bonne réponse ouvre un <b>coffre</b> {{Schatztruhe}} : de l’or, ×2, ×3 – ou tu peux <b>voler</b> {{klauen}} de l’or à quelqu’un ou <b>échanger</b> {{tauschen}} avec quelqu’un. Parfois, on perd aussi de l’or. À la fin, la personne qui a le plus d’or gagne.</p>
    <p class="quest-q">Vous jouez combien de temps ?</p>
    <div class="quest-mins">${[3, 5, 8].map((n) => `<button class="btn ${n === 5 ? 'btn-duel' : 'btn-ghost'}" data-min="${n}">${n} minutes</button>`).join('')}</div>
    <div class="actions single"><button class="link-btn" data-x>Annuler</button></div>`);
  m.onclick = async (e) => {
    if (e.target.closest('[data-x]')) { closeModal(); return; }
    const b = e.target.closest('[data-min]');
    if (!b || b.disabled) return;
    $$('[data-min]', m).forEach((x) => { x.disabled = true; });
    try {
      const id = await rpc('quest_open', { p_minutes: +b.dataset.min });
      Sound.play('go');
      enterRoom(id, 'quest');
    } catch (err) { closeModal(); toast(errText(err)); }
  };
}
async function joinQuest(id) {
  if (busy()) return;
  try { await rpc('quest_join', { p_quest: id }); Sound.play('go'); enterRoom(id, 'quest'); } catch (e) { toast(errText(e)); loadBattles(); }
}

function questWords(b) {
  if (b.test_seq != null) return `📝 Mode contrôle · ${testLabel(b.test_seq, b.test_part)}`;
  const seq = b.unit_seq ?? b.fixed_seq;
  return seq != null ? `📚 Mots jusqu’à ${unitLong(seq)}` : '📚 Mots que tout le monde a déjà appris';
}
function renderQuestRoom(b, ps) {
  const isHost = b.host === S.me.id;
  const host = ps.find((p) => p.player_id === b.host);
  if (b.kind === 'boss') return renderBossRoom(b, ps);
  $('#room-kicker').textContent = b.by_teacher ? 'Chasse au trésor · avec toute la classe' : 'Chasse au trésor · salle d’attente';
  $('#room-mode').textContent = `${questWords(b)} · ${b.minutes} minutes`;
  $('#room-players').innerHTML = ps.map((p) => `
    <div class="rp ${p.player_id === S.me.id ? 'me' : ''}">${avatar({ name: p.name, hue: p.hue })}<b>${esc(p.name)}</b>
      ${p.class_id !== S.me.class_id ? `<small>${esc(className(p.class_id))}</small>` : ''}
      ${p.player_id === b.host ? '<span class="crown" title="a ouvert la salle">👑</span>' : ''}</div>`).join('')
    + (b.by_teacher ? '' : Array.from({ length: Math.max(0, 4 - ps.length) }, () => '<div class="rp free"><span class="avatar ghost">?</span><b>libre</b></div>').join(''));
  $('#room-count').textContent = `${ps.length} sur ${b.by_teacher ? 40 : 8} max.`;
  $('#room-actions').innerHTML = isHost
    ? `<button class="btn btn-duel btn-xl" id="room-start" ${ps.length < 2 ? 'disabled' : ''}>💰 Lancer la chasse${ps.length >= 2 ? ` (${ps.length})` : ''}</button>`
    : `<div class="room-wait"><div class="logo-mark"></div><span>On attend que ${b.by_teacher ? '<b>votre prof</b>' : `<b>${esc(host?.name || 'l’hôte')}</b>`} lance la partie…</span></div>`;
  $('#room-hint').innerHTML = (isHost && ps.length < 2 ? 'Il faut au moins 2 personnes. Ta salle apparaît dans l’<b>arène</b> de tous ceux qui travaillent la même chose – préviens-les !<br>' : '')
    + 'Chaque bonne réponse ouvre un <b>coffre</b> {{Schatztruhe}} : de l’or, ×2, ×3 – ou tu peux <b>voler</b> {{klauen}} de l’or à quelqu’un ou <b>échanger</b> {{tauschen}} avec quelqu’un. À la fin, la personne qui a le plus d’or gagne.';
  const st = $('#room-start');
  if (st) st.onclick = async () => {
    st.disabled = true;
    try { await rpc('quest_start', { p_quest: b.id }); refreshRoom(); } catch (e) { toast(errText(e)); st.disabled = false; }
  };
}

/* ---------- Le Boss: die ganze Klasse gegen einen Endgegner (nur Lehrer-Raum) ----------
   Läuft über die Schatzsuche-Technik; „gold“ ist hier der Schaden. Schaden und Heilung rechnet der Server
   (quest_answer in schema.sql). BOSSES und bossRage stehen oben bei ACH. */
function renderBossRoom(b, ps) {
  const boss = bossOf(b.id);
  $('#room-kicker').textContent = `${boss.icon} Le Boss · avec toute la classe`;
  $('#room-mode').textContent = `${questWords(b)} · ${b.minutes} minutes`;
  $('#room-players').innerHTML = ps.map((p) => `
    <div class="rp ${p.player_id === S.me.id ? 'me' : ''}">${avatar({ name: p.name, hue: p.hue })}<b>${esc(p.name)}</b></div>`).join('');
  $('#room-count').textContent = `${ps.length} sur 40 max.`;
  $('#room-actions').innerHTML = `<div class="room-wait"><div class="logo-mark"></div><span>On attend que <b>votre prof</b> lance le combat…</span></div>`;
  $('#room-hint').innerHTML = `Vous vous battez <b>tous ensemble</b> contre <b>${esc(boss.name)}</b>. Chaque bonne réponse le touche,
    double à partir de 5 de suite, triple à partir de 10. Chaque minute, <b>il attaque pendant 15 secondes</b> : alors, chaque erreur le soigne {{heilt}}.
    Vous y arrivez avant la fin du temps ?`;
}

function renderBoss(R) {
  const hp = Math.max(0, (R.b.boss_hp || 0) - R.total);
  const share = R.b.boss_hp ? hp / R.b.boss_hp : 1;
  $('#qg-boss-bar').style.transform = `scaleX(${share})`;
  $('#qg-boss-bar').className = share < 0.25 ? 'low' : share < 0.5 ? 'mid' : '';
  $('#qg-boss-hp').textContent = `${fmtGold(hp)} / ${fmtGold(R.b.boss_hp)} PV`;
}
function bossHit(R, dmg, heal) {
  const icon = $('#qg-boss-icon');
  const pop = document.createElement('span');
  pop.className = `boss-pop ${heal ? 'heal' : ''}`;
  pop.textContent = heal ? `+${heal} 💚` : `−${dmg}`;
  icon.parentElement.append(pop);
  setTimeout(() => pop.remove(), 1000);
  icon.classList.remove('hit', 'healed'); void icon.offsetWidth; icon.classList.add(heal ? 'healed' : 'hit');
}
function renderCombo(R) {
  const el = $('#qg-place');
  el.textContent = R.combo ? `${R.combo}${R.combo >= 10 ? ' 🔥' : R.combo >= 5 ? ' ⚡' : ''}` : '0';
  el.parentElement.classList.toggle('hot', R.combo >= 5);
}
// Angriffs-Anzeige, jede Bildschirm-Sekunde aufgerufen
function bossClock(R, left) {
  const st = bossRage(R.b.minutes * 60 - left);
  const was = R.rage;
  R.rage = st.on;
  $('#v-quest').classList.toggle('rage', st.on);
  const al = $('#qg-boss-alert');
  al.className = `boss-alert ${st.on ? 'on' : st.warn ? 'warn' : ''}`;
  al.textContent = st.on ? `⚠️ Le boss attaque ! Encore ${st.left} s : chaque erreur le soigne {{heilt}} !`
    : st.warn ? `Attention, le boss va attaquer … ${st.left}` : '';
  if (st.on && !was) { Sound.play('lose'); if (navigator.vibrate) navigator.vibrate([80, 60, 80]); }
  if (!st.on && was) Sound.play('right');
}

/* ---------- Spiel ---------- */
function questStage(stage) {
  const R = S.quest;
  if (R) R.stage = stage;
  $('#qg-q').hidden = stage !== 'q';
  $('#qg-chest').hidden = stage !== 'chest';
  $('#qg-target').hidden = stage !== 'target';
}
function setGold(R, gold, animate = false) {
  if (gold == null || gold === R.gold) return;
  const el = $('#qg-gold');
  if (animate) animateNumber(el, R.gold, gold, 650, fmtGold); else el.textContent = fmtGold(gold);
  const box = $('#qg-goldbox');
  box.classList.remove('up', 'down');
  void box.offsetWidth;
  box.classList.add(gold > R.gold ? 'up' : 'down');
  R.gold = gold;
  renderQuestLive(R);
}
const syncClock = (R, left) => { if (left != null) R.end = performance.now() + left * 1000; };

async function startQuestRun(b) {
  const R = { id: b.id, b, gold: 0, end: 0, sec: -1, over: false, locked: true, busy: false, stage: null, q: null, pending: null,
    targetsShown: false, raf: 0, live: new Map(), events: [], lastEv: 0, syncAt: 0, chan: null, poll: null,
    boss: b.kind === 'boss', total: 0, myHeal: 0, combo: 0, rage: false };
  S.quest = R;
  resetTally();
  setPresence('duel');
  show('quest');
  const view = $('#v-quest');
  view.classList.toggle('is-boss', R.boss);
  view.classList.remove('rage');
  $('#qg-boss').hidden = !R.boss;
  $('#qg-goldbox small').textContent = R.boss ? 'Tes dégâts' : 'Ton or';
  $('.qg-place small').textContent = R.boss ? 'Combo' : 'Place';
  $('#btn-quest-stop').textContent = R.boss ? 'Quitter le combat' : 'Quitter la chasse';
  $('#qg-tag').textContent = `${b.by_teacher ? '🎓 Avec la classe · ' : ''}${questWords(b)}`;
  $('#qg-gold').textContent = '0';
  $('#qg-time').textContent = mmss(b.minutes * 60);
  $('#qg-place').textContent = '–';
  if (R.boss) {
    $('#qg-boss-icon').textContent = bossOf(b.id).icon;
    $('#qg-boss-name').textContent = bossOf(b.id).name;
    $('#qg-boss-alert').textContent = '';
    renderBoss(R);
    renderCombo(R);
  }
  $('#qg-live').innerHTML = '';
  $('#qg-feed').innerHTML = '';
  $('#qg-prompt').textContent = '';
  $('#qg-options').innerHTML = '';
  questStage('q');
  // Gold-Stände und Meldungen alle 2 Sekunden abholen (Live-Nachrichten für jede Antwort wären bei 40 Leuten zu viel);
  // live kommt nur, wenn der Raum geschlossen oder vorzeitig beendet wird
  R.chan = sb.channel(`quest-${b.id}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'quests', filter: `id=eq.${b.id}` }, (p) => onQuestRow(R, p.new))
    .subscribe();
  R.poll = setInterval(() => loadQuestLive(R), 2000);
  loadQuestLive(R, true);
  let q;
  try { q = await rpc('quest_next', { p_quest: b.id }); } catch (e) { toast(errText(e)); return endQuest(true); }
  if (S.quest !== R || R.over) return;
  if (q.done) return endQuest(q.cancelled);
  syncClock(R, q.left);
  // Countdown nach der Startzeit des Servers – alle beginnen gleichzeitig
  const go = $('#quest-go');
  const target = performance.now() + (q.wait || 0) * 1000;
  let last = null;
  go.hidden = false;
  for (;;) {
    const left = target - performance.now();
    if (left <= 0) break;
    const n = Math.ceil(left / 1000);
    if (n !== last) { go.innerHTML = `<span>${n}</span>`; Sound.play('tick'); last = n; }
    await sleep(Math.min(left, (left % 1000) || 1000));
  }
  go.innerHTML = '<span>Allez !</span>';
  Sound.play('go');
  await sleep(350);
  go.hidden = true;
  if (S.quest !== R || R.over) return;
  runQuestClock(R);
  if (q.wait) questStep(); else applyQuestStep(R, q);
}

function runQuestClock(R) {
  const tick = () => {
    if (S.quest !== R || R.over) return;
    const left = Math.max(0, (R.end - performance.now()) / 1000);
    const sec = Math.ceil(left);
    if (sec !== R.sec) {
      R.sec = sec;
      $('#qg-time').textContent = mmss(sec);
      $('#v-quest').classList.toggle('hurry', left < 20);
      if (R.boss) bossClock(R, left);
    }
    if (left <= 0) { endQuest(); return; }
    R.raf = requestAnimationFrame(tick);
  };
  R.raf = requestAnimationFrame(tick);
}

function applyQuestStep(R, q) {
  if (q.done) return endQuest(q.cancelled);
  syncClock(R, q.left);
  R.syncAt = performance.now();
  setGold(R, q.gold);
  if (R.boss && q.combo != null) { R.combo = q.combo; renderCombo(R); }
  if (q.phase === 'chest') return showChests(R);
  if (q.phase === 'target') return showTargets(R, q.pending);
  showQuestion(R, q);
}
async function questStep() {
  const R = S.quest;
  if (!R || R.over) return;
  let q;
  try { q = await rpc('quest_next', { p_quest: R.id }); } catch (e) { toast(errText(e)); return endQuest(); }
  if (S.quest !== R || R.over) return;
  if (q.wait) { await sleep(q.wait * 1000); return questStep(); }
  applyQuestStep(R, q);
}

function showQuestion(R, q) {
  R.q = q;
  questStage('q');
  $('#qg-count').innerHTML = `#${q.idx + 1}` + bonusTag(q);
  $('#qg-dir').textContent = q.direction === 'de_fr' ? '🇩🇪 → 🇫🇷 En français ?' : '🇫🇷 → 🇩🇪 En allemand ?';
  const card = $('#qg-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#qg-prompt').textContent = q.prompt;
  $('#qg-options').innerHTML = q.options.map((o, i) => `<button class="opt" data-i="${i}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('');
  R.locked = false;
}

// Fehler bei einer Aktion: Runde vorbei ⇒ Ende, sonst Stand neu vom Server holen
function questFail(R, e) {
  R.busy = false;
  if (S.quest !== R) return;
  if (String(e?.message).includes('RUN_OVER')) { endQuest(); return; }
  toast(errText(e));
  questStep();
}

async function questAnswer(choice) {
  const R = S.quest;
  if (!R || R.locked || R.stage !== 'q' || !R.q || R.over) return;
  R.locked = true; R.busy = true;
  const btns = $$('#qg-options .opt');
  btns.forEach((b) => { b.disabled = true; });
  let r;
  try { r = await rpc('quest_answer', { p_quest: R.id, p_idx: R.q.idx, p_choice: choice }); } catch (e) { questFail(R, e); return; }
  tally(r);
  R.busy = false; R.syncAt = performance.now();
  if (S.quest !== R) return;
  btns.forEach((b, i) => b.classList.add(i === r.correct_index ? 'right' : i === choice ? 'wrong' : 'dim'));
  syncClock(R, r.left);
  if (R.boss) {
    R.combo = r.combo ?? 0;
    renderCombo(R);
    setGold(R, r.gold, true);
    R.myHeal += r.heal || 0;
    if (r.dmg || r.heal) { R.total += (r.dmg || 0) - (r.heal || 0); renderBoss(R); bossHit(R, r.dmg, r.heal); }
    if (r.combo === 5 || r.combo === 10) Sound.play('mult', 7);
    if (r.kill) { Sound.play('win'); confetti(); }
  }
  if (r.correct) { Sound.play('right'); await sleep(450); } else {
    Sound.play('wrong');
    if (navigator.vibrate) navigator.vibrate(100);
    await sleep(1300);
  }
  if (S.quest !== R || R.over) return;
  if (r.phase === 'chest') showChests(R); else questStep();
}

function showChests(R) {
  questStage('chest');
  $('#qg-chest-sub').textContent = 'Juste ! Choisis un coffre {{Truhe}} (touche 1–3).';
  $('#qg-chest-msg').className = 'qg-msg';
  $('#qg-chest-msg').textContent = '';
  $('#qg-chests').innerHTML = [0, 1, 2].map((i) => `
    <button class="chest" data-slot="${i}" style="animation-delay:${i * 70}ms" aria-label="Coffre ${i + 1}">
      <span class="chest-prize"></span>${CHEST_SVG}<span class="k">${i + 1}</span></button>`).join('');
  R.locked = false;
}
async function pickChest(slot) {
  const R = S.quest;
  if (!R || R.locked || R.stage !== 'chest' || R.over) return;
  R.locked = true; R.busy = true;
  const els = $$('#qg-chests .chest');
  els.forEach((el) => { el.disabled = true; });
  els[slot].classList.add('picked');
  Sound.play('tap');
  let r;
  try { r = await rpc('quest_chest', { p_quest: R.id, p_slot: slot }); } catch (e) { questFail(R, e); return; }
  R.syncAt = performance.now();
  if (S.quest !== R) return;
  els.forEach((el, i) => {
    const c = chestInfo(r.chests[i]);
    el.classList.add('open', i === slot ? 'mine' : 'other', c.tone);
    $('.chest-prize', el).innerHTML = `<i>${c.icon}</i><b>${esc(c.big)}</b>`;
  });
  const info = chestInfo(r.pick);
  const d = r.pick.delta || 0;
  $('#qg-chest-sub').textContent = 'Dans les coffres, il y avait :';
  const msg = $('#qg-chest-msg');
  msg.className = `qg-msg ${info.tone}`;
  msg.textContent = info.text + (d && r.pick.kind !== 'gain' ? ` (${d > 0 ? '+' : '−'}${fmtGold(Math.abs(d))} or)` : '');
  setGold(R, r.gold, true);
  R.busy = false;
  if (info.tone === 'good') Sound.play(r.pick.kind === 'gain' ? 'combo' : 'mult', 7);
  else if (info.tone === 'bad') Sound.play('lose');
  else if (info.tone === 'gold') Sound.play('ping');
  else Sound.play('tap');
  if (r.pick.kind === 'triple' && d > 0) confetti(70);
  await sleep(r.phase === 'target' ? 1300 : 1700);
  if (S.quest !== R || R.over) return;
  if (r.phase === 'target') showTargets(R, r.pick); else questStep();
}

function showTargets(R, pending) {
  questStage('target');
  R.pending = pending?.kind ? pending : { kind: 'swap' };
  R.targetsShown = false;
  const steal = R.pending.kind === 'steal';
  $('#qg-target-title').textContent = steal ? `🦊 À qui voles-tu {{klauen}} ${R.pending.pct} % ?` : '🔄 Avec qui échanges-tu {{tauschen}} ?';
  $('#qg-target-sub').textContent = steal ? 'Touche une personne – son or arrive tout de suite chez toi.'
    : `Tu as ${fmtGold(R.gold)} d’or. Après, tu as l’or de l’autre personne – et elle a le tien.`;
  $('#qg-target-msg').className = 'qg-msg';
  $('#qg-target-msg').textContent = '';
  R.locked = false;
  renderTargets(R);
}
// Reihenfolge wird einmal festgelegt – nichts verrutscht, während man tippt
function renderTargets(R) {
  if (R.stage !== 'target' || R.targetsShown) return;
  const steal = R.pending?.kind === 'steal';
  const list = [...R.live.values()].filter((p) => p.player_id !== S.me.id).sort((a, b) => b.gold - a.gold);
  R.targetsShown = list.length > 0;
  $('#qg-targets').innerHTML = list.map((p) => `
    <button class="target" data-target="${p.player_id}">
      ${avatar(p)}<span class="t-name">${esc(p.name)}</span>
      <span class="t-gold">${fmtGold(p.gold)}<i class="coin" aria-hidden="true"></i></span>
      ${steal ? `<span class="t-gain">+${fmtGold(Math.floor((p.gold * R.pending.pct) / 100))}</span>`
    : `<span class="t-gain ${p.gold > R.gold ? '' : 'down'}">${p.gold > R.gold ? '▲' : '▼'}</span>`}
    </button>`).join('') || '<p class="muted">Chargement des joueurs…</p>';
}
async function pickTarget(pid) {
  const R = S.quest;
  if (!R || R.locked || R.stage !== 'target' || R.over) return;
  R.locked = true; R.busy = true;
  $$('#qg-targets .target').forEach((b) => { b.disabled = true; b.classList.toggle('picked', b.dataset.target === pid); });
  let r;
  try { r = await rpc('quest_target', { p_quest: R.id, p_target: pid }); } catch (e) { questFail(R, e); return; }
  R.syncAt = performance.now();
  if (S.quest !== R) return;
  const t = R.live.get(pid);
  const name = t?.name || 'jemand';
  if (t) t.gold = r.target_gold;
  const msg = $('#qg-target-msg');
  if (r.kind === 'steal') {
    msg.className = `qg-msg ${r.amount > 0 ? 'good' : 'soft'}`;
    msg.textContent = r.amount > 0 ? `+${fmtGold(r.amount)} d’or de ${name} !` : `${name} n’avait pas d’or … 🙈`;
    Sound.play(r.amount > 0 ? 'mult' : 'tap');
  } else {
    msg.className = `qg-msg ${r.amount >= 0 ? 'good' : 'bad'}`;
    msg.textContent = `Échangé avec ${name} ! Tu as maintenant ${fmtGold(r.gold)} d’or.`;
    Sound.play(r.amount >= 0 ? 'mult' : 'lose');
  }
  setGold(R, r.gold, true);
  R.busy = false;
  await sleep(1400);
  if (S.quest !== R || R.over) return;
  questStep();
}

/* ---------- Live: Rangliste, Meldungen, Ende durch die Lehrkraft ---------- */
async function loadQuestLive(R, silent = false) {
  const t0 = performance.now();
  const [{ data: ps }, { data: ev }] = await Promise.all([
    sb.from('quest_players').select(`player_id,name,hue,class_id,gold,correct${R.boss ? ',heal' : ''}`).eq('quest_id', R.id),
    sb.from('quest_events').select('id,actor,target,kind,amount').eq('quest_id', R.id).gt('id', R.lastEv).order('id').limit(30),
  ]);
  if (S.quest !== R) return;
  // Boss: Schaden der anderen vom Server, der eigene ist hier immer aktuell (kein Zurückspringen der Leiste)
  if (R.boss && ps) {
    R.total = ps.reduce((s, p) => (p.player_id === S.me.id ? s : s + p.gold - (p.heal || 0)), 0) + R.gold - R.myHeal;
    renderBoss(R);
  }
  // eigener Stand nur übernehmen, wenn die Abfrage nicht älter ist als die letzte eigene Aktion
  (ps || []).forEach((row) => setQuestLive(R, row, t0 >= R.syncAt));
  (ev || []).forEach((e) => onQuestEvent(R, e, silent));
  renderQuestLive(R);
  renderQuestFeed(R);
  renderTargets(R);
}
function setQuestLive(R, row, mineOk = true) {
  R.live.set(row.player_id, { ...R.live.get(row.player_id), ...hideName(row) });
  if (row.player_id === S.me.id && mineOk && !R.busy && row.gold != null && row.gold !== R.gold) setGold(R, row.gold, true);
}
function onQuestRow(R, row) {
  if (S.quest !== R || R.over || !row) return;
  if (row.status === 'cancelled') { endQuest(true); return; }
  // Lehrkraft hat die Runde vorzeitig beendet
  if (row.status === 'finished' || (row.ends_at && R.b.ends_at && Date.parse(row.ends_at) < Date.parse(R.b.ends_at) - 1000)) {
    R.end = Math.min(R.end, performance.now());
  }
}
async function resumeQuest(R) {
  loadQuestLive(R);
  try {
    const q = await rpc('quest_next', { p_quest: R.id });
    if (S.quest !== R || R.over) return;
    if (q.done) endQuest(q.cancelled); else syncClock(R, q.left);
  } catch { /* nächster Versuch beim nächsten Schritt */ }
}

function renderQuestLive(R) {
  const mine = R.live.get(S.me.id);
  if (mine) mine.gold = R.gold;
  const list = [...R.live.values()].sort((a, b) => b.gold - a.gold || b.correct - a.correct);
  const myPlace = list.findIndex((p) => p.player_id === S.me.id) + 1;
  if (!R.boss) $('#qg-place').textContent = myPlace ? `${myPlace}/${list.length}` : '–';
  const top = myPlace > 5 ? [...list.slice(0, 4), list[myPlace - 1]] : list.slice(0, 5);
  $('#qg-live').innerHTML = top.map((p) => {
    const i = list.indexOf(p);
    const lead = i === 0 && p.gold > 0;
    return `<li class="${p.player_id === S.me.id ? 'me' : ''} ${lead ? 'lead' : ''}">
      <span class="lr">${lead ? '👑' : i + 1}</span><b>${esc(p.name)}</b><span class="ls">${fmtGold(p.gold)}</span></li>`;
  }).join('');
}

const QUEST_EVENT = {
  steal: (a, t, e) => `🦊 ${a} vole ${fmtGold(e.amount)} d’or à ${t}`,
  swap: (a, t) => `🔄 ${a} échange avec ${t}`,
  double: (a, t, e) => `✨ ${a} : or ×2 (+${fmtGold(e.amount)})`,
  triple: (a, t, e) => `🌟 ${a} : or ×3 (+${fmtGold(e.amount)})`,
  lose: (a, t, e) => `💸 ${a} perd ${fmtGold(e.amount)} d’or`,
  fire: (a) => `🔥 ${a} : 10 de suite – dégâts triples !`,
  kill: (a) => `⚔️ ${a} donne le dernier coup !`,
};
function onQuestEvent(R, e, silent = false) {
  if (S.quest !== R || !e?.id || e.id <= R.lastEv) return;
  R.lastEv = e.id;
  if (e.actor === S.me.id || !QUEST_EVENT[e.kind]) return;   // eigene Aktionen sieht man schon auf dem Bildschirm
  const hitMe = e.target === S.me.id;
  const a = R.live.get(e.actor)?.name || '?';
  const t = hitMe ? 'toi' : R.live.get(e.target)?.name || '?';
  R.events.unshift({ id: e.id, text: QUEST_EVENT[e.kind](a, t, e), me: hitMe });
  R.events.length = Math.min(R.events.length, 3);
  if (silent) return;
  renderQuestFeed(R);
  if (hitMe) {
    Sound.play(e.kind === 'steal' ? 'wrong' : 'ping');
    const box = $('#qg-goldbox');
    box.classList.remove('hit'); void box.offsetWidth; box.classList.add('hit');
    toast(e.kind === 'steal' ? `🦊 ${a} t’a volé ${fmtGold(e.amount)} d’or !` : `🔄 ${a} a échangé avec toi !`, 3500);
  }
}
function renderQuestFeed(R) {
  $('#qg-feed').innerHTML = R.events.map((x) => `<li class="${x.me ? 'me' : ''}">${esc(x.text)}</li>`).join('');
}

/* ---------- Ende und Ergebnis ---------- */
async function endQuest(aborted = false) {
  const R = S.quest;
  if (!R || R.over) return;
  R.over = true;
  cancelAnimationFrame(R.raf);
  clearInterval(R.poll);
  if (R.chan) sb.removeChannel(R.chan);
  $('#v-quest').classList.remove('hurry', 'rage');
  $$('#qg-options .opt, #qg-chests .chest, #qg-targets .target').forEach((b) => { b.disabled = true; });
  const go = $('#quest-go');
  if (aborted) {
    go.hidden = true; S.quest = null; setPresence('idle'); show('lobby'); loadBattles();
    // auch eine abgebrochene Runde kann schon als "heute geübt" zählen
    const was = S.me;
    rpc('get_me').then((me) => {
      if (!me || busy()) return;
      S.me = me; renderMe();
      const boost = boostSince(was);
      if (boost) toast(`🎁 ${me.day_streak} jours d’affilée : +${boost} points !`, 4500);
    }).catch(() => {});
    return;
  }
  $('#qg-time').textContent = '0:00';
  go.hidden = false;
  go.innerHTML = `<span>${R.boss && R.total >= (R.b.boss_hp || Infinity) ? 'Victoire !' : 'Fini !'}</span>`;
  Sound.play('tick');
  let res = null;
  for (let i = 0; i < 12 && !res; i++) {
    try { res = await rpc('quest_result', { p_quest: R.id }); } catch (e) {
      if (!String(e.message).includes('NOT_FINISHED')) { toast(errText(e)); break; }
      await sleep(800);
    }
  }
  go.hidden = true;
  const before = { ...S.me };
  try { S.me = await rpc('get_me'); } catch { /* alter Stand bleibt */ }
  S.quest = null;
  setPresence('idle');
  await loadPlayers();
  renderLists(); renderMe();
  if (!res) { show('lobby'); return; }
  showQuestResult(res, before);
}

function showBossResult(r, before) {
  const ps = (r.players || []).map((p) => ({ ...p, name: S.players.get(p.id)?.name || hideName(p).name }));
  const boss = bossOf(r.id);
  const won = !!r.boss_won;
  const mine = ps.find((p) => p.id === S.me.id) || { gold: 0, correct: 0, bonus: 0, gained: 0, heal: 0 };
  const total = ps.reduce((s, p) => s + p.gold - (p.heal || 0), 0);
  const left = Math.max(0, (r.boss_hp || 0) - total);
  const hero = won ? ['🏆', 'Victoire !', `${boss.name} est battu – ensemble, vous avez fait ${fmtGold(total)} de dégâts {{Schaden}} !`]
    : [boss.icon, `${boss.name} a gagné …`, `Il lui reste ${fmtGold(left)} points de vie sur ${fmtGold(r.boss_hp)}. La prochaine fois, vous y arriverez !`];
  $('#result-hero').className = `result-hero ${won ? 'win' : 'loss'}`;
  $('#result-hero').innerHTML = `<div class="emblem">${hero[0]}</div><h1>${esc(hero[1])}</h1><p>${esc(hero[2])}</p>`;
  $('#result-score').className = 'card result-score battle-rank';
  $('#result-score').innerHTML = `<p class="muted small boss-res-head">Les héros et héroïnes – par dégâts</p><ol>${ps.map((p, i) => `
    <li class="${p.id === S.me.id ? 'me' : ''}" style="animation-delay:${Math.min(i, 12) * 70}ms">
      <span class="medal">${i === 0 && p.gold > 0 ? '⚔️' : i + 1}</span>${avatar(p)}
      <span class="bn"><b>${esc(p.name)}</b><small>${p.correct} justes${p.heal ? ` · ${p.heal} soins 💚` : ''}</small></span>
      <span class="num">${fmtGold(p.gold)}</span></li>`).join('')}</ol>`;
  const notes = [];
  if (mine.counted !== false) {
    if (mine.bonus) notes.push(`+${mine.bonus} bonus mots`);
    if (won && mine.correct >= 3) notes.push('+20 bonus victoire');
    else if (won) notes.push('Bonus victoire à partir de 3 bonnes réponses');
  } else notes.push('Déjà 5 jeux de classe aujourd’hui – celui-ci, c’est juste pour le plaisir.');
  const queue = pointsCard(before, mine.gained ?? 0, notes);
  renderReview(r.review || []);
  $('#btn-rematch').textContent = '💰 Ma chasse au trésor';
  $('#btn-back').textContent = 'Retour à l’arène';
  $('#btn-back').onclick = () => { show('lobby'); Sound.play('tap'); };
  $('#btn-rematch').onclick = () => { show('lobby'); openQuest(); };
  show('result');
  Sound.play(won ? 'win' : 'tap');
  if (won) confetti();
  afterResult(queue);
  loadBattles();
}

function showQuestResult(r, before) {
  if (r.kind === 'boss') return showBossResult(r, before);
  const ps = (r.players || []).map((p) => ({ ...p, name: S.players.get(p.id)?.name || hideName(p).name }));
  const n = ps.length;
  const mine = ps.find((p) => p.id === S.me.id) || { place: n, gold: 0, correct: 0, bonus: 0, gained: 0 };
  const won = mine.place === 1 && mine.gold > 0;
  const hero = won ? ['👑', 'Le trésor est à toi !', `Tu as le plus d’or – devant ${n - 1} ${n === 2 ? 'personne' : 'personnes'} !`]
    : mine.place === 2 ? ['🥈', '2e place !', 'Presque tout le trésor – la prochaine fois, il est à toi.']
      : mine.place === 3 ? ['🥉', '3e place !', 'Sur le podium – bravo !']
        : ['💪', `${mine.place}e place`, 'Chaque bonne réponse est une nouvelle chance de gagner de l’or !'];
  $('#result-hero').className = `result-hero ${won ? 'win' : 'loss'}`;
  $('#result-hero').innerHTML = `<div class="emblem">${hero[0]}</div><h1>${hero[1]}</h1><p>${hero[2]}</p>`;
  $('#result-score').className = 'card result-score battle-rank';
  $('#result-score').innerHTML = `<ol>${ps.map((p, i) => `
    <li class="${p.id === S.me.id ? 'me' : ''}" style="animation-delay:${Math.min(i, 12) * 70}ms">
      <span class="medal">${['🥇', '🥈', '🥉'][p.place - 1] || p.place}</span>${avatar(p)}
      <span class="bn"><b>${esc(p.name)}</b><small>${p.correct} justes</small></span>
      <span class="num">${fmtGold(p.gold)}<i class="coin" aria-hidden="true"></i></span></li>`).join('')}</ol>`;
  const notes = [];
  if (mine.counted !== false) {
    if (mine.bonus) notes.push(`+${mine.bonus} bonus mots`);
    if (mine.gold > 0 && n > mine.place) notes.push(`+${5 * Math.min(7, n - mine.place)} bonus de place`);
  } else notes.push('Déjà 5 chasses au trésor aujourd’hui – celle-ci, c’est juste pour le plaisir.');
  const queue = pointsCard(before, mine.gained ?? 0, notes);
  renderReview(r.review || []);
  $('#btn-rematch').textContent = r.by_teacher ? '💰 Ma chasse au trésor' : '💰 Nouvelle chasse';
  $('#btn-back').textContent = 'Retour à l’arène';
  $('#btn-back').onclick = () => { show('lobby'); Sound.play('tap'); };
  $('#btn-rematch').onclick = () => { show('lobby'); openQuest(); };
  show('result');
  Sound.play(won ? 'win' : mine.place <= 3 ? 'right' : 'tap');
  if (won) confetti();
  afterResult(queue);
  loadBattles();
}

$('#qg-options').addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (b && !b.disabled) questAnswer(+b.dataset.i);
});
$('#qg-chests').addEventListener('click', (e) => {
  const b = e.target.closest('.chest');
  if (b && !b.disabled) pickChest(+b.dataset.slot);
});
$('#qg-targets').addEventListener('click', (e) => {
  const b = e.target.closest('.target');
  if (b && !b.disabled) pickTarget(b.dataset.target);
});
$('#btn-quest-stop').addEventListener('click', () => {
  if (!confirm(S.quest?.boss ? 'Quitter vraiment le combat ? Ta classe continue sans toi.'
    : 'Quitter vraiment la chasse au trésor ? Ton or reste dans le classement jusqu’à la fin – mais les autres peuvent encore t’en voler.')) return;
  endQuest(true);
});

$('#b-options').addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (!b || b.disabled) return;
  if (b.dataset.s) pickStake(+b.dataset.s); else blitzAnswer(+b.dataset.i);
});
$('#btn-blitz-stop').addEventListener('click', () => {
  if (S.run?.kind === 'battle' && !confirm('Quitter vraiment la bataille ? Tes points jusqu’ici restent.')) return;
  endBlitz(true);
});

/* =====================================================================
   Vokabelwelten: allein üben, Ort für Ort (eine Unité = ein Ort), an jedem Ort Stationen.
   Fragen, Bewertung, Lernstufe und Punkte kommen vom Server (world_* in schema.sql).
   Eine Runde steht beim Start fest: Pause, Neuladen oder Funkloch – es geht an derselben Stelle weiter.
   ===================================================================== */
const WORLD = { n: [5, 10, 15].includes(+localStorage.getItem('vd-world-n')) ? +localStorage.getItem('vd-world-n') : 10, map: null, open: null };
const STATIONS = {
  markt: { icon: '🏪', name: 'Le marché', desc: 'Reconnaître les mots · dans les deux sens' },
  schnell: { icon: '🏎️', name: 'La voie rapide', desc: '8 secondes par mot · juste et rapide = +1' },
  schmiede: { icon: '🔨', name: 'La forge', desc: 'Écrire toi-même en français' },
  hoer: { icon: '🦇', name: 'La grotte des sons', desc: 'Écouter, comprendre, écrire' },
  pruefung: { icon: '🏆', name: 'L’examen', desc: 'Tout mélangé · sans aide · avec un temps limite' },
};
const PLAYABLE = Object.keys(STATIONS);
// Einstellungen der Lehrkraft (world_map.settings); ohne Angabe ist alles an
const worldCfg = () => WORLD.map?.settings || { enabled: true, stations: PLAYABLE, timer: true, n: null, direction: 'both', focus_seq: null };
const stationOn = (k) => worldCfg().stations.includes(k) && (k !== 'schnell' || worldCfg().timer);
const stationsOn = () => PLAYABLE.filter(stationOn);
const roundN = () => worldCfg().n || WORLD.n;

/* ---------- Rucksack: kosmetische Belohnungen (Katalog und Bedingungen kommen vom Server) ---------- */
const LOOK_KINDS = [['companion', 'Compagnon', 'marche avec toi dans les mondes'], ['frame', 'Cadre', 'autour de chaque question'],
  ['bg', 'Fond', 'pendant la partie'], ['effect', 'Effet de série', 'à 5, 10, 15 … bonnes réponses de suite']];
const NEED = { stars: ['étoile', 'étoiles'], sicher: ['mot maîtrisé', 'mots maîtrisés'], exams: ['examen réussi', 'examens réussis'] };
const BURST = { etincelles: ['✨', '⭐'], coeurs: ['💖', '💕'], croissants: ['🥐', '🥖'], feux: ['🎆', '🎇', '✨'] };
// Drei Namen kommen aus world_catalog() noch auf Deutsch
const LOOK_FR = { 'Kein Begleiter': 'Pas de compagnon', Schlicht: 'Simple', 'Keine Effekte': 'Pas d’effet' };
const lookName = (x) => LOOK_FR[x.name] || x.name;
const look = () => WORLD.map?.look || { wear: { companion: 'none', frame: 'simple', bg: 'classique', effect: 'etincelles' }, progress: {}, catalog: [] };
const lookItem = (kind, id) => look().catalog.find((x) => x.kind === kind && x.id === id);
const isUnlocked = (x, pr = look().progress) => !x.need || (pr[x.need] || 0) >= x.n;
const buddy = () => { const c = look().wear.companion; return c && c !== 'none' ? lookItem('companion', c)?.icon || '' : ''; };
const unlockedIds = () => new Set(look().catalog.filter((x) => isUnlocked(x)).map((x) => `${x.kind}/${x.id}`));

// Aussehen der Runde: Hintergrund, Kartenrahmen, Begleiter
function applyLook() {
  const w = look().wear;
  $('#v-world').dataset.bg = w.bg;
  $('#w-card').dataset.frame = w.frame;
  $('#w-buddy').textContent = buddy();
  $('#w-buddy').hidden = !buddy();
}
// kurzer Effekt bei einer Serie (nicht bei „Bewegung reduzieren“ und nicht bei „Keine Effekte“)
function lookBurst() {
  const icons = BURST[look().wear.effect];
  if (!icons || reduceMotion) return;
  const box = document.createElement('div');
  box.className = 'w-burst';
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2, d = 70 + (i % 3) * 30;
    return `<span style="--x:${Math.round(Math.cos(a) * d)}px;--y:${Math.round(Math.sin(a) * d)}px;--d:${(i % 4) * 40}ms">${icons[i % icons.length]}</span>`;
  }).join('');
  $('#w-card').append(box);
  setTimeout(() => box.remove(), 1300);
}

function openBackpack(kind = 'companion') {
  const L = look(), pr = L.progress || {};
  const items = L.catalog.filter((x) => x.kind === kind);
  const m = openModal(`
    <div class="bp">
      <div class="bp-head"><span class="bp-ic" aria-hidden="true">🎒</span>
        <div><h2>Ton sac à dos</h2><p class="muted small">Juste pour le look – débloqué {{freigeschaltet}} grâce à ce que tu as appris.</p></div></div>
      <p class="bp-prog"><span>★ <b>${pr.stars || 0}</b> étoiles</span><span>✅ <b>${pr.sicher || 0}</b> mots maîtrisés</span><span>🏆 <b>${pr.exams || 0}</b> ${(pr.exams || 0) === 1 ? 'examen' : 'examens'}</span></p>
      <div class="seg small bp-tabs" role="tablist">${LOOK_KINDS.map(([k, n]) => `<button class="seg-btn ${k === kind ? 'is-on' : ''}" role="tab" aria-selected="${k === kind}" data-kind="${k}">${n}</button>`).join('')}</div>
      <p class="muted small bp-sub">${LOOK_KINDS.find(([k]) => k === kind)[2]}</p>
      <div class="bp-grid">${items.map((x) => {
        const open = isUnlocked(x, pr), on = L.wear[kind] === x.id;
        const left = open ? 0 : x.n - (pr[x.need] || 0);
        return `<button class="bp-item ${on ? 'on' : ''} ${open ? '' : 'locked'}" data-item="${x.id}" ${open ? '' : 'aria-disabled="true"'}
                  aria-pressed="${on}" aria-label="${esc(lookName(x))}${open ? (on ? ', porté' : '') : `, bloqué : encore ${left} ${NEED[x.need][left === 1 ? 0 : 1]}`}">
          <span class="bp-icon ${kind === 'frame' ? `fr-${x.id}` : kind === 'bg' ? `bg-${x.id}` : ''}" aria-hidden="true">${open ? x.icon : '🔒'}</span>
          <b>${esc(lookName(x))}</b>
          <small>${on ? '✓ porté' : open ? 'toucher' : `encore ${left} ${NEED[x.need][left === 1 ? 0 : 1]}`}</small>
        </button>`;
      }).join('')}</div>
      <div class="actions single"><button class="link-btn" data-x>Fermer</button></div>
    </div>`);
  m.onclick = async (e) => {
    if (e.target.closest('[data-x]')) { closeModal(); return; }
    const t = e.target.closest('[data-kind]');
    if (t) { openBackpack(t.dataset.kind); return; }
    const b = e.target.closest('[data-item]');
    if (!b || b.classList.contains('on')) return;
    if (b.classList.contains('locked')) { toast(`🔒 ${b.querySelector('small').textContent} – et c’est à toi.`, 2500); return; }
    b.disabled = true;
    try {
      const r = await rpc('world_wear', { p_kind: kind, p_item: b.dataset.item });
      WORLD.map.look = r;
      Sound.play('tap');
      renderWorldMap();
      openBackpack(kind);
    } catch (err) { b.disabled = false; toast(worldErr(err), 3500); }
  };
}
const WORLD_THEME = {
  1: { name: 'Le Village', icon: '🥐', nodes: ['🏡', '🥖', '🧀', '🚲', '🌻', '🎪', '🐓'] },
  2: { name: 'La Côte', icon: '⛵', nodes: ['🐚', '🏖️', '⚓', '🦀', '🌊', '🐬'] },
  3: { name: 'Les Montagnes', icon: '🏔️', nodes: ['🌲', '🐐', '⛷️', '🏕️', '🦅', '🧗'] },
  4: { name: 'La Capitale', icon: '🗼', nodes: ['🚇', '🥐', '🎨', '🏛️', '🎭', '🎵', '⛲', '📚'] },
};
const STAGE = { neu: 'nouveau', uebung: 'en cours', fast: 'presque maîtrisé', sicher: 'maîtrisé', faellig: 'à réviser' };
const REASON = {
  accent: 'Attention aux accents.',
  article: 'Pense à l’article.',
  typo: 'Juste une petite faute de frappe {{Tippfehler}}.',
  gender: 'Regarde l’article : le genre {{Geschlecht}} n’est pas bon (masculin/féminin).',
  time: 'Le temps était écoulé. La prochaine fois, ça va marcher !',
};
// Vorlesen (Hörhöhle, Aussprache im Feedback) mit der französischen Stimme des Geräts
const Speech = {
  ok: 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined',
  voice: null,
  pickVoice() {
    if (!this.ok) return;
    const vs = speechSynthesis.getVoices();
    if (!vs.length) return;   // Liste kommt manchmal erst später (voiceschanged)
    const fr = vs.filter((v) => /^fr/i.test(v.lang));
    this.voice = fr.find((v) => /fr[-_]FR/i.test(v.lang) && v.localService) || fr.find((v) => /fr[-_]FR/i.test(v.lang)) || fr[0] || null;
    if (!fr.length) this.ok = false;
  },
  // iOS spricht erst, nachdem einmal direkt bei einem Tipp etwas gesagt wurde
  unlock() {
    if (!this.ok || this.unlocked) return;
    this.unlocked = true;
    try { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); } catch { /* egal */ }
  },
  say(text, slow) {
    if (!this.ok || !text) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.voice?.lang || 'fr-FR';
    if (this.voice) u.voice = this.voice;
    u.rate = slow ? 0.6 : 0.9;
    speechSynthesis.speak(u);
  },
  stop() { if (this.ok) speechSynthesis.cancel(); },
};
if (Speech.ok) { Speech.pickVoice(); speechSynthesis.addEventListener?.('voiceschanged', () => Speech.pickVoice()); }
const speakBtn = (text, label = 'Écouter') => (Speech.ok && text ? `<button type="button" class="w-say" data-say="${esc(text)}" aria-label="${label}" title="${label}">🔊</button>` : '');
const ACCENTS = ['é', 'è', 'ê', 'à', 'â', 'ç', 'ô', 'î', 'ï', 'ù', 'û', 'ë', 'œ'];
const starStr = (n) => '★'.repeat(n || 0) + '☆'.repeat(3 - (n || 0));
const worldTheme = (band) => WORLD_THEME[band] || WORLD_THEME[1];
const worldNode = (u) => { const t = worldTheme(u.band); return t.nodes[(u.unit || 0) % t.nodes.length]; };
// Fehlermeldungen ohne Technik: bekannte Fälle erklären, sonst freundlich um einen neuen Versuch bitten
const worldErr = (e) => {
  const m = e?.message || String(e);
  const k = Object.keys(ERR).find((key) => m.includes(key));
  return k ? ERR[k] : 'Ça n’a pas marché. Réessaie tout de suite.';
};
const isNetErr = (e) => /fetch|network|Load failed|NetworkError/i.test(e?.message || String(e));

/* ---------- Weltkarte ---------- */
async function loadWorldMap() {
  let ok = true;
  await Promise.all([
    rpc('world_map').then((m) => { WORLD.map = m; }, (e) => {
      ok = false;
      if (!WORLD.map) $('#world-map').innerHTML = `<p class="muted">${esc(worldErr(e))}</p>`;
    }),
    loadAdventures(),
  ]);
  if (ok) renderWorldMap();
}
function renderWorldMap() {
  const m = WORLD.map;
  if (!m) return;
  const cfg = worldCfg();
  $$('#world-n .seg-btn').forEach((b) => b.classList.toggle('is-on', +b.dataset.n === WORLD.n));
  $('#world-n').hidden = !!cfg.n || !cfg.enabled;
  if (!cfg.enabled) {
    $('#world-resume').hidden = true;
    $('#world-focus').hidden = true;
    $('#world-map').innerHTML = `<div class="card world-off"><span aria-hidden="true">🌙</span>
      <p><b>Les mondes sont désactivés {{ausgeschaltet}} pour ta classe en ce moment.</b><br>
      <span class="muted">Tu peux quand même jouer : en duel, en partie éclair ou dans ta collection.</span></p></div>`;
    return;
  }
  const fu = cfg.focus_seq && m.units.find((u) => u.seq === cfg.focus_seq && u.open);
  $('#world-focus').hidden = !fu;
  if (fu) {
    $('#world-focus').innerHTML = `<span class="wr-ic" aria-hidden="true">📌</span>
      <span class="wr-txt"><b>En ce moment en classe</b><small>${esc(unitLong(fu.seq))} · ${fu.sicher} mots maîtrisés sur ${fu.words}</small></span>
      <button class="btn btn-primary" data-focus="${fu.seq}">Y aller</button>`;
  }
  const act = m.active;
  const box = $('#world-resume');
  box.hidden = !act;
  if (act) {
    const st = STATIONS[act.station] || STATIONS.markt;
    box.innerHTML = `<span class="wr-ic" aria-hidden="true">${st.icon}</span>
      <span class="wr-txt"><b>Ta partie t’attend</b><small>${st.name} · ${esc(unitLong(act.seq))} · ${act.done} sur ${act.n} faits</small></span>
      <button class="btn btn-duel" data-resume="${act.id}">▶ Continuer</button>`;
  }
  const bands = [...new Set(m.units.map((u) => u.band))].sort((a, b) => a - b);
  const cur = m.units.find((u) => u.seq === m.unit_seq)?.band ?? bands[bands.length - 1];
  let side = 0;   // Halte abwechselnd links und rechts (Abenteuer sind eigene Halte nach ihrer Unité)
  $('#world-map').innerHTML = bands.map((b) => {
    const us = m.units.filter((u) => u.band === b);
    const t = worldTheme(b);
    const stars = us.reduce((s, u) => s + stationsOn().reduce((k, st) => k + (u.stars?.[st] || 0), 0), 0);
    const due = us.filter((u) => u.open).reduce((s, u) => s + u.faellig, 0);
    return `<details class="wworld b${b}" ${b === cur ? 'open' : ''}>
      <summary><span class="ww-ic" aria-hidden="true">${t.icon}</span>
        <span class="ww-name"><small>Monde ${b} · À plus! ${b}</small><b>${t.name}</b></span>
        <span class="ww-meta">${due ? `<span class="pill bad" title="Mots à réviser">⏰ ${due}</span>` : ''}<span class="pill gold" title="Étoiles dans ce monde">★ ${stars}/${us.length * stationsOn().length * 3}</span></span></summary>
      <ol class="wpath">${us.map((u) => {
        const here = u.seq === m.unit_seq;
        const share = u.words ? u.sicher / u.words : 0;
        return `<li class="wstop ${side++ % 2 ? 'r' : 'l'}">
          <button class="wnode ${u.open ? '' : 'locked'} ${here ? 'here' : ''}" data-seq="${u.seq}"
                  aria-label="${esc(unitLong(u.seq))}${u.open ? `, ${u.sicher} mots maîtrisés sur ${u.words}` : ' – pas encore en classe'}">
            <span class="wn-ring" style="--p:${Math.round(share * 100)}"><span class="wn-ic" aria-hidden="true">${u.open ? worldNode(u) : '🔒'}</span></span>
            <span class="wn-txt"><b>${esc(unitShort(u))}</b>
              ${u.open ? `<small class="wn-stars" aria-label="Étoiles : ${stationsOn().map((s) => `${STATIONS[s].name} ${u.stars?.[s] || 0}`).join(', ')}">${stationsOn().map((s) => `<span class="${u.stars?.[s] ? '' : 'zero'}">${STATIONS[s].icon}${u.stars?.[s] || 0}★</span>`).join(' ')}</small>` : '<small>pas encore en classe</small>'}
              ${u.open && u.faellig ? `<small class="wn-due">⏰ ${u.faellig} à réviser</small>` : ''}
              ${here ? `<small class="wn-here">📍 Vous êtes ici${buddy() ? ` <span class="wn-buddy">${buddy()}</span>` : ''}</small>` : ''}</span>
          </button></li>${advAt(u.seq).map((a) => advStop(a, side++)).join('')}`;
      }).join('')}</ol></details>`;
  }).join('');
}

function openWorldPlace(seq) {
  const u = WORLD.map?.units.find((x) => x.seq === seq);
  if (!u) return;
  if (!u.open) { toast('🔒 Vous n’avez pas encore fait cette unité en classe. Quand ce sera fait : touche « changer » à côté de « Appris jusqu’à ».', 4500); return; }
  const parts = [['sicher', u.sicher], ['faellig', u.faellig], ['fast', u.fast], ['uebung', u.uebung], ['neu', u.neu]];
  const needs = ['markt', 'schmiede'].filter((k) => worldCfg().stations.includes(k));
  const examOk = needs.every((k) => (u.stars?.[k] || 0) >= 1);
  const m = openModal(`
    <div class="wplace">
      <div class="wp-head"><span class="wp-ic" aria-hidden="true">${worldNode(u)}</span>
        <div><small class="muted">Monde ${u.band} · ${esc(worldTheme(u.band).name)}</small><h2>${esc(unitLong(seq))}</h2></div></div>
      <div class="wp-stack" aria-hidden="true">${parts.map(([k, n]) => (n ? `<i class="s-${k}" style="flex:${n}"></i>` : '')).join('')}</div>
      <p class="wp-legend">${parts.filter(([, n]) => n).map(([k, n]) => `<span><i class="s-${k}"></i>${n} ${STAGE[k]}</span>`).join('')}</p>
      ${advCards(seq)}
      <div class="wp-stations">${Object.entries(STATIONS).map(([k, s]) => {
        const why = !stationOn(k) ? 'désactivé par votre prof'
          : k === 'pruefung' && !examOk ? `🔒 il faut 1 étoile : ${needs.map((x) => `${STATIONS[x].icon} ${STATIONS[x].name}`).join(' et ')}`
            : k === 'hoer' && !Speech.ok ? 'Ton appareil ne peut pas lire le français à voix haute' : '';
        return `
        <button class="wst ${why ? 'soon' : ''}" data-station="${k}" ${why ? 'disabled' : ''}>
          <span class="wst-ic" aria-hidden="true">${s.icon}</span>
          <span class="wst-txt"><b>${s.name}</b><small>${why || (k === 'pruefung' && !worldCfg().timer ? 'Tout mélangé · sans aide' : s.desc)}</small></span>
          ${why ? '' : `<span class="wst-stars" aria-label="${u.stars?.[k] || 0} étoiles sur 3">${starStr(u.stars?.[k])}</span>`}
        </button>`;
      }).join('')}</div>
      <p class="muted small">${roundN()} questions par partie${worldCfg().n ? ' (choisi par votre prof)' : ' (modifiable sur la carte)'}. Points comme d’habitude : bonus mots pour chaque mot juste.
        ${u.typeable < u.words ? ` À la forge, il y a ${u.typeable} mots sur ${u.words} – sans les phrases à trous {{Lückensätze}} ni les explications.` : ''}</p>
      <div class="actions single"><button class="link-btn" data-x>Fermer</button></div>
    </div>`);
  m.onclick = (e) => {
    if (e.target.closest('[data-x]')) { closeModal(); return; }
    const av = e.target.closest('[data-adv]');
    if (av && !av.disabled) { Sound.play('tap'); openAdvIntro(av.dataset.adv); return; }
    const b = e.target.closest('[data-station]');
    if (b && !b.disabled) { Speech.unlock(); closeModal(); startWorld(seq, b.dataset.station); }
  };
}

/* ---------- Runde ---------- */
async function startWorld(seq, station) {
  if (busy()) return;
  let id;
  try { id = await rpc('world_start', { p_seq: seq, p_station: station, p_n: roundN(), p_audio: Speech.ok }); } catch (e) { toast(worldErr(e), 4500); loadWorldMap(); return; }
  Sound.play('go');
  playWorld(id, { seq, station });
}
function playWorld(id, info) {
  if (busy()) return;
  S.world = { id, ...info, q: null, locked: true, answered: false, last: null };
  resetTally();
  setPresence('duel');
  show('world');
  const st = STATIONS[info.station] || STATIONS.markt;
  $('#w-place').textContent = unitLong(info.seq);
  $('#w-station').textContent = `${st.icon} ${st.name}`;
  $('#w-right').textContent = '0';
  setWorldCombo(0);
  $('#w-bar').style.transform = 'scaleX(0)';
  $('#w-count').textContent = '';
  $('#w-prompt').textContent = '…';
  $('#w-feedback').hidden = true;
  applyLook();
  $('#w-accents').innerHTML = ACCENTS.map((c) => `<button type="button" class="w-acc" data-c="${c}" tabindex="-1" lang="fr">${c}</button>`).join('');
  worldNext();
}

async function worldNext() {
  const W = S.world;
  if (!W) return;
  W.locked = true;
  let q;
  try { q = await rpc('world_next', { p_run: W.id }); } catch (e) {
    if (S.world !== W) return;
    showWorldProblem(isNetErr(e) ? 'Pas de connexion au serveur.' : worldErr(e), worldNext);
    return;
  }
  if (S.world !== W) return;
  if (q.done) { endWorld(); return; }
  W.q = q; W.answered = false; W.locked = false; W.last = null;
  W.seq = q.seq; W.station = q.station;
  $('#w-right').textContent = q.correct;
  setWorldCombo(q.combo);
  $('#w-bar').style.transform = `scaleX(${q.idx / q.n})`;
  $('#w-count').innerHTML = `Question ${q.idx + 1} sur ${q.n}${bonusTag(q)}`;
  $('#w-dir').textContent = q.audio ? (q.kind === 'type' ? '🔊 → ✍️ Écris ce que tu entends' : '🔊 → 🇩🇪 Ça veut dire quoi ?')
    : q.direction === 'de_fr' ? '🇩🇪 → 🇫🇷 En français ?' : '🇫🇷 → 🇩🇪 En allemand ?';
  $('#w-stage').textContent = STAGE[q.stage] || '';
  $('#w-stage').className = `w-stage s-${q.stage}`;
  const pr = $('#w-prompt');
  pr.lang = q.direction === 'de_fr' ? 'de' : 'fr';
  pr.classList.toggle('listen', !!q.audio);
  if (q.audio) {
    // Das Wort wird nur vorgelesen, nicht gezeigt
    pr.innerHTML = `<span class="w-ear">
      <button type="button" class="w-listen" data-say="${esc(q.prompt)}" aria-label="Réécouter">🔊</button>
      <button type="button" class="w-listen slow" data-say="${esc(q.prompt)}" data-slow="1" aria-label="Écouter lentement">🐢</button></span>`;
    setTimeout(() => { if (S.world === W && W.q === q && !W.answered) Speech.say(q.prompt); }, reduceMotion ? 0 : 250);
  } else {
    pr.textContent = q.prompt;
  }
  $('#w-hints').innerHTML = (q.hints || []).map((h) => `<span class="pill soft">💡 ${esc(h)}</span>`).join('');
  const card = $('#w-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#w-feedback').hidden = true;
  const typing = q.kind === 'type';
  $('#w-type').hidden = !typing;
  $('#w-options').hidden = typing;
  if (typing) {
    const inp = $('#w-input');
    inp.value = ''; inp.disabled = false; inp.className = 'w-input';
    $('#w-submit').disabled = false;
    $('#w-submit').hidden = false;
    inp.focus({ preventScroll: true });
  } else {
    $('#w-options').innerHTML = q.options.map((o, i) => `<button class="opt" data-i="${i}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('');
  }
  startWorldTimer(q);
}
// Prüfung: Zeit pro Aufgabe (der Server zählt mit; nach Neuladen läuft die Uhr dort weiter, wo sie war)
function startWorldTimer(q) {
  stopWorldTimer();
  const box = $('#w-time-box');
  box.hidden = q.limit == null;
  if (q.limit == null) return;
  const W = S.world;
  const end = performance.now() + Math.max(0, q.left ?? q.limit) * 1000;
  const tick = () => {
    if (S.world !== W || W.q !== q || W.answered) { stopWorldTimer(); return; }
    const left = Math.max(0, Math.ceil((end - performance.now()) / 1000));
    $('#w-time').textContent = left;
    box.classList.toggle('low', left <= 5);
    if (left <= 0) { stopWorldTimer(); worldAnswer({ timeout: true }); }
  };
  tick();
  if (!box.hidden) WORLD.timer = setInterval(tick, 250);
}
function stopWorldTimer() { clearInterval(WORLD.timer); WORLD.timer = null; }
function setWorldCombo(n) {
  $('#w-combo').textContent = n;
  $('#w-combo-box').classList.toggle('hot', n >= 5);
}
function lockWorldInput(on) {
  $$('#w-options .opt').forEach((b) => { b.disabled = on; });
  $('#w-submit').disabled = on;
  $('#w-input').disabled = on;
}

// Antwort abschicken. Bei Funkloch bleibt die Eingabe stehen; nochmal senden ist ungefährlich (der Server wertet nur einmal).
async function worldAnswer(arg) {
  const W = S.world;
  if (!W || W.locked || W.answered || !W.q) return;
  if (arg.timeout) {
    // nichts abgeschickt: was schon dasteht, zählt trotzdem
    const typed = W.q.kind === 'type' ? $('#w-input').value.trim() : '';
    arg = typed ? { text: typed } : { text: null, choice: null };
  } else if (arg.text != null && !arg.text.trim()) { $('#w-input').focus(); return; }
  W.locked = true;
  stopWorldTimer();
  const q = W.q;
  lockWorldInput(true);
  $('#w-feedback').hidden = true;
  let r;
  try {
    r = await rpc('world_answer', { p_run: W.id, p_idx: q.idx, p_text: arg.text ?? null, p_choice: arg.choice ?? null });
  } catch (e) {
    if (S.world !== W) return;
    W.locked = false;
    lockWorldInput(false);
    $('#w-time-box').hidden = true;   // bei Funkloch keine Uhr mehr: der Server wertet die Zeit
    showWorldProblem(isNetErr(e) ? 'Pas de connexion – ta réponse n’est pas encore arrivée.' : worldErr(e), () => worldAnswer(arg));
    return;
  }
  if (S.world !== W) return;
  W.answered = true; W.last = r;
  if (!r.repeat) tally({ correct: r.grade === 'ok', paid: r.points > 0 });
  showWorldFeedback(q, r);
}

function showWorldFeedback(q, r) {
  const ok = r.grade === 'ok', almost = r.grade === 'almost';
  if (q.kind === 'mc') {
    const mine = q.options.indexOf(r.answer);
    $$('#w-options .opt').forEach((b, i) => b.classList.add(i === r.correct_index ? 'right' : i === mine ? 'wrong' : 'dim'));
  } else {
    $('#w-input').classList.add(ok ? 'ok' : almost ? 'almost' : 'ko');
    $('#w-submit').hidden = true;
  }
  $('#w-right').textContent = r.correct;
  setWorldCombo(r.combo);
  $('#w-bar').style.transform = `scaleX(${r.answered / r.n})`;
  const [ic, head, cls] = ok ? ['✓', 'Juste !', 'good'] : almost ? ['≈', 'Presque !', 'almost'] : ['→', 'La réponse :', 'soft'];
  const move = r.stage && q.stage !== r.stage ? `<span class="w-move">${STAGE[q.stage] || 'nouveau'} → <b>${STAGE[r.stage]}</b></span>` : '';
  const pts = ok ? (r.points > 0 ? `${r.speed ? '<span class="pill soft" title="rapide et juste">⚡ rapide +1</span>' : ''}<span class="pill gold">+${r.points} pts</span>` : `<span class="pill soft">0 pt · déjà ${WORD_DAY_MAX}× aujourd’hui</span>`) : '';
  const solLang = q.direction === 'de_fr' ? 'fr' : 'de';
  const fb = $('#w-feedback');
  fb.className = `w-feedback ${cls}`;
  fb.innerHTML = `
    <div class="wf-top"><span class="wf-ic" aria-hidden="true">${ic}</span><b>${head}</b>${pts}</div>
    ${!ok || q.kind === 'type' ? `<p class="wf-sol" lang="${solLang}">${esc(r.solution)}${solLang === 'fr' ? speakBtn(r.say) : ''}</p>` : ''}
    ${!ok && r.answer ? `<p class="wf-mine">Ta réponse : <span>${esc(r.answer)}</span></p>` : ''}
    ${r.reason && REASON[r.reason] ? `<p class="wf-why">💡 ${REASON[r.reason]}</p>` : ''}
    ${almost ? '<p class="wf-why">Pas encore compté comme juste – le mot revient tout de suite.</p>' : ''}
    ${q.kind === 'mc' || q.audio ? `<p class="wf-pair">${q.audio && q.kind === 'mc' ? 'Tu as entendu : ' : ''}<span lang="fr">${esc(r.fr)}</span>${speakBtn(r.say)} = ${esc(r.de)}</p>` : ''}
    <div class="wf-foot">${move}<button type="button" class="btn btn-primary" id="w-next">${r.done ? 'Résultat' : 'Continuer'} →</button></div>`;
  fb.hidden = false;
  if (ok) Sound.play(r.combo > 0 && r.combo % 5 === 0 ? 'combo' : 'right', r.combo);
  if (ok && r.combo > 0 && r.combo % 5 === 0 && !r.repeat) lookBurst();
  else Sound.play(almost ? 'tap' : 'wrong');
  $('#w-next').focus({ preventScroll: true });
  fb.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}
function worldContinue() {
  const W = S.world;
  if (!W || !W.answered) return;
  W.answered = false;   // doppeltes Tippen auf „Weiter“ zählt nur einmal
  if (W.last?.done) endWorld(); else worldNext();
}

// Verbindungsproblem: freundlich melden und nochmal versuchen lassen
function showWorldProblem(msg, retry) {
  const fb = $('#w-feedback');
  fb.className = 'w-feedback problem';
  fb.innerHTML = `<div class="wf-top"><span class="wf-ic" aria-hidden="true">📡</span><b>${esc(msg)}</b></div>
    <p class="wf-why">Rien n’est perdu : la partie est enregistrée et reprend ici.</p>
    <div class="wf-foot"><button type="button" class="btn btn-primary" id="w-retry">Réessayer</button></div>`;
  fb.hidden = false;
  $('#w-retry').onclick = () => { fb.hidden = true; retry(); };
}

function pauseWorld() {
  if (!S.world) return;
  S.world = null;
  stopWorldTimer(); Speech.stop();
  setPresence('idle');
  show('lobby');
  switchTab('welten');
  toast('⏸ Pause – dans 🌍 Mondes, tu reprends au même endroit.', 3500);
}

async function endWorld() {
  const W = S.world;
  if (!W || W.ending) return;
  W.ending = true;
  stopWorldTimer(); Speech.stop();
  let res = null;
  for (let i = 0; i < 3 && !res; i++) {
    try { res = await rpc('world_result', { p_run: W.id }); } catch (e) {
      if (i === 2) { W.ending = false; showWorldProblem(isNetErr(e) ? 'Pas de connexion au serveur.' : worldErr(e), endWorld); return; }
      await sleep(800);
    }
  }
  if (S.world !== W) return;
  const before = { ...S.me };
  try { S.me = await rpc('get_me'); } catch { /* alter Stand bleibt */ }
  S.world = null;
  setPresence('idle');
  renderMe();
  const had = unlockedIds();
  showWorldResult(res, before);
  // neu im Rucksack? (Karte neu laden, dann vergleichen)
  await loadWorldMap();
  const fresh = look().catalog.filter((x) => isUnlocked(x) && !had.has(`${x.kind}/${x.id}`));
  if (fresh.length && document.body.dataset.view === 'result') {
    $('#result-hero').insertAdjacentHTML('beforeend', `<p class="w-unlock">🎒 Nouveau dans le sac à dos : ${fresh.map((x) => `<b>${x.icon} ${esc(lookName(x))}</b>`).join(', ')}
      <button class="link-btn" data-bp="${fresh[0].kind}">Voir</button></p>`);
    $('#result-hero [data-bp]').onclick = (e) => openBackpack(e.target.dataset.bp);
  }
}

/* =====================================================================
   Ton aventure: eine kleine Geschichte an einem Ort der Weltkarte.
   Die Seite bekommt vom Server immer nur die Geschichte bis zur nächsten Aufgabe (adventure_view),
   ohne Lösungen. Fehler beantwortet eine Figur im Gespräch (adventure_answer → reply).
   ===================================================================== */
const ADV = { list: [], voice: localStorage.getItem('vd-adv-voice') === '1' };
const advAt = (seq) => ADV.list.filter((a) => a.seq === seq);
const advPlain = (t) => String(t || '').replace(/\{\{[^{}]*\}\}/g, '').replace(/\s+([,.!?…])/g, '$1').trim();
async function loadAdventures() {
  try { ADV.list = (await rpc('adventure_list')) || []; } catch { ADV.list = []; }   // ältere Datenbank: einfach keine Abenteuer
}
const advState = (a) => (!a.open ? '🔒 pas encore en classe'
  : a.active ? `▶ Continuer · ${a.active.done} sur ${a.active.tasks} missions`
    : a.plays ? `Rejouer · ${a.plays}× réussi` : `Nouveau ! · ${a.tasks} missions · env. ${Math.max(10, Math.round(a.tasks / 5) * 5)} min`);
// eigener Halt auf der Weltkarte, direkt nach der Unité des Abenteuers
function advStop(a, i) {
  return `<li class="wstop ${i % 2 ? 'r' : 'l'}">
    <button class="wnode wnode-adv ${a.open ? '' : 'locked'}" data-adv="${esc(a.id)}"
            aria-label="Ton aventure : ${esc(a.title)}${a.open ? '' : ' – pas encore en classe'}">
      <span class="wn-ring"><span class="wn-ic" aria-hidden="true">${a.open ? esc(a.icon) : '🔒'}</span></span>
      <span class="wn-txt"><small class="wn-adv">📜 Ton aventure</small><b>${esc(a.title)}</b>
        <small>${a.plays && !a.active ? `<span class="wn-stars">${starStr(a.stars)}</span> · ` : ''}${esc(advState(a))}</small></span>
    </button></li>`;
}
// Karte auf der Ortsseite (openWorldPlace)
function advCards(seq) {
  return advAt(seq).map((a) => {
    const state = advState(a);
    return `<button class="wadv" data-adv="${esc(a.id)}" ${a.open ? '' : 'disabled'}>
      <span class="wadv-ic" aria-hidden="true">${esc(a.icon)}</span>
      <span class="wadv-txt"><small>📜 Ton aventure</small><b>${esc(a.title)}</b><small>${state}</small></span>
      ${a.plays ? `<span class="wst-stars" aria-label="${a.stars} étoiles sur 3">${starStr(a.stars)}</span>` : ''}
    </button>`;
  }).join('');
}

// Vor dem Start: die Mission
function openAdvIntro(id) {
  const a = ADV.list.find((x) => x.id === id);
  if (!a) return;
  if (a.active) { Speech.unlock(); closeModal(); startAdv(id); return; }
  const m = openModal(`
    <div class="adv-intro">
      <span class="adv-intro-ic" aria-hidden="true">${esc(a.icon)}</span>
      <small class="muted">📜 Ton aventure · ${esc(unitLong(a.seq))}</small>
      <h2>${esc(a.title)}</h2>
      <p class="adv-goal">🎯 ${esc(a.goal)}</p>
      <ul class="adv-how">
        <li>💬 Tu parles avec les personnages {{Figuren}}. Si tu te trompes, ils te posent une question – comme dans la vraie vie.</li>
        <li>👆 Touche les choses dans l’image pour apprendre les mots.</li>
        <li>🇩🇪 Besoin d’aide ? Touche le drapeau à côté d’une phrase.</li>
        <li>⭐ Ce qui compte : ta première réponse. Tu peux faire une pause à tout moment.</li>
      </ul>
      <div class="actions"><button class="btn btn-duel" data-go>C’est parti !</button><button class="link-btn" data-x>Plus tard</button></div>
    </div>`);
  m.onclick = (e) => {
    if (e.target.closest('[data-x]')) closeModal();
    if (e.target.closest('[data-go]')) { Speech.unlock(); closeModal(); startAdv(id); }
  };
}

async function startAdv(id) {
  if (busy()) return;
  let rid;
  try { rid = await rpc('adventure_start', { p_id: id }); } catch (e) { toast(worldErr(e), 4500); return; }
  playAdv(Number(rid), id);
}
async function playAdv(rid, advId) {
  if (busy()) return;
  const A = { id: rid, advId, view: null, queue: [], scene: null, task: null, waiting: false, sending: false, finished: false, tried: new Set() };
  S.adv = A;
  resetTally();
  setPresence('duel');
  show('adv');
  $('#adv-log').innerHTML = '';
  $('#adv-ctrl').innerHTML = '<p class="muted">…</p>';
  $('#adv-voice').setAttribute('aria-pressed', ADV.voice);
  $('#adv-voice').textContent = ADV.voice ? '🔊' : '🔈';
  let v;
  try { v = await rpc('adventure_view', { p_run: rid }); } catch (e) {
    if (S.adv !== A) return;
    advProblem(isNetErr(e) ? 'Pas de connexion au serveur.' : worldErr(e), () => { S.adv = null; playAdv(rid, advId); });
    return;
  }
  if (S.adv !== A) return;
  A.view = v;
  $('#adv-place').textContent = unitLong(v.adv.seq);
  $('#adv-title').textContent = `${v.adv.icon} ${v.adv.title}`;
  advProgress(v.done, v.tasks);
  if (v.scene) advScene(v.scene, true);
  if (v.from > 0) advSys('↻ Tu reprends ton aventure.');
  A.queue = [...v.steps];
  A.finished = v.finished;
  advPlay();
}
function advProgress(done, tasks) {
  $('#adv-done').textContent = `${done}/${tasks}`;
  $('#adv-bar').style.transform = `scaleX(${tasks ? done / tasks : 0})`;
}
const advWho = (who) => {
  const v = S.adv?.view?.adv;
  if (who === 'moi') return { name: 'Toi', icon: v?.hero?.icon || '🧑', me: true };
  return { name: v?.cast?.[who]?.name || '', icon: v?.cast?.[who]?.icon || '💬', me: false };
};

/* ---------- Bühne: Ort, Figuren, Gegenstände ---------- */
function advScene(id, instant = false) {
  const A = S.adv;
  const sc = A.view.adv.scenes[id];
  if (!sc) return;
  A.scene = id;
  const stage = $('#adv-stage');
  stage.dataset.bg = sc.bg || '';
  stage.classList.remove('finding');
  $('#adv-scene-title').textContent = sc.title;
  const pos = (x, y) => `left:${x}%;top:${y}%`;
  const [hx, hy] = sc.hero || [40, 78];
  $('#adv-layer').innerHTML =
    (sc.props || []).map((p) => `<button type="button" class="adv-prop" data-prop="${esc(p.id)}" style="${pos(p.x, p.y)};--s:${p.s || 1}"
        aria-label="${esc(p.fr)}"><span aria-hidden="true">${esc(p.icon)}</span></button>`).join('') +
    Object.entries(sc.cast || {}).map(([who, [x, y]]) => {
      const c = advWho(who);
      return `<span class="adv-person" data-who="${esc(who)}" style="${pos(x, y)}"><span class="ap-ic" aria-hidden="true">${esc(c.icon)}</span><small>${esc(c.name)}</small></span>`;
    }).join('') +
    `<span class="adv-person adv-hero" id="adv-hero" style="${pos(hx, hy)}"><span class="ap-ic" aria-hidden="true">${esc(advWho('moi').icon)}</span>${buddy() ? `<span class="ap-buddy" aria-hidden="true">${buddy()}</span>` : ''}<small>Toi</small></span>`;
  $('#adv-pop').hidden = true;
  if (!instant) {
    stage.classList.remove('enter'); void stage.offsetWidth; stage.classList.add('enter');
    advSys(`📍 ${sc.title}`);
  }
}
// eigene Figur läuft zu einer Stelle (Prozent), etwas daneben
function advWalk(x, y) {
  const h = $('#adv-hero');
  if (!h) return;
  const nx = Math.max(6, Math.min(94, x + (x > 50 ? -9 : 9))), ny = Math.max(12, Math.min(90, y + 4));
  h.style.left = `${nx}%`;
  h.style.top = `${ny}%`;
}
function advTalk(who) {
  $$('#adv-layer .adv-person').forEach((p) => p.classList.toggle('talk', p.dataset.who === who));
  const p = $(`#adv-layer .adv-person[data-who="${CSS.escape(who)}"]`);
  if (p) advWalk(parseFloat(p.style.left), parseFloat(p.style.top));
}

/* ---------- Gespräch ---------- */
function advSys(text) {
  $('#adv-log').insertAdjacentHTML('beforeend', `<li class="adv-sys">${esc(text)}</li>`);
  advScroll();
}
function advLine(who, fr, de, extra = '') {
  const c = advWho(who);
  const li = document.createElement('li');
  li.className = `adv-line ${c.me ? 'me' : ''}`;
  li.innerHTML = `<span class="al-ic" aria-hidden="true">${esc(c.icon)}</span>
    <div class="al-bubble"><small>${esc(c.name)}</small><p lang="fr">${esc(fr)}</p>${de ? `<p class="al-de" lang="de" hidden>${esc(de)}</p>` : ''}${extra}</div>
    <span class="al-tools">${speakBtn(advPlain(fr))}${de ? '<button type="button" class="al-de-btn" aria-label="Deutsche Hilfe" title="Deutsche Hilfe">🇩🇪</button>' : ''}</span>`;
  $('#adv-log').append(li);
  if (!c.me) advTalk(who);
  if (ADV.voice && !c.me) Speech.say(advPlain(fr));
  advScroll();
  return li;
}
function advScroll() {
  const log = $('#adv-log');
  log.scrollTop = log.scrollHeight;
  const last = log.lastElementChild;
  if (last && document.body.dataset.view === 'adv') last.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}
// „Weiter“ zwischen zwei Sätzen
function advWait(next) {
  const A = S.adv;
  A.waiting = true;
  $('#adv-ctrl').innerHTML = '<button type="button" class="btn btn-primary adv-next" id="adv-next">Continuer ▸</button>';
  $('#adv-next').onclick = () => { if (S.adv !== A || !A.waiting) return; A.waiting = false; Sound.play('tap'); next(); };
  $('#adv-next').focus({ preventScroll: true });
}
// Geschichte abspielen, bis eine Aufgabe kommt
function advPlay() {
  const A = S.adv;
  if (!A) return;
  const s = A.queue.shift();
  if (!s) {
    if (A.finished) {
      $('#adv-ctrl').innerHTML = '<button type="button" class="btn btn-duel btn-xl" id="adv-end">🏁 Mission accomplie – voir le résultat</button>';
      $('#adv-end').onclick = advEnd;
      $('#adv-end').focus({ preventScroll: true });
    }
    return;
  }
  if (s.t === 'scene') { advScene(s.id); setTimeout(advPlay, reduceMotion ? 0 : 350); return; }
  if (s.t === 'say') { advLine(s.who, s.fr, s.de); advWait(advPlay); return; }
  A.task = s;
  A.tried = new Set();
  advLine(s.who, s.fr, s.de);
  advTask();
}
// mehrere Antwortzeilen nacheinander, jede mit „Weiter“ (außer der letzten, wenn danach die Aufgabe bleibt)
function advLines(lines, done, waitLast = true) {
  const A = S.adv;
  const step = (i) => {
    if (S.adv !== A) return;
    if (i >= lines.length) { done(); return; }
    const l = lines[i];
    advLine(l.who, l.fr, l.de);
    if (i === lines.length - 1 && !waitLast) { done(); return; }
    advWait(() => step(i + 1));
  };
  step(0);
}

/* ---------- Aufgaben ---------- */
function advTask(help = null) {
  const A = S.adv, s = A.task;
  const ctrl = $('#adv-ctrl');
  $('#adv-stage').classList.toggle('finding', s.t === 'find');
  if (s.t === 'choose') {
    ctrl.innerHTML = `<p class="adv-ask">💬 Tu réponds :</p><div class="adv-opts">${s.options.map((o, k) => `
      <button type="button" class="opt adv-opt" data-i="${o.i}" ${A.tried.has(o.i) ? 'disabled' : ''}><span class="k">${k + 1}</span>${esc(o.fr)}</button>`).join('')}</div>`;
  } else if (s.t === 'build') {
    A.tray = [];
    ctrl.innerHTML = `<p class="adv-ask">🧩 Construis ta réponse {{Bau deine Antwort}} :</p>
      <div class="adv-tray" id="adv-tray" aria-label="Ta phrase"><span class="muted small">Touche les mots dans le bon ordre.</span></div>
      <div class="adv-chips" id="adv-chips">${s.chips.map((c, k) => `<button type="button" class="adv-chip" data-k="${k}" lang="fr">${esc(c)}</button>`).join('')}</div>
      <div class="adv-row"><button type="button" class="link-btn" id="adv-clear">Effacer</button>
        <button type="button" class="btn btn-duel" id="adv-say" disabled>💬 Dire</button></div>`;
  } else if (s.t === 'type') {
    ctrl.innerHTML = `<form class="w-type adv-type" id="adv-type" autocomplete="off">
        ${s.hint ? `<p class="adv-ask">✍️ En français : <b lang="de">${esc(s.hint)}</b></p>` : ''}
        <input class="w-input" id="adv-input" type="text" lang="fr" autocomplete="off" autocapitalize="off" autocorrect="off"
               spellcheck="false" enterkeyhint="send" maxlength="80" placeholder="En français …" aria-label="Ta réponse en français">
        <div class="w-accents" id="adv-accents">${ACCENTS.map((c) => `<button type="button" class="w-acc" data-c="${c}" tabindex="-1" lang="fr">${c}</button>`).join('')}</div>
        ${help ? `<p class="adv-ask">Ou choisis :</p><div class="adv-help">${help.map((h) => `<button type="button" class="adv-chip" data-help="${esc(h)}" lang="fr">${esc(h)}</button>`).join('')}</div>` : ''}
        <button class="btn btn-duel btn-xl" id="adv-send">💬 Dire</button>
      </form>`;
    $('#adv-input').focus({ preventScroll: true });
  } else if (s.t === 'find') {
    ctrl.innerHTML = '<p class="adv-ask adv-find">👆 Touche le bon endroit dans l’image {{Tipp auf die richtige Stelle im Bild}}.</p>';
  }
}

async function advAnswer(arg, mine) {
  const A = S.adv, s = A?.task;
  if (!A || !s || A.sending || A.waiting) return;
  A.sending = true;
  if (mine) advLine('moi', mine);
  $$('#adv-ctrl button, #adv-ctrl input').forEach((b) => { b.disabled = true; });
  let r;
  try {
    r = await rpc('adventure_answer', { p_run: A.id, p_pos: s.pos, p_choice: arg.choice ?? null, p_text: arg.text ?? null,
      p_words: arg.words ?? null, p_target: arg.target ?? null });
  } catch (e) {
    if (S.adv !== A) return;
    A.sending = false;
    advProblem(isNetErr(e) ? 'Pas de connexion – ta réponse n’est pas encore arrivée.' : worldErr(e), () => advAnswer(arg, null));
    return;
  }
  if (S.adv !== A) return;
  A.sending = false;
  if (r.repeat) { advAfter(r); return; }
  if (r.attempt === 1) tally({ correct: r.grade === 'ok', paid: r.paid !== false });   // Aufgaben ohne Vokabel zählen nicht als „heute schon 3×“
  if (r.grade === 'ok') Sound.play('right'); else if (r.grade === 'almost') Sound.play('tap'); else Sound.play(r.solved ? 'tap' : 'wrong');
  if (s.t === 'choose' && !r.solved) A.tried.add(arg.choice);
  if (s.t === 'find') {
    const el = $(`#adv-layer [data-prop="${CSS.escape(arg.target)}"]`);
    if (!r.solved && el) { el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope'); }
    const t = $(`#adv-layer [data-prop="${CSS.escape(r.target || '')}"]`);
    if (r.solved && t) { t.classList.add('found'); advWalk(parseFloat(t.style.left), parseFloat(t.style.top)); }
  }
  // kleine Anzeige unter der eigenen Antwort: Punkte oder Hinweis
  const myLast = $$('#adv-log .adv-line.me').at(-1);
  const chip = r.attempt === 1 && r.grade === 'ok' && r.points > 0 ? `<span class="pill gold">+${r.points}</span>`
    : r.attempt === 1 && r.grade === 'ok' ? '<span class="pill good">✓</span>'
      : r.grade === 'almost' && REASON[r.reason] ? `<span class="pill soft">💡 ${REASON[r.reason]}</span>` : '';
  if (chip && myLast && mine) myLast.querySelector('.al-bubble').insertAdjacentHTML('beforeend', `<div class="al-chip">${chip}</div>`);
  if (!r.solved) {
    advLines(r.reply || [], () => advTask(r.help), false);
    return;
  }
  advLines(r.reply || [], () => advAfter(r));
}
function advAfter(r) {
  const A = S.adv;
  if (!A) return;
  const v = r.view;
  if (!v) { advPlay(); return; }
  A.view = { ...A.view, ...v, adv: A.view.adv };
  A.task = null;
  $('#adv-stage').classList.remove('finding');
  advProgress(v.done, v.tasks);
  A.queue = [...v.steps];
  A.finished = v.finished;
  advPlay();
}

function advProblem(msg, retry) {
  const ctrl = $('#adv-ctrl');
  ctrl.innerHTML = `<div class="w-feedback problem"><div class="wf-top"><span class="wf-ic" aria-hidden="true">📡</span><b>${esc(msg)}</b></div>
    <p class="wf-why">Rien n’est perdu : ton aventure est enregistrée et continue exactement ici.</p>
    <div class="wf-foot"><button type="button" class="btn btn-primary" id="adv-retry">Réessayer</button></div></div>`;
  $('#adv-retry').onclick = () => { ctrl.innerHTML = ''; retry(); };
}

function pauseAdv() {
  if (!S.adv) return;
  S.adv = null;
  Speech.stop();
  setPresence('idle');
  show('lobby');
  switchTab('welten');
  toast('⏸ En pause – ton aventure continue ici, sur la carte des mondes.', 3500);
}

async function advEnd() {
  const A = S.adv;
  if (!A || A.ending) return;
  A.ending = true;
  let res = null;
  for (let i = 0; i < 3 && !res; i++) {
    try { res = await rpc('adventure_result', { p_run: A.id }); } catch (e) {
      if (i === 2) { A.ending = false; advProblem(isNetErr(e) ? 'Pas de connexion au serveur.' : worldErr(e), advEnd); return; }
      await sleep(800);
    }
  }
  if (S.adv !== A) return;
  const before = { ...S.me };
  try { S.me = await rpc('get_me'); } catch { /* alter Stand bleibt */ }
  S.adv = null;
  Speech.stop();
  setPresence('idle');
  renderMe();
  loadAdventures();
  showAdvResult(res, before, A.advId);
}

function showAdvResult(r, before, advId) {
  const pct = r.tasks ? Math.round((100 * (2 * r.correct + r.almost)) / (2 * r.tasks)) : 0;
  const hero = r.stars === 3 ? 'Parfait !' : r.stars === 2 ? 'Très bien !' : r.stars === 1 ? 'Bien joué !' : 'Mission accomplie !';
  $('#result-hero').className = `result-hero ${r.stars >= 2 ? 'win' : 'draw'}`;
  $('#result-hero').innerHTML = `<div class="emblem w-stars" role="img" aria-label="${r.stars} étoiles sur 3">${starStr(r.stars)}</div>
    <h1>${hero}</h1><p>${esc(r.icon)} ${esc(r.title)} · ${esc(unitLong(r.seq))}</p>
    ${r.new_stars && r.stars ? '<p><span class="pill gold">Nouveau record pour cette aventure !</span></p>' : ''}
    <p>${r.stars === 3 ? 'Tu as tout compris du premier coup.' : 'Les mots en bas reviendront dans les mondes.'}</p>`;
  const words = r.words || [];
  $('#result-score').className = 'card result-score w-sum';
  $('#result-score').innerHTML = `
    <div class="w-grid">
      <div><b>${pct} %</b><small>réussite</small></div>
      <div><b>${r.correct}${r.almost ? `<small> +${r.almost} presque</small>` : ''}</b><small>du premier coup sur ${r.tasks}</small></div>
      <div><b>${words.length}</b><small>mots de l’unité</small></div>
      <div><b>${mmss(r.secs || 0)}</b><small>temps</small></div>
    </div>
    ${words.length ? `<p class="w-strong-h">📖 Les mots de l’aventure :</p><p class="w-strong">${words.map((w) => `<span class="pill ${w.grade === 'ok' ? 'good' : 'soft'}" lang="fr" title="${esc(w.de)}">${esc(w.fr)}</span>`).join(' ')}</p>` : ''}`;
  const notes = [];
  if (r.bonus) notes.push(`+${r.bonus} bonus mots`);
  if (r.first_done) notes.push('+15 première aventure réussie');
  const queue = pointsCard(before, r.gained ?? 0, notes);
  renderReview(words.map((w) => ({ prompt: w.de, answer: w.fr, ok: w.grade === 'ok' })));
  if (words.some((w) => w.grade !== 'ok')) $('.review h3').textContent = '🔁 À revoir :';
  $('#btn-rematch').textContent = '📜 Rejouer';
  $('#btn-rematch').onclick = () => { show('lobby'); switchTab('welten'); startAdv(advId); };
  $('#btn-back').textContent = 'Retour à la carte';
  $('#btn-back').onclick = () => { show('lobby'); switchTab('welten'); };
  show('result');
  Sound.play(r.stars >= 2 ? 'win' : 'right');
  if (r.stars === 3 && r.first_done) confetti();
  afterResult(queue);
}

/* ---------- Bedienung ---------- */
$('#adv-ctrl').addEventListener('click', (e) => {
  const A = S.adv;
  if (!A?.task || A.sending || A.waiting) return;
  const s = A.task;
  const o = e.target.closest('.adv-opt');
  if (o && !o.disabled) { const i = +o.dataset.i; advAnswer({ choice: i }, s.options.find((x) => x.i === i).fr); return; }
  const c = e.target.closest('#adv-chips .adv-chip');
  if (c && !c.disabled) {
    A.tray.push(+c.dataset.k);
    c.disabled = true;
    renderTray();
    Sound.play('tap');
    return;
  }
  const t = e.target.closest('#adv-tray .adv-chip');
  if (t) {
    const k = +t.dataset.k;
    A.tray = A.tray.filter((x) => x !== k);
    $(`#adv-chips .adv-chip[data-k="${k}"]`).disabled = false;
    renderTray();
    return;
  }
  if (e.target.closest('#adv-clear')) { A.tray = []; $$('#adv-chips .adv-chip').forEach((b) => { b.disabled = false; }); renderTray(); return; }
  if (e.target.closest('#adv-say') && A.tray.length) {
    const words = A.tray.map((k) => s.chips[k]);
    advAnswer({ words }, words.join(' '));
    return;
  }
  const h = e.target.closest('[data-help]');
  if (h) { advAnswer({ text: h.dataset.help }, h.dataset.help); }
});
function renderTray() {
  const A = S.adv, s = A.task;
  $('#adv-tray').innerHTML = A.tray.length ? A.tray.map((k) => `<button type="button" class="adv-chip on" data-k="${k}" lang="fr">${esc(s.chips[k])}</button>`).join('')
    : '<span class="muted small">Touche les mots dans le bon ordre.</span>';
  $('#adv-say').disabled = !A.tray.length;
}
$('#adv-ctrl').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#adv-input')?.value.trim();
  if (!v) { $('#adv-input')?.focus(); return; }
  advAnswer({ text: v }, v);
});
$('#adv-ctrl').addEventListener('pointerdown', (e) => { if (e.target.closest('.w-acc')) e.preventDefault(); });
$('#adv-ctrl').addEventListener('click', (e) => {
  const b = e.target.closest('.w-acc');
  const inp = $('#adv-input');
  if (!b || !inp || inp.disabled) return;
  const s = inp.selectionStart ?? inp.value.length, t = inp.selectionEnd ?? s;
  inp.value = inp.value.slice(0, s) + b.dataset.c + inp.value.slice(t);
  inp.setSelectionRange(s + 1, s + 1);
  inp.focus();
});
// Gegenstände: bei „find“ ist Antippen die Antwort, sonst zeigt es das Wort
$('#adv-layer').addEventListener('click', (e) => {
  const b = e.target.closest('.adv-prop');
  const A = S.adv;
  if (!b || !A) return;
  const sc = A.view.adv.scenes[A.scene];
  const p = sc?.props?.find((x) => x.id === b.dataset.prop);
  if (!p) return;
  advWalk(p.x, p.y);
  if (A.task?.t === 'find' && !A.sending && !A.waiting) { advAnswer({ target: p.id }, null); return; }
  const pop = $('#adv-pop');
  pop.innerHTML = `<span aria-hidden="true">${esc(p.icon)}</span><b lang="fr">${esc(p.fr)}</b><small lang="de">${esc(p.de || '')}</small>${speakBtn(advPlain(p.fr))}`;
  pop.classList.toggle('note', !!p.note);
  if (p.note) {   // Merkzettel: bleibt offen, bis man ihn antippt
    clearTimeout(ADV.popT);
    pop.style.left = pop.style.top = '50%';
    pop.innerHTML = `<b lang="fr">${esc(p.icon)} ${esc(p.fr)}</b><p lang="de">${p.note.map(esc).join('<br>')}</p><button type="button" class="link-btn">Fermer</button>`;
    pop.hidden = false;
    return;
  }
  pop.style.left = `${Math.max(18, Math.min(82, p.x))}%`;
  pop.style.top = `${p.y > 55 ? p.y - 22 : p.y + 14}%`;
  pop.hidden = false;
  if (ADV.voice) Speech.say(advPlain(p.fr));
  clearTimeout(ADV.popT);
  ADV.popT = setTimeout(() => { pop.hidden = true; }, 3500);
});
$('#adv-pop').addEventListener('click', (e) => { if (e.currentTarget.classList.contains('note')) e.currentTarget.hidden = true; });
$('#adv-log').addEventListener('click', (e) => {
  const d = e.target.closest('.al-de-btn');
  if (d) { const p = d.closest('.adv-line').querySelector('.al-de'); p.hidden = !p.hidden; d.classList.toggle('on', !p.hidden); }
});
$('#adv-voice').addEventListener('click', () => {
  if (!Speech.ok) { toast('Ton appareil ne peut pas lire le français à voix haute.', 3000); return; }
  Speech.unlock();
  ADV.voice = !ADV.voice;
  localStorage.setItem('vd-adv-voice', ADV.voice ? '1' : '0');
  $('#adv-voice').setAttribute('aria-pressed', ADV.voice);
  $('#adv-voice').textContent = ADV.voice ? '🔊' : '🔈';
  if (!ADV.voice) Speech.stop();
});
$('#btn-adv-pause').addEventListener('click', pauseAdv);

function showWorldResult(r, before) {
  const st = STATIONS[r.station] || STATIONS.markt;
  const pct = r.n ? Math.round((100 * (2 * r.correct + r.almost)) / (2 * r.n)) : 0;
  const hero = r.stars === 3 ? ['Parfait !', 'Trois étoiles – c’est acquis !']
    : r.stars === 2 ? ['Très bien !', 'Encore un petit effort pour trois étoiles.']
      : r.stars === 1 ? ['Bien !', 'La première étoile est là. Les mots en bas reviendront bientôt.']
        : ['Courage !', 'Chaque partie te fait progresser – les mots difficiles reviennent bientôt.'];
  $('#result-hero').className = `result-hero ${r.stars >= 2 ? 'win' : 'draw'}`;
  $('#result-hero').innerHTML = `<div class="emblem w-stars" role="img" aria-label="${r.stars} étoiles sur 3">${starStr(r.stars)}</div>
    <h1>${hero[0]}</h1><p>${st.icon} ${st.name} · ${esc(unitLong(r.seq))}</p>
    ${r.new_stars ? '<p><span class="pill gold">Nouveau record dans cette station !</span></p>' : ''}<p>${hero[1]}</p>`;
  const review = r.review || [];
  const strong = review.filter((x) => x.grade === 'ok');
  const uniq = [...new Map(strong.map((x) => [x.fr, x])).values()];
  $('#result-score').className = 'card result-score w-sum';
  $('#result-score').innerHTML = `
    <div class="w-grid">
      <div><b>${pct} %</b><small>réussite</small></div>
      <div><b>${r.correct}${r.almost ? `<small> +${r.almost} presque</small>` : ''}</b><small>justes sur ${r.n}</small></div>
      <div><b>${r.best_combo}</b><small>meilleure série</small></div>
      <div><b>${mmss(r.secs || 0)}</b><small>temps</small></div>
    </div>
    ${uniq.length ? `<p class="w-strong-h">💪 Déjà acquis :</p><p class="w-strong">${uniq.map((x) => `<span class="pill good" lang="fr">${esc(x.fr)}</span>`).join(' ')}</p>` : ''}`;
  const notes = [];
  if (r.counted === false) notes.push('Déjà 30 parties dans les mondes aujourd’hui – les étoiles et les progrès comptent, les points seulement demain');
  else if (r.bonus) notes.push(`+${r.bonus} bonus mots`);
  const queue = pointsCard(before, r.gained ?? 0, notes);
  renderReview(review.map((x) => ({ ...x, ok: x.grade === 'ok', mine_text: x.grade === 'ok' ? null : x.mine_text })));
  if (review.some((x) => x.grade !== 'ok')) $('.review h3').textContent = '🔁 Ça revient bientôt :';
  $('#btn-rematch').textContent = `${st.icon} Encore`;
  $('#btn-rematch').onclick = () => { show('lobby'); switchTab('welten'); startWorld(r.seq, r.station); };
  $('#btn-back').textContent = 'Retour à la carte';
  $('#btn-back').onclick = () => { show('lobby'); switchTab('welten'); };
  show('result');
  Sound.play(r.stars >= 2 ? 'win' : 'right');
  if (r.stars === 3 && r.new_stars) confetti();
  afterResult(queue);
}

/* ---------- Bedienung ---------- */
$('#world-n').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  WORLD.n = +b.dataset.n;
  localStorage.setItem('vd-world-n', WORLD.n);
  segOn('#world-n', b);
});
$('#world-map').addEventListener('click', (e) => {
  const b = e.target.closest('.wnode');
  if (!b) return;
  Sound.play('tap');
  if (!b.dataset.adv) { openWorldPlace(+b.dataset.seq); return; }
  const a = ADV.list.find((x) => x.id === b.dataset.adv);
  if (a && !a.open) { toast(`🔒 Cette aventure s’ouvre après « ${unitLong(a.seq)} ». Quand vous l’avez faite en classe : touche « changer » à côté de « Appris jusqu’à ».`, 4500); return; }
  openAdvIntro(b.dataset.adv);
});
$('#btn-backpack').addEventListener('click', () => { Sound.play('tap'); openBackpack(); });
$('#world-focus').addEventListener('click', (e) => {
  const b = e.target.closest('[data-focus]');
  if (b) { Sound.play('tap'); openWorldPlace(+b.dataset.focus); }
});
$('#world-resume').addEventListener('click', (e) => {
  const b = e.target.closest('[data-resume]');
  const a = WORLD.map?.active;
  if (b && a) { Speech.unlock(); playWorld(+b.dataset.resume, { seq: a.seq, station: a.station }); }
});
$('#w-type').addEventListener('submit', (e) => {
  e.preventDefault();
  if (S.world?.answered) { worldContinue(); return; }
  worldAnswer({ text: $('#w-input').value });
});
$('#w-options').addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (b && !b.disabled) worldAnswer({ choice: +b.dataset.i });
});
$('#w-feedback').addEventListener('click', (e) => { if (e.target.closest('#w-next')) worldContinue(); });
// 🔊 / 🐢 in der Aufgabe und im Feedback
document.addEventListener('click', (e) => {
  const b = e.target.closest('#v-world [data-say], #v-adv [data-say], .review [data-say], #v-mot [data-say]');
  if (b) Speech.say(b.dataset.say, !!b.dataset.slow);
});
// Akzent-Tasten: Zeichen an der Schreibmarke einfügen, die Handy-Tastatur bleibt offen
$('#w-accents').addEventListener('pointerdown', (e) => { if (e.target.closest('.w-acc')) e.preventDefault(); });
$('#w-accents').addEventListener('click', (e) => {
  const b = e.target.closest('.w-acc');
  const inp = $('#w-input');
  if (!b || inp.disabled) return;
  const s = inp.selectionStart ?? inp.value.length, t = inp.selectionEnd ?? s;
  inp.value = inp.value.slice(0, s) + b.dataset.c + inp.value.slice(t);
  inp.setSelectionRange(s + 1, s + 1);
  inp.focus();
});
$('#btn-world-pause').addEventListener('click', pauseWorld);

/* ---------- Tastatur & Klicks im Duell ---------- */
$('#options').addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (b && !b.disabled) answer(+b.dataset.i);
});
$('#jokers').addEventListener('click', (e) => {
  const b = e.target.closest('.joker');
  if (b && !b.disabled) useJoker(b.dataset.j);
});
document.addEventListener('keydown', (e) => {
  if (S.adv && $('#v-adv').classList.contains('is-active') && !$('#modal-root .modal')) {
    const nx = $('#adv-next');
    if ((e.key === 'Enter' || e.key === ' ') && nx && e.target !== nx && e.target.tagName !== 'INPUT') { e.preventDefault(); nx.click(); return; }
    const k = parseInt(e.key, 10);
    if (k >= 1 && k <= 4 && e.target.tagName !== 'INPUT') $$('#adv-ctrl .adv-opt')[k - 1]?.click();
    return;
  }
  if (S.world && $('#v-world').classList.contains('is-active') && !$('#modal-root .modal')) {
    const W = S.world;
    if (e.key === 'Enter' && W.answered && e.target.id !== 'w-next' && e.target.id !== 'w-input') { e.preventDefault(); worldContinue(); return; }
    const k = parseInt(e.key, 10);
    if (W.q?.kind === 'mc' && k >= 1 && k <= 4 && !W.answered) worldAnswer({ choice: k - 1 });
    return;
  }
  const n = parseInt(e.key, 10);
  if (!(n >= 1 && n <= 4)) return;
  if (S.quest && $('#v-quest').classList.contains('is-active')) {
    if (S.quest.stage === 'q') return questAnswer(n - 1);
    if (S.quest.stage === 'chest' && n <= 3) return pickChest(n - 1);
    return;
  }
  if (S.run && $('#v-blitz').classList.contains('is-active')) return S.run.stakeAsk ? (n <= 3 && pickStake(n)) : blitzAnswer(n - 1);
  if (S.defi && $('#v-duel').classList.contains('is-active') && !$('#modal-root .modal')) return defiAnswer(n - 1);
  if (!S.duel || S.duel.locked || !$('#v-duel').classList.contains('is-active')) return;
  answer(n - 1);
});

/* =====================================================================
   Zurück aus dem Hintergrund
   Handys (vor allem iPhones) kappen die Live-Verbindung, sobald man kurz
   in eine andere App wechselt. Beim Zurückkommen alles neu verbinden und
   den aktuellen Stand vom Server holen.
   ===================================================================== */
let resumeAt = 0;
async function onResume() {
  if (document.hidden || !sb || !S.me) return;
  if (Date.now() - resumeAt < 1500) return;   // visibilitychange/online/pageshow kommen oft gleichzeitig
  resumeAt = Date.now();
  if (!sb.realtime.isConnected()) sb.realtime.connect();
  setPresence(busy() ? 'duel' : 'idle');
  if (S.duel && !S.duel.ended) {
    const { data } = await sb.from('duels').select('*').eq('id', S.duel.id).maybeSingle();
    if (data) onDuelRow(data);
  }
  if (S.room) refreshRoom();
  if (S.run?.kind === 'battle' && !S.run.over) loadLive(S.run);
  if (S.quest && !S.quest.over) resumeQuest(S.quest);
  if (S.game === 'bingo') checkBingo();
  if (busy()) return;
  try { S.me = await rpc('get_me'); } catch { return; }
  if (!S.me) return location.reload();   // Sitzung abgelaufen → neu anmelden
  renderMe();
  if (S.me.active_duel) return startDuel(S.me.active_duel, { resume: true });
  await loadPlayers();
  renderLists();
  checkPendingIncoming().finally(() => { openDailyGift(); remindStreak(); });
  loadBattles();
  loadDefis();
  checkBingo(true);
}
document.addEventListener('visibilitychange', onResume);
window.addEventListener('pageshow', (e) => { if (e.persisted) onResume(); });
window.addEventListener('online', () => {
  // Start ist am fehlenden Internet gescheitert → jetzt neu laden
  if (!S.me && document.body.dataset.view === 'setup' && !S.classes.length) return location.reload();
  onResume();
});

/* =====================================================================
   Als App installieren (PWA)
   ===================================================================== */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  $('#btn-install').hidden = true;
  toast('📲 Installé ! Le Vokabelduell est maintenant sur ton écran d’accueil {{Startbildschirm}}.', 4500);
});

async function openInstall() {
  Sound.play('tap');
  if (installPrompt) {   // Android/Chrome/Edge: eigener Installieren-Dialog
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    return;
  }
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const steps = ios ? [
    'Ouvre cette page dans <b>Safari</b>.',
    'Touche l’<b>icône Partager</b> {{Teilen}} (carré avec une flèche vers le haut). Sur les iPhone récents, touche d’abord <b>•••</b>.',
    'Choisis <b>« Zum Home-Bildschirm »</b> et touche <b>« Hinzufügen »</b>.',
  ] : /Android/.test(ua) ? [
    'Ouvre cette page dans <b>Chrome</b>.',
    'Touche <b>⋮</b> en haut à droite.',
    'Choisis <b>« App installieren »</b> ou <b>« Zum Startbildschirm hinzufügen »</b>.',
  ] : [
    'Ouvre cette page dans <b>Chrome</b> ou <b>Edge</b>.',
    'Clique sur l’<b>icône Installer</b> à droite dans la barre d’adresse ou, dans le menu, sur <b>« App installieren »</b>.',
  ];
  const m = openModal(`
    <h2>📲 Installer l’appli</h2>
    <p class="muted">Ensuite, le Vokabelduell s’ouvre comme une appli : avec son icône et sans la barre du navigateur.</p>
    <ol class="install-steps">${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
    <p class="muted small">L’appli te demande ton prénom et ton code PIN au premier démarrage ? Connecte-toi comme d’habitude.</p>
    <div class="actions single"><button class="btn btn-primary" data-x>D’accord</button></div>`);
  $('[data-x]', m).onclick = closeModal;
}
$('#btn-install').hidden = isStandalone();
$('#btn-install').addEventListener('click', openInstall);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service Worker:', e)));
}
$('#btn-forfeit').addEventListener('click', () => {
  if (S.defi) {
    const F = S.defi;
    const m = openModal(`
      <h2>Abandonner le défi ?</h2>
      <p class="muted">Toutes les questions restantes comptent alors comme fausses.</p>
      <div class="actions"><button class="btn btn-ghost" data-x>Continuer</button><button class="btn btn-duel" data-ok>Abandonner</button></div>`);
    $('[data-x]', m).onclick = closeModal;
    $('[data-ok]', m).onclick = async () => {
      closeModal();
      F.stopTimer?.();
      F.locked = true;
      await rpc('defi_forfeit', { p_defi: F.id }).catch(() => {});
      defiEnd();
    };
    return;
  }
  const D = S.duel;
  if (!D) return;
  const m = openModal(`
    <h2>Abandonner vraiment ?</h2>
    <p class="muted">Toutes les questions restantes comptent alors comme fausses.</p>
    <div class="actions"><button class="btn btn-ghost" data-x>Continuer</button><button class="btn btn-duel" data-ok>Abandonner</button></div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-ok]', m).onclick = async () => {
    closeModal();
    D.stopTimer?.();
    D.locked = true;
    await rpc('forfeit_duel', { p_duel: D.id }).catch(() => {});
    showWaiting();
  };
});

/* =====================================================================
   Jeux: Défi (zu zweit, nacheinander), Mot mystère (Wort des Tages),
   Bingo (mit der Klasse, Lehrkraft am Beamer), Explique ! (an einem Handy)
   ===================================================================== */
const JEUX = { defis: null, mot: null, bingoRow: null };
const shuffle = (a) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const agoShort = (iso) => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 2) return 'à l’instant';
  if (m < 60) return `il y a ${m} min`;
  if (m < 1440) return `il y a ${Math.round(m / 60)} h`;
  const d = Math.round(m / 1440);
  return `il y a ${d} ${d === 1 ? 'jour' : 'jours'}`;
};

function renderJeuxDot() {
  const n = (JEUX.defis?.incoming || []).filter((d) => d.status === 'open').length + (JEUX.defis?.done || []).filter((d) => d.new).length;
  const dot = $('#jeux-dot');
  if (!dot) return;
  dot.hidden = !n && !JEUX.bingoRow;
  dot.textContent = n || '';
}
function renderJeux() { renderDefis(); renderMotBox(); renderBingoBox(); renderJeuxDot(); }

/* ---------- Défi ---------- */
async function loadDefis() {
  try { JEUX.defis = await rpc('defi_list'); } catch (e) { console.warn(e); return; }
  renderDefis();
  renderJeuxDot();
}

function renderDefis() {
  const box = $('#defi-box');
  if (!box) return;
  const L = JEUX.defis;
  if (!L) { box.innerHTML = '<p class="muted small">Chargement …</p>'; return; }
  const nm = (p) => esc(S.players.get(p.id)?.name || p.name);
  const inc = L.incoming.map((d) => `
    <div class="dl-row in">${avatar(d.from)}
      <div class="dl-txt"><b>${nm(d.from)}</b><small>${d.status === 'p2' ? 'commencé – continue' : `te défie · ${agoShort(d.sent_at)}`}</small></div>
      <button class="btn btn-duel btn-s" data-defi-play="${d.id}" data-opp="${d.from.id}" data-resume="${d.status === 'p2' ? 1 : ''}">${d.status === 'p2' ? 'Continuer' : 'Jouer'}</button>
      ${d.status === 'open' ? `<button class="link-btn dl-no" data-defi-no="${d.id}" title="Refuser" aria-label="Refuser">✕</button>` : ''}
    </div>`).join('');
  const out = L.outgoing.map((d) => `
    <div class="dl-row">${avatar(d.to)}
      <div class="dl-txt"><b>${nm(d.to)}</b><small>${d.status === 'p1' ? 'tu as commencé' : d.status === 'p2' ? 'joue en ce moment …' : `à son tour · tu as fait ${d.my_score} pts`}</small></div>
      ${d.status === 'p1' ? `<button class="btn btn-duel btn-s" data-defi-play="${d.id}" data-opp="${d.to.id}" data-first="1" data-resume="1">Continuer</button>` : '<span class="pill soft" title="en attente">⏳</span>'}
    </div>`).join('');
  const done = L.done.map((d) => `
    <div class="dl-row ${d.new ? 'new' : ''} ${d.status === 'finished' ? 'click' : ''}" ${d.status === 'finished' ? `data-defi-res="${d.id}" role="button" tabindex="0"` : ''}>${avatar(d.opp)}
      <div class="dl-txt"><b>${nm(d.opp)}</b><small>${d.status === 'finished' ? `${d.my_score} : ${d.opp_score} · ${agoShort(d.at)}${d.new ? ' · <b>nouveau !</b>' : ''}` : d.status === 'declined' ? 'refusé' : 'expiré {{abgelaufen}}'}</small></div>
      ${d.status === 'finished' ? `<span class="h-res ${d.result}">${d.result === 'win' ? 'V' : d.result === 'loss' ? 'D' : 'N'}</span>` : '<span class="pill soft">–</span>'}
    </div>`).join('');
  box.innerHTML = (inc ? `<h4>Pour toi</h4>${inc}` : '') + (out ? `<h4>De toi</h4>${out}` : '') + (done ? `<h4>Résultats</h4>${done}` : '')
    || '<p class="muted small">Pas encore de défis. Envoies-en un !</p>';
}

function openDefiPicker() {
  if (busy()) return;
  const mates = [...S.players.values()].filter((p) => p.class_id === S.me.class_id && p.id !== S.me.id)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const waiting = new Set((JEUX.defis?.outgoing || []).map((d) => d.to.id));
  const m = openModal(`
    <h2>📨 Qui veux-tu défier {{herausfordern}} ?</h2>
    <p class="muted small">Tu joues d’abord 10 questions (12 secondes chacune). Ensuite, l’autre personne reçoit le même défi et voit après chaque réponse ce que tu as fait. Victoire : +15 points. Perdre ne coûte rien.</p>
    <div class="defi-pick">${mates.map((p) => `<button class="dp" data-p="${p.id}" ${waiting.has(p.id) ? 'disabled' : ''}>${avatar(p)}<span>${esc(p.name)}</span>${waiting.has(p.id) ? '<small>déjà envoyé</small>' : ''}</button>`).join('')
      || '<p class="muted">Personne d’autre n’est encore inscrit dans ta classe.</p>'}</div>
    <div class="actions single"><button class="btn btn-ghost" data-x>Annuler</button></div>`);
  $('[data-x]', m).onclick = closeModal;
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b && !b.disabled) createDefi(b.dataset.p); });
}
function confirmDefi(pid) {
  const p = S.players.get(pid);
  if (!p || busy()) return;
  const m = openModal(`
    <h2>📨 Défi pour ${esc(p.name)} ?</h2>
    <p class="muted">${esc(p.name)} n’est pas en ligne. Tu joues 10 questions d’abord. ${esc(p.name)} aura ensuite les mêmes questions et verra ce que tu as fait.</p>
    <div class="actions"><button class="btn btn-ghost" data-x>Annuler</button><button class="btn btn-duel" data-go>C’est parti !</button></div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-go]', m).onclick = () => createDefi(pid);
}
async function createDefi(pid) {
  if (busy()) return;
  closeModal();
  let id;
  try { id = await rpc('defi_create', { p_to: pid }); } catch (e) { toast(errText(e)); loadDefis(); return; }
  playDefi(+id, S.players.get(pid) || { id: pid, name: '???' }, true);
}

async function playDefi(id, opp, first, resume = false) {
  if (busy()) return;
  closeModal();
  resetTally();
  const D = { id, opp, first, q: null, locked: false, ended: false, myScore: 0, oppScore: 0, mine: [], theirs: [], stopTimer: null };
  S.defi = D;
  setPresence('duel');
  if (resume) {
    try {
      const r = await rpc('defi_result', { p_defi: id });
      D.mine = r.review.map((x) => ({ c: !!x.mine }));
      D.myScore = r.my_score;
      if (!first) {
        D.theirs = r.review.map((x) => ({ c: !!x.opp }));
        D.oppScore = r.review.reduce((s, x) => s + (x.opp_pts || 0), 0);
      }
    } catch (e) { console.warn(e); }
  }
  show('duel');
  $('#duel-test').hidden = false;
  $('#duel-test').textContent = first ? `📨 Défi pour ${opp.name} · tu joues en premier` : `📨 Défi de ${opp.name} · après chaque réponse, tu vois ce qu’a fait ${opp.name}`;
  $('#q-stage').hidden = false;
  $('#wait-stage').hidden = true;
  renderDefiFighters();
  if (!resume) await playIntro(opp);
  defiNext();
}

function renderDefiFighters() {
  const D = S.defi;
  $('#d-me').innerHTML = `<div class="f-top">${avatar(S.me)}<span class="f-name">${esc(S.me.name)}</span><span class="f-score" id="f-score-me">${D.myScore}</span></div><div class="lane" id="lane-me">${'<i></i>'.repeat(Q_COUNT)}</div>`;
  $('#d-opp').innerHTML = `<div class="f-top">${avatar(D.opp)}<span class="f-name">${esc(D.opp.name)}</span><span class="f-score" id="f-score-opp">${D.first ? '?' : D.oppScore}</span></div><div class="lane ${D.first ? 'later' : ''}" id="lane-opp">${'<i></i>'.repeat(Q_COUNT)}</div>`;
  paintDefiLanes();
}
function paintDefiLanes() {
  const D = S.defi;
  if (!D) return;
  const paint = (lane, arr, cur) => $$('i', lane).forEach((el, i) => {
    el.className = i < arr.length ? (arr[i].c === null ? '' : arr[i].c ? 'ok' : 'ko') : i === cur ? 'now' : '';
  });
  paint($('#lane-me'), D.mine, D.q ? D.q.idx : -1);
  paint($('#lane-opp'), D.theirs, -1);
}

async function defiNext() {
  const D = S.defi;
  if (!D || D.ended) return;
  let q;
  for (let attempt = 0; ; attempt++) {
    try { q = await rpc('defi_next', { p_defi: D.id }); break; } catch (e) {
      if (attempt >= 3) { toast(errText(e)); return defiEnd(); }
      await sleep(1200);
    }
  }
  if (S.defi !== D || D.ended) return;
  if (q.done) return defiEnd();
  // Fragen, deren Zeit inzwischen abgelaufen ist (z. B. App im Hintergrund), zählen als falsch
  while (D.mine.length < q.idx) { D.mine.push({ c: false }); if (!D.first) D.theirs.push({ c: null }); }
  D.q = q;
  D.locked = false;
  $('#q-count').innerHTML = `${q.idx + 1} / ${Q_COUNT}` + bonusTag(q, true);
  $('#q-dir').textContent = q.direction === 'de_fr' ? '🇩🇪 → 🇫🇷 En français ?' : '🇫🇷 → 🇩🇪 En allemand ?';
  const card = $('#q-card');
  card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
  $('#q-prompt').textContent = q.prompt;
  $('#options').innerHTML = q.options.map((o, i) =>
    `<button class="opt" data-i="${i}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('');
  $('#jokers').hidden = true;
  $('#q-card .q-hint')?.remove();
  paintDefiLanes();
  const fill = $('#timer-fill');
  const left = Math.max(1, Q_TIME - (q.elapsed || 0));
  let warned = false;
  D.stopTimer = countdown(left, (f, secs) => {
    fill.style.transform = `scaleX(${(secs / Q_TIME).toFixed(4)})`;
    if (!warned && secs < 3.2) { warned = true; Sound.play('tick'); }
  }, () => defiAnswer(-1));
}

async function defiAnswer(choice) {
  const D = S.defi;
  if (!D || D.locked || !D.q) return;
  D.locked = true;
  D.stopTimer?.();
  const btns = $$('#options .opt');
  btns.forEach((b) => { b.disabled = true; });
  if (choice >= 0) Sound.play('tap');
  let r;
  try { r = await rpc('defi_answer', { p_defi: D.id, p_idx: D.q.idx, p_choice: choice }); } catch (e) {
    if (/DEFI_OVER/.test(e.message)) return defiEnd();
    toast(errText(e));
    D.locked = false;
    return defiNext();
  }
  if (S.defi !== D) return;
  tally(r);
  btns.forEach((b, i) => b.classList.add(i === r.correct_index ? 'right' : i === choice ? 'wrong' : 'dim'));
  const fp = document.createElement('div');
  fp.className = `float-pts ${r.correct ? '' : 'miss'}`;
  fp.textContent = r.correct ? `+${r.points}` : choice < 0 ? 'Temps écoulé !' : 'Raté !';
  $('#q-card').append(fp);
  setTimeout(() => fp.remove(), 1100);
  Sound.play(r.correct ? 'right' : 'wrong');
  if (!r.correct && navigator.vibrate) navigator.vibrate(120);
  D.mine.push({ c: r.correct });
  animateNumber($('#f-score-me'), D.myScore, D.myScore + r.points, 500);
  D.myScore += r.points;
  if (r.opp) {
    D.theirs.push({ c: r.opp.ok });
    animateNumber($('#f-score-opp'), D.oppScore, D.oppScore + r.opp.score, 500);
    D.oppScore += r.opp.score;
    const g = document.createElement('div');
    g.className = `ghost-note ${r.opp.ok ? 'ok' : 'ko'}`;
    g.textContent = `${D.opp.name} : ${r.opp.ok ? '✓ juste' : '✗ faux'}`;
    $('#q-card').append(g);
    setTimeout(() => g.remove(), 1700);
  }
  D.q = r.finished ? null : D.q;
  paintDefiLanes();
  await sleep(r.correct ? 950 : 1700);
  if (S.defi !== D || D.ended) return;
  if (r.finished) defiEnd(); else defiNext();
}

async function defiEnd() {
  const D = S.defi;
  if (!D || D.ended) return;
  D.ended = true;
  D.stopTimer?.();
  $('#intro').hidden = true;
  let r = null;
  try { r = await rpc('defi_result', { p_defi: D.id }); } catch (e) { toast(errText(e)); }
  const before = { ...S.me };
  S.me = await rpc('get_me').catch(() => S.me);
  S.defi = null;
  setPresence('idle');
  renderMe();
  loadDefis();
  if (!r) { show('lobby'); return; }
  showDefiResult(r, before, true);
}

// Ergebnis: frisch gespielt (mit Punktekarte) oder später aus der Liste geöffnet
async function openDefiResult(id) {
  if (busy()) return;
  let r;
  try { r = await rpc('defi_result', { p_defi: id }); } catch (e) { toast(errText(e)); return; }
  resetTally();
  showDefiResult(r, { ...S.me }, false);
  loadDefis();
}

function showDefiResult(r, before, fresh) {
  const opp = { ...r.opp, name: S.players.get(r.opp.id)?.name || r.opp.name };
  const fin = r.status === 'finished';
  const gone = r.status === 'expired' || r.status === 'declined';
  const outcome = fin ? r.result : 'draw';
  const on = esc(opp.name);
  const hero = gone ? ['🗑️', 'Annulé', 'Ce défi ne compte pas.']
    : !fin ? ['📨', 'Défi envoyé !', `${on} joue maintenant les mêmes 10 questions. Tu verras le résultat dans 🎲 Jeux dès que ${on} aura joué.`]
      : { win: ['🏆', 'Victoire !', `Tu as gagné le défi contre ${on} !`],
          loss: ['💪', 'Défaite…', `${on} a fait mieux cette fois. Revanche ?`],
          draw: ['🤝', 'Égalité !', 'Même score – c’était serré {{knapp}} !'] }[outcome];
  const rh = $('#result-hero');
  rh.className = `result-hero ${fin ? outcome : 'draw'}`;
  rh.innerHTML = `<div class="emblem">${hero[0]}</div><h1>${hero[1]}</h1><p>${hero[2]}</p>`;
  const oppKnown = r.opp_score != null && (fin || !r.mine_first);
  $('#result-score').className = 'card result-score';
  $('#result-score').innerHTML = `
    <div class="rs-side ${outcome === 'win' && fin ? 'winner' : ''}">${avatar(S.me)}<b>${esc(S.me.name)}</b><span class="num">${r.my_score}</span><span class="sub">${r.my_correct} / ${Q_COUNT} justes</span></div>
    <div class="rs-mid">VS</div>
    <div class="rs-side ${outcome === 'loss' && fin ? 'winner' : ''}">${avatar(opp)}<b>${on}</b><span class="num">${oppKnown ? r.opp_score : '?'}</span><span class="sub">${oppKnown ? `${r.opp_correct} / ${Q_COUNT} justes` : 'joue encore'}</span></div>`;
  const notes = [];
  if (r.my_bonus) notes.push(`+${r.my_bonus} bonus mots`);
  if (fin && r.counted && outcome !== 'loss') notes.push(outcome === 'win' ? '+15 pour la victoire' : '+5 pour le match nul');
  if (fin && r.counted === false) notes.push(`Déjà 3 défis avec ${on} aujourd’hui – seul le bonus mots compte`);
  let queue = [];
  if (fresh) {
    queue = pointsCard(before, fin ? (r.gain ?? 0) : r.my_bonus, notes);
  } else {
    $('#result-points').innerHTML = `<div class="muted small" style="font-weight:800;text-transform:uppercase;letter-spacing:.08em">Gagné</div>
      <div class="delta ${r.gain > 0 ? 'up' : ''}">${signed(r.gain ?? 0)}</div><div class="delta-note">${notes.join(' · ')}</div>`;
  }
  $('.review h3').textContent = 'À revoir';
  $('#review').innerHTML = (r.review || []).map((x) => `
    <li>
      <span class="mark ${x.mine ? 'ok' : 'ko'}">${x.mine ? '✓' : '✗'}</span>
      <div><div class="q">${esc(x.prompt)}</div><div><span class="a">${esc(x.answer)}</span>
        ${!x.mine && x.mine_text ? ` <span class="yours">${esc(x.mine_text)}</span>` : ''}</div></div>
      <span class="oppm" title="${on}">${x.opp == null ? '' : `${esc(initials(opp.name))} ${x.opp ? '✓' : '✗'}`}</span>
    </li>`).join('');
  $('#btn-rematch').textContent = fin ? '📨 Revanche' : '📨 Encore un défi';
  $('#btn-rematch').onclick = () => { show('lobby'); switchTab('jeux'); if (fin) confirmDefi(opp.id); else openDefiPicker(); };
  $('#btn-back').textContent = 'Retour aux jeux';
  $('#btn-back').onclick = () => { show('lobby'); switchTab('jeux'); };
  show('result');
  if (fresh || fin) Sound.play(fin && outcome === 'win' ? 'win' : fin && outcome === 'loss' ? 'lose' : 'tap');
  if (fin && outcome === 'win') confetti();
  if (fresh) afterResult(queue);
}

/* ---------- Mot mystère ---------- */
const MOT = { st: null, cur: '', busy: false };
const MOT_KB = ['azertyuiop', 'qsdfghjklm', 'wxcvbn', 'éèêàâçôîïûùœ'];
const MOT_RANK = { g: 4, a: 3, y: 2, x: 1 };
const MOT_CHAR = /^[a-zàâäçéèêëîïôöûùüÿœæ]$/;

async function loadMotBox() {
  try { JEUX.mot = await rpc('mot_today'); } catch (e) { console.warn(e); return; }
  renderMotBox();
}
function renderMotBox() {
  const box = $('#mot-box');
  if (!box) return;
  const m = JEUX.mot;
  if (!m) { box.innerHTML = ''; return; }
  if (m.none) { box.innerHTML = '<p class="muted small">Pas de mot aujourd’hui.</p>'; $('#btn-mot').hidden = true; return; }
  const n = m.guesses.length, fertig = m.board.length;
  box.innerHTML = `<p class="mot-sum">${m.done ? (m.solved ? `✅ Trouvé en ${n} essai(s) · +${m.gained} pts` : '❌ Pas trouvé aujourd’hui')
    : `${m.len} lettres · ${n ? `${n} essai(s) sur 6` : 'pas encore joué'}`} · ${fertig} de ta classe ${fertig === 1 ? 'a' : 'ont'} fini</p>`;
  $('#btn-mot').hidden = false;
  $('#btn-mot').textContent = m.done ? '🔤 Voir le résultat' : n ? '🔤 Continuer à deviner {{raten}}' : '🔤 Mot du jour';
}

async function openMot() {
  if (busy()) return;
  S.game = 'mot';
  MOT.cur = '';
  show('mot');
  $('#mot-grid').innerHTML = '';
  $('#mot-kb').innerHTML = '';
  $('#mot-end').hidden = true;
  $('#mot-msg').textContent = 'Chargement …';
  try { MOT.st = await rpc('mot_today'); } catch (e) { toast(errText(e)); closeMot(); return; }
  $('#mot-msg').textContent = '';
  if (MOT.st.none) { toast('Pas de mot aujourd’hui.'); closeMot(); return; }
  renderMot();
}
function closeMot() {
  if (S.game !== 'mot') return;
  S.game = null;
  show('lobby');
  switchTab('jeux');
}

function renderMot(revealRow = -1) {
  const m = MOT.st;
  $('#mot-day').textContent = `Mot mystère · ${new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}`;
  $('#mot-clue').innerHTML = `<b>${m.len} lettres</b> · ${m.noun ? 'un nom (sans article)' : 'pas un nom'}`
    + (m.hint && !m.done ? ` · 💡 en allemand : <b>${esc(m.hint)}</b>` : m.done ? '' : ' · 💡 indice {{Tipp}} après 3 essais');
  const rows = [];
  for (let r = 0; r < 6; r++) {
    const g = m.guesses[r];
    const cur = !g && r === m.guesses.length && !m.done;
    const letters = g ? [...g.w] : cur ? [...MOT.cur] : [];
    rows.push(`<div class="mot-row ${cur ? 'cur' : ''} ${r === revealRow ? 'reveal' : ''}" style="--n:${m.len}">${Array.from({ length: m.len }, (_, i) =>
      `<span class="mt ${g ? `s-${g.r[i]}` : letters[i] ? 'filled' : ''}" style="--i:${i}">${esc(letters[i] || '')}</span>`).join('')}</div>`);
  }
  $('#mot-grid').innerHTML = rows.join('');
  const best = {};
  m.guesses.forEach((g) => [...g.w].forEach((c, i) => { const st = g.r[i]; if (!best[c] || MOT_RANK[st] > MOT_RANK[best[c]]) best[c] = st; }));
  $('#mot-kb').hidden = m.done;
  $('#mot-kb').innerHTML = MOT_KB.map((row, k) => `<div class="kb-row ${k === 3 ? 'acc' : ''}">${k === 2 ? '<button class="kb wide" data-k="enter">OK</button>' : ''}${
    [...row].map((c) => `<button class="kb ${best[c] ? `s-${best[c]}` : ''}" data-k="${c}">${c}</button>`).join('')}${
    k === 2 ? '<button class="kb wide" data-k="back" aria-label="Effacer">⌫</button>' : ''}</div>`).join('');
  $('#mot-end').hidden = !m.done;
  if (m.done) renderMotEnd();
}
function renderMotEnd() {
  const m = MOT.st, n = m.guesses.length;
  $('#mot-end').innerHTML = `
    <div class="mot-word">
      <span class="mot-big" lang="fr">${esc(m.word)}</span>
      <button class="w-listen" data-say="${esc(m.word)}" aria-label="Écouter">🔊</button>
      <span class="muted">${esc(m.fr)} – ${esc(m.hint || '')}</span>
    </div>
    <p class="mot-res">${m.solved ? `🎉 Trouvé en ${n} ! <b>+${m.gained} points</b>` : 'Dommage ! Ça n’a pas marché cette fois.'}</p>
    <h4>Ta classe aujourd’hui</h4>
    <ol class="mot-board">${m.board.map((b, i) => `
      <li class="${b.id === S.me.id ? 'me' : ''}"><span class="rank">${i + 1}</span>${avatar(b)}<b>${esc(b.name)}</b>
        <span class="mot-mini" aria-hidden="true">${(b.rows || '').split(' ').map((r) => `<i>${[...r].map((c) => `<u class="s-${c}"></u>`).join('')}</i>`).join('')}</span>
        <span class="pill ${b.solved ? 'good' : 'soft'}">${b.solved ? b.tries : 'X'}/6</span></li>`).join('')}</ol>
    <p class="muted small">Demain, il y a un nouveau mot. À demain !</p>`;
}

function motKey(k) {
  const m = MOT.st;
  if (!m || m.done || MOT.busy) return;
  if (k === 'enter') { motSubmit(); return; }
  if (k === 'back') MOT.cur = [...MOT.cur].slice(0, -1).join('');
  else if ([...MOT.cur].length < m.len) MOT.cur += k;
  else return;
  Sound.play('tap');
  const row = $('#mot-grid .mot-row.cur');
  if (!row) return;
  const letters = [...MOT.cur];
  $$('.mt', row).forEach((el, i) => { el.textContent = letters[i] || ''; el.classList.toggle('filled', !!letters[i]); });
}
function motShake(msg) {
  $('#mot-msg').textContent = msg;
  const row = $('#mot-grid .mot-row.cur');
  if (row) { row.classList.remove('shake'); void row.offsetWidth; row.classList.add('shake'); }
  Sound.play('wrong');
  setTimeout(() => { if ($('#mot-msg').textContent === msg) $('#mot-msg').textContent = ''; }, 2600);
}
async function motSubmit() {
  const m = MOT.st;
  if ([...MOT.cur].length !== m.len) { motShake(`Le mot a ${m.len} lettres.`); return; }
  MOT.busy = true;
  try { MOT.st = await rpc('mot_guess', { p_guess: MOT.cur }); } catch (e) { MOT.busy = false; motShake(errText(e)); return; }
  MOT.busy = false;
  MOT.cur = '';
  JEUX.mot = MOT.st;
  const row = MOT.st.guesses.length - 1, last = MOT.st.guesses[row];
  renderMot(row);
  if (MOT.st.solved) {
    Sound.play('win'); confetti();
    S.me = await rpc('get_me').catch(() => S.me); renderMe();
  } else if (MOT.st.done) Sound.play('lose');
  else {
    Sound.play([...last.r].includes('g') ? 'right' : 'wrong');
    if (row === 2) $('#mot-msg').textContent = '💡 Nouvel indice : tu vois maintenant le sens {{Bedeutung}} en allemand.';
  }
}

/* ---------- Bingo (mit der Klasse) ---------- */
const BINGO = { card: null, marked: new Set(), over: false, lastWinners: null, invited: null, poll: 0 };
const BINGO_LINES = [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11], [12, 13, 14, 15], [0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15], [0, 5, 10, 15], [3, 6, 9, 12]];

async function checkBingo(prompt = false) {
  if (!S.me) return;
  const { data, error } = await sb.from('bingos').select('id,class_id,status,called,total,winners,created_at')
    .eq('class_id', S.me.class_id).eq('status', 'running').order('created_at', { ascending: false }).limit(1);
  if (error) return;   // ältere Datenbank ohne Bingo
  const row = data?.[0] && Date.now() - new Date(data[0].created_at) < 3 * 3600e3 ? data[0] : null;
  JEUX.bingoRow = row;
  renderBingoBox();
  renderJeuxDot();
  if (S.game === 'bingo' && BINGO.card && (!row || row.id === BINGO.card.id)) updateBingo(row || { ...BINGO.last, status: 'finished' });
  if (prompt && row) inviteBingo(row);
}
function onBingoRow(row) {
  if (!row?.id || row.class_id !== S.me?.class_id) return;
  const isNew = row.status === 'running' && JEUX.bingoRow?.id !== row.id;
  if (row.status === 'running') JEUX.bingoRow = row;
  else if (JEUX.bingoRow?.id === row.id) JEUX.bingoRow = null;
  renderBingoBox();
  renderJeuxDot();
  if (S.game === 'bingo' && BINGO.card?.id === row.id) updateBingo(row);
  else if (isNew) inviteBingo(row);
}
function inviteBingo(row) {
  if (busy() || $('#modal-root .modal') || BINGO.invited === row.id) return;
  BINGO.invited = row.id;
  const m = openModal(`
    <h2>🎯 Bingo !</h2>
    <p class="muted">Votre prof a lancé un bingo pour la classe. Prends ta carte !</p>
    <div class="actions"><button class="btn btn-ghost" data-x>Plus tard</button><button class="btn btn-gold" data-go>Jouer</button></div>`);
  Sound.play('go');
  $('[data-x]', m).onclick = closeModal;
  $('[data-go]', m).onclick = () => { closeModal(); openBingo(); };
}
function renderBingoBox() {
  const box = $('#bingo-box');
  if (!box) return;
  const r = JEUX.bingoRow;
  box.innerHTML = r
    ? `<p class="mot-sum">🟢 Un bingo est en cours · mot ${r.called} sur ${r.total}</p><button class="btn btn-gold" data-bingo-go>🎯 Jouer</button>`
    : '<p class="muted small">Pas de bingo en ce moment. Quand votre prof en lance un au tableau {{Beamer}}, tu peux jouer ici.</p>';
}

async function openBingo() {
  if (busy()) return;
  let c;
  try { c = await rpc('bingo_join'); } catch (e) { toast(errText(e)); return; }
  if (!c) { toast('Pas de bingo en ce moment.'); JEUX.bingoRow = null; renderBingoBox(); renderJeuxDot(); return; }
  S.game = 'bingo';
  BINGO.card = c;
  BINGO.over = false;
  BINGO.lastWinners = null;
  try { BINGO.marked = new Set(JSON.parse(localStorage.getItem(`vd-bingo-${c.id}`) || '[]')); } catch { BINGO.marked = new Set(); }
  show('bingo');
  $('#bingo-msg').textContent = '';
  const BINGO_FR = { Testwörter: 'Mots du contrôle', 'Wörter bis zur aktuellen Unité': 'Mots jusqu’à l’unité actuelle' };   // Label kommt deutsch vom Server
  $('#bingo-label').textContent = BINGO_FR[c.label] || c.label || 'avec la classe';
  $('#bingo-card').innerHTML = c.cells.map((w, i) => `<button class="bc" data-c="${i}">${esc(w)}</button>`).join('');
  updateBingo({ id: c.id, called: c.called, total: c.total, winners: c.winners, status: 'running' });
  clearInterval(BINGO.poll);
  BINGO.poll = setInterval(() => { if (S.game === 'bingo') checkBingo(); }, 10000);   // falls Echtzeit hängt
}
function leaveBingo() {
  if (S.game !== 'bingo') return;
  clearInterval(BINGO.poll);
  S.game = null;
  show('lobby');
  switchTab('jeux');
}
const bingoLine = () => BINGO_LINES.find((l) => l.every((i) => BINGO.marked.has(i)));
function paintBingo() {
  const line = bingoLine();
  $$('#bingo-card .bc').forEach((b) => {
    const i = +b.dataset.c;
    b.classList.toggle('on', BINGO.marked.has(i));
    b.classList.toggle('line', !!line && line.includes(i));
  });
  const can = !!line && BINGO.card.place == null && !BINGO.over;
  $('#btn-bingo').disabled = !can;
  $('#btn-bingo').classList.toggle('ready', can);
}
function updateBingo(row) {
  BINGO.last = row;
  $('#bingo-count').textContent = `Mot ${row.called} / ${row.total}`;
  const ws = row.winners || [];
  $('#bingo-winners').innerHTML = ws.map((w) => `<li>${['🥇', '🥈', '🥉'][w.place - 1] || `${w.place}.`} <b>${esc(w.name)}</b>${w.id === S.me.id ? ' (toi)' : ''}</li>`).join('');
  if (BINGO.lastWinners != null && ws.length > BINGO.lastWinners) {
    const w = ws[ws.length - 1];
    if (w.id !== S.me.id) { toast(`🎯 Bingo pour ${w.name} !`); Sound.play('tick'); }
  }
  BINGO.lastWinners = ws.length;
  BINGO.over = row.status !== 'running';
  if (BINGO.card.place != null) $('#bingo-msg').innerHTML = `🎉 Bingo ! ${BINGO.card.place}e place, +${BINGO.card.gained} points !`;
  else if (BINGO.over) $('#bingo-msg').textContent = 'Le bingo est fini. Merci !';
  paintBingo();
}
function toggleBingoCell(i) {
  if (BINGO.card.place != null || BINGO.over) return;
  if (BINGO.marked.has(i)) BINGO.marked.delete(i); else BINGO.marked.add(i);
  localStorage.setItem(`vd-bingo-${BINGO.card.id}`, JSON.stringify([...BINGO.marked]));
  Sound.play('tap');
  paintBingo();
}
async function claimBingo() {
  const c = BINGO.card;
  if (!bingoLine() || c.place != null) return;
  $('#btn-bingo').disabled = true;
  let r;
  try { r = await rpc('bingo_claim', { p_bingo: c.id, p_marked: [...BINGO.marked] }); } catch (e) { toast(errText(e)); paintBingo(); return; }
  if (r.ok) {
    c.place = r.place; c.gained = r.gained;
    Sound.play('win'); confetti();
    $('#bingo-msg').innerHTML = `🎉 BINGO ! ${r.place}e place, +${r.gained} points`;
    S.me = await rpc('get_me').catch(() => S.me); renderMe();
    paintBingo();
    return;
  }
  Sound.play('wrong');
  if (navigator.vibrate) navigator.vibrate(150);
  const early = new Set(r.early || []);
  $('#bingo-msg').textContent = early.size ? 'Pas encore ! Les mots en rouge n’ont pas encore été appelés {{aufgerufen}}.' : 'Il manque encore quelque chose dans la ligne {{Reihe}}.';
  $$('#bingo-card .bc').forEach((b) => b.classList.toggle('early', early.has(+b.dataset.c)));
  setTimeout(() => {
    early.forEach((i) => BINGO.marked.delete(i));
    localStorage.setItem(`vd-bingo-${c.id}`, JSON.stringify([...BINGO.marked]));
    $$('#bingo-card .bc').forEach((b) => b.classList.remove('early'));
    paintBingo();
  }, 1800);
}

/* ---------- Explique ! (an einem Handy, ohne Server-Punkte) ---------- */
const EX = { words: [], i: 0, teams: [], turn: 0, round: 1, rounds: 3, secs: 60, mode: 'parler', cur: null, log: [], stop: null, more: true };
const EX_MODES = {
  parler: ['🗣️', 'Explique en français', 'Ne dis pas le mot lui-même, pas d’allemand !'],
  mimer: ['🤫', 'Mime-le {{vorspielen}}', 'Ne parle pas, ne montre pas d’objets !'],
  dessiner: ['✏️', 'Dessine-le', 'Pas de lettres, pas de chiffres !'],
};

function openExplSetup() {
  if (busy()) return;
  const m = openModal(`
    <h2>🎤 Explique !</h2>
    <p class="muted small">Un portable, deux équipes (ou deux personnes). Qui joue voit un mot français et l’explique sans le dire.
      Son équipe crie le mot <b>en français</b>. Trouvé : +1. Règle cassée : −1. Pas de points pour ton compte – juste pour la gloire {{Ruhm}}.</p>
    <div class="ex-form">
      <label class="field"><span>Équipe 1</span><input id="ex-t1" maxlength="18" value="Les Bleus"></label>
      <label class="field"><span>Équipe 2</span><input id="ex-t2" maxlength="18" value="Les Rouges"></label>
      <label class="field"><span>Comment expliquer ?</span><select id="ex-mode">
        <option value="parler">🗣️ expliquer en français</option><option value="mimer">🤫 mimer (pantomime)</option>
        <option value="dessiner">✏️ dessiner</option><option value="mix">🎲 mélange</option></select></label>
      <label class="field"><span>Temps par tour</span><select id="ex-secs">
        <option value="45">45 secondes</option><option value="60" selected>60 secondes</option><option value="90">90 secondes</option></select></label>
      <label class="field"><span>Tours par équipe</span><select id="ex-rounds">
        <option value="2">2</option><option value="3" selected>3</option><option value="4">4</option></select></label>
    </div>
    <div class="actions"><button class="btn btn-ghost" data-x>Annuler</button><button class="btn btn-gold" data-go>C'est parti !</button></div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-go]', m).onclick = () => {
    const cfg = {
      teams: [$('#ex-t1').value.trim() || 'Équipe 1', $('#ex-t2').value.trim() || 'Équipe 2'].map((name) => ({ name, score: 0 })),
      mode: $('#ex-mode').value, secs: +$('#ex-secs').value, rounds: +$('#ex-rounds').value,
    };
    closeModal();
    startExpl(cfg);
  };
}
async function startExpl(cfg) {
  let words;
  try { words = await rpc('explique_words'); } catch (e) { toast(errText(e)); return; }
  if (!words?.length) { toast('Joue d’abord quelques parties pour avoir assez de mots.'); return; }
  Object.assign(EX, cfg, { words: shuffle(words), i: 0, turn: 0, round: 1, log: [], cur: null, more: true });
  S.game = 'expl';
  show('expl');
  exReady();
}
function exHead(active = true) {
  $('#ex-teams').innerHTML = EX.teams.map((t, i) => `<div class="ex-team t${i} ${active && i === EX.turn ? 'on' : ''}"><small>${esc(t.name)}</small><b>${t.score}</b></div>`).join('');
}
const exModeOf = () => (EX.mode === 'mix' ? ['parler', 'mimer', 'dessiner'][Math.floor(Math.random() * 3)] : EX.mode);
function exReady() {
  exHead();
  $('#ex-clock').hidden = true;
  const t = EX.teams[EX.turn];
  const M = EX_MODES[EX.mode] || ['🎲', 'Mélange', 'Pour chaque mot, on te dit comment l’expliquer.'];
  $('#ex-stage').innerHTML = `
    <div class="ex-ready t${EX.turn}">
      <p class="ex-kicker">Tour ${EX.round} sur ${EX.rounds}</p>
      <h2>${esc(t.name)}, à vous !</h2>
      <p>Qui explique prend le portable. Les autres ne regardent <b>pas</b> l’écran.</p>
      <p class="ex-rule">${M[0]} <b>${M[1]}</b> · ${M[2]}</p>
      <button class="btn btn-gold btn-xl" data-ex="go">Prêts ? ${EX.secs} secondes – partez !</button>
    </div>`;
}
async function exMoreWords() {
  if (!EX.more) return;
  EX.more = false;
  try {
    const more = await rpc('explique_words');
    const have = new Set(EX.words.map((w) => w.fr));
    EX.words.push(...shuffle(more.filter((w) => !have.has(w.fr))));
    EX.more = true;
  } catch { /* Tageslimit: Wörter wiederverwenden */ }
}
function exNextWord() {
  if (EX.i >= EX.words.length - 4) exMoreWords();
  if (EX.i >= EX.words.length) { EX.words = shuffle(EX.words); EX.i = 0; }
  EX.cur = { ...EX.words[EX.i++], mode: exModeOf() };
  const M = EX_MODES[EX.cur.mode];
  $('#ex-stage').innerHTML = `
    <div class="ex-card enter">
      <p class="ex-rule">${M[0]} <b>${M[1]}</b> · ${M[2]}</p>
      <p class="ex-word" lang="fr">${esc(EX.cur.fr)}</p>
      <p class="ex-de">en allemand : ${esc(EX.cur.de)}</p>
    </div>
    <div class="ex-actions">
      <button class="btn ex-no" data-ex="tabou">🚫 Tabou <small>−1</small></button>
      <button class="btn btn-ghost" data-ex="pass">⏭ Passer</button>
      <button class="btn ex-yes" data-ex="ok">✓ Trouvé ! <small>+1</small></button>
    </div>`;
}
function exGo() {
  $('#ex-clock').hidden = false;
  $('#ex-clock').classList.remove('hurry');
  EX.turnLog = [];
  Sound.play('go');
  let warned = 0;
  EX.stop = countdown(EX.secs, (f, left) => {
    $('#ex-left').textContent = Math.ceil(left);
    $('#ex-clock').classList.toggle('hurry', left < 10);
    if (left < 5.5 && Math.ceil(left) !== warned) { warned = Math.ceil(left); Sound.play('tick'); }
  }, exTurnEnd);
  exNextWord();
}
function exMark(kind) {
  if (!EX.cur) return;
  const t = EX.teams[EX.turn];
  if (kind === 'ok') { t.score++; Sound.play('right'); }
  if (kind === 'tabou') { t.score = Math.max(0, t.score - 1); Sound.play('wrong'); if (navigator.vibrate) navigator.vibrate(120); }
  if (kind === 'pass') { Sound.play('tap'); EX.words.push(EX.words[EX.i - 1]); }   // kommt später nochmal
  EX.turnLog.push({ ...EX.cur, kind });
  exHead();
  exNextWord();
}
function exTurnEnd() {
  EX.stop?.();
  EX.stop = null;
  EX.cur = null;
  $('#ex-clock').hidden = true;
  Sound.play('lose');
  const t = EX.teams[EX.turn];
  const last = EX.turn === EX.teams.length - 1 && EX.round >= EX.rounds;
  const ok = EX.turnLog.filter((x) => x.kind === 'ok').length;
  $('#ex-stage').innerHTML = `
    <div class="ex-ready t${EX.turn}">
      <p class="ex-kicker">Temps écoulé !</p>
      <h2>${esc(t.name)} : ${ok} ${ok === 1 ? 'mot trouvé' : 'mots trouvés'}</h2>
      <ul class="ex-log">${EX.turnLog.map((x) => `<li class="${x.kind}"><span>${x.kind === 'ok' ? '✓' : x.kind === 'tabou' ? '🚫' : '⏭'}</span><b lang="fr">${esc(x.fr)}</b> <small>${esc(x.de)}</small></li>`).join('') || '<li class="muted">Aucun mot trouvé.</li>'}</ul>
      <button class="btn btn-gold btn-xl" data-ex="next">${last ? '🏆 Résultat' : `Suivant : ${esc(EX.teams[(EX.turn + 1) % EX.teams.length].name)}`}</button>
    </div>`;
  EX.log.push(...EX.turnLog);
}
function exAdvance() {
  if (EX.turn === EX.teams.length - 1) {
    if (EX.round >= EX.rounds) return exFinal();
    EX.round++;
  }
  EX.turn = (EX.turn + 1) % EX.teams.length;
  exReady();
}
function exFinal() {
  exHead(false);
  const [a, b] = EX.teams;
  const win = a.score === b.score ? null : a.score > b.score ? a : b;
  $('#ex-stage').innerHTML = `
    <div class="ex-ready final">
      <p class="ex-kicker">Fini !</p>
      <h2>${win ? `🏆 ${esc(win.name)} gagne !` : '🤝 Égalité !'}</h2>
      <p class="ex-final">${esc(a.name)} <b>${a.score}</b> : <b>${b.score}</b> ${esc(b.name)}</p>
      <p class="muted small">${EX.log.filter((x) => x.kind === 'ok').length} mots trouvés. Bravo à tous !</p>
      <div class="actions"><button class="btn btn-ghost" data-ex="quit">Retour</button><button class="btn btn-gold" data-ex="again">Revanche</button></div>
    </div>`;
  Sound.play('win');
  confetti();
}
function quitExpl() {
  EX.stop?.();
  EX.stop = null;
  S.game = null;
  show('lobby');
  switchTab('jeux');
}

/* ---------- Klicks und Tasten ---------- */
$('#v-lobby').addEventListener('click', (e) => {
  const t = e.target.closest('[data-defi-play],[data-defi-no],[data-defi-res],[data-bingo-go],#btn-defi-new,#btn-mot,#btn-expl');
  if (!t) return;
  if (t.id === 'btn-defi-new') return openDefiPicker();
  if (t.id === 'btn-mot') return openMot();
  if (t.id === 'btn-expl') return openExplSetup();
  if (t.dataset.bingoGo !== undefined) return openBingo();
  if (t.dataset.defiRes) return openDefiResult(+t.dataset.defiRes);
  if (t.dataset.defiNo) {
    const m = openModal(`<h2>Refuser le défi ?</h2><p class="muted">Il disparaît. Personne ne perd de points.</p>
      <div class="actions"><button class="btn btn-ghost" data-x>Jouer quand même</button><button class="btn btn-duel" data-ok>Refuser</button></div>`);
    $('[data-x]', m).onclick = closeModal;
    $('[data-ok]', m).onclick = async () => { closeModal(); await rpc('defi_forfeit', { p_defi: +t.dataset.defiNo }).catch((x) => toast(errText(x))); loadDefis(); };
    return;
  }
  if (t.dataset.defiPlay) {
    const id = +t.dataset.defiPlay, opp = S.players.get(t.dataset.opp) || { id: t.dataset.opp, name: '???' };
    playDefi(id, opp, !!t.dataset.first, !!t.dataset.resume);
  }
});
$('#v-lobby').addEventListener('keydown', (e) => {
  const t = e.target.closest('[data-defi-res]');
  if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDefiResult(+t.dataset.defiRes); }
});
$('#btn-mot-back').addEventListener('click', closeMot);
$('#mot-kb').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) motKey(b.dataset.k); });
$('#bingo-card').addEventListener('click', (e) => { const b = e.target.closest('.bc'); if (b) toggleBingoCell(+b.dataset.c); });
$('#btn-bingo').addEventListener('click', claimBingo);
$('#btn-bingo-leave').addEventListener('click', leaveBingo);
$('#ex-stage').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ex]');
  if (!b) return;
  const a = b.dataset.ex;
  if (a === 'go') exGo();
  else if (a === 'next') exAdvance();
  else if (a === 'quit') quitExpl();
  else if (a === 'again') { EX.teams.forEach((t) => { t.score = 0; }); Object.assign(EX, { turn: 0, round: 1, log: [] }); exReady(); }
  else exMark(a);
});
$('#btn-ex-stop').addEventListener('click', () => {
  if (!EX.stop && $('#ex-stage .final')) return quitExpl();
  const m = openModal(`<h2>Arrêter le jeu ?</h2><p class="muted">Le score sera perdu.</p>
    <div class="actions"><button class="btn btn-ghost" data-x>Continuer</button><button class="btn btn-duel" data-ok>Arrêter</button></div>`);
  $('[data-x]', m).onclick = closeModal;
  $('[data-ok]', m).onclick = () => { closeModal(); quitExpl(); };
});
document.addEventListener('keydown', (e) => {
  if (S.game !== 'mot' || $('#modal-root .modal') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Enter') { e.preventDefault(); motKey('enter'); return; }
  if (e.key === 'Backspace') { e.preventDefault(); motKey('back'); return; }
  const k = e.key.toLowerCase();
  if (MOT_CHAR.test(k)) motKey(k);
});

init();
