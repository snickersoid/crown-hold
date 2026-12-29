// Crown Hold — акция «купи и держи» для токена CROWN. Первая версия, закрытый тест на @CrownMinerTestBot.
// Игрок покупает CROWN на DEX со своего кошелька на фиксированную сумму в GRAM; служба видит покупку в блокчейне,
// начисляет бонус из пула в приложении и открывает его через личный срок, если баланс кошелька не падал.
// Ключей кошельков служба не держит и бонусы сама не отправляет: в этой версии бонус доходит до статуса «готов к выплате».
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { Address } from '@ton/core';
import { makeIntake } from './autopilot-intake.mjs';   // автопилот: задачи владельца, Олега и Дрона через бота аирдропа
import { makePayout } from './payout.mjs';   // автовыплата бонусов с кошелька пула аирдропа (23.10.2026)
import { makeWidget } from './widget.mjs';   // живые виджеты, только владельцу (05.11.2026)
import { makeR2 } from './r2.mjs';   // раунд 2 (05.11.2026): свои таблицы r2_*, страница r2.html, доступ по R2_ALLOW

const DIR = path.dirname(fileURLToPath(import.meta.url));
const readEnv = (p) => { const o = {}; try { for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0 && !l.trim().startsWith('#')) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } } catch (e) {} return o; };
const ENV = readEnv(path.join(DIR, '.env'));
const TOKENS_ENV = readEnv(ENV.TOKEN_FILE || '/root/.secrets/crownairdrop-bot.env');
const BOT_TOKEN = TOKENS_ENV[ENV.TOKEN_KEY || 'CROWNAIRDROP_BOT_TOKEN'] || '';
// 06.11.2026: старый бот @CrownAirdropBot заморожен Telegram; основной теперь @NewCrownAirdropBot.
// initData мини-приложения принимаем от любого из токенов (новый + старый, если оживёт). Опрос и отправка только новым.
const ALL_TOKENS = [BOT_TOKEN, TOKENS_ENV.CROWNAIRDROP_BOT_TOKEN_OLD].filter(Boolean);
// с этого сервера tonapi без ключа отвечает 429, берём тот же ключ, что и майнер
const TONAPI_KEY = readEnv(ENV.TONAPI_FILE || '/root/.secrets/tonapi.env').TONAPI_KEY || '';
const TONAPI_HDR = TONAPI_KEY ? { Authorization: 'Bearer ' + TONAPI_KEY } : {};
const PORT = +(ENV.PORT || 3231);
const BASE_URL = ENV.BASE_URL || 'https://test.crownville.online/hold/';
const ALLOW = new Set(String(ENV.ALLOW || '<ADMIN_TG_ID>').split(',').map((x) => x.trim()).filter(Boolean));   // кто вообще видит акцию
const OWNER_TG = ENV.OWNER_TG || '<ADMIN_TG_ID>';
const TEAM_TG = ['<ADMIN_TG_ID>', '<ADMIN_TG_ID>', '446223925'];   // RIGHTS-20261204: равные права, подтверждает любой из троих
const JETTON = ENV.JETTON || 'EQAU00W6spteZHUV6UijgGkUXLT1ZP6E5NcDCYiUsGjtLzBs';
const JETTON_RAW = Address.parse(JETTON).toRawString();
const RATE_URL = ENV.RATE_URL || 'https://test.crownville.online/cmapi/api/crownpay/rate';
const C = {   // правила акции, все числа настраиваются в .env
  amounts: String(ENV.AMOUNTS || '1,2,5').split(',').map(Number).filter((x) => x > 0),   // вилки покупки, TON
  tiers: String(ENV.TIERS || '0:1:0,2:1.1:0.2,5:1.25:0.4').split(',').map((t) => { const [from, mult, cut] = t.split(':').map(Number); return { from, mult, cut }; }),   // от суммы TON: множитель бонуса и сокращение срока
  gasTon: +(ENV.GAS_TON || 0.15),         // запас на комиссию сети, который биржа добавляет к сумме покупки; остаток возвращается
  idleDays: +(ENV.IDLE_DAYS || 3),        // столько суток без покупок, и акция завершается, бонусы открываются всем
  end: ENV.END ? Date.parse(ENV.END) : 0,   // крайняя дата приёма покупок (необязательно)
  pool: +(ENV.POOL || 500000),            // пул бонусов, CROWN
  baseDays: +(ENV.BASE_DAYS || 1),        // через сколько дней после завершения аирдропа бонус получают первые участники
  stepPer: +(ENV.STEP_PER || 100),        // каждые столько участников впереди добавляют день
  maxDays: +(ENV.MAX_DAYS || 30), minDays: +(ENV.MIN_DAYS || 0.5),
  refDays: +(ENV.REF_DAYS || 1),          // друг, который тоже купил, сокращает срок
  taskDays: +(ENV.TASK_DAYS || 0.5),      // выполненное задание сокращает срок
  refBonus: +(ENV.REF_BONUS || 20), refMax: +(ENV.REF_MAX || 10), taskBonus: +(ENV.TASK_BONUS || 15),
};
C.capTon = C.amounts.reduce((a, b) => a + b, 0);   // каждую сумму можно купить один раз, потолок равен их сумме
const boughtAmounts = (tgid) => db.prepare("SELECT plan FROM buys WHERE tgid=? AND status='done'").all(tgid).map((r) => r.plan);
const TASKS = [
  { key: 'sub_chat', chat: ENV.CHAT || '@chathificrownville', name: { ru: 'Вступить в чат Crownville', en: 'Join the Crownville chat' }, url: 'https://t.me/' + String(ENV.CHAT || '@chathificrownville').replace('@', '') },
  { key: 'act_crownville', game: 'crownville', name: { ru: 'Crownville: зайти и провести бой', en: 'Crownville: open the game and fight one battle' }, url: 'https://t.me/Crownvillebot' },
  { key: 'act_basilisk', game: 'basilisk', name: { ru: 'Basilisk: зайти и создать василиска', en: 'Basilisk: open the game and craft a basilisk' }, url: 'https://t.me/BasiliskCrownvilleBot' },
  { key: 'act_miner', game: 'miner', name: { ru: 'Crown Miner: зайти и собрать добычу', en: 'Crown Miner: open the game and collect your haul' }, url: 'https://t.me/CrownMinerBot' },
];
// Игровые задания: мало просто открыть игру, нужно минимальное действие, сбор ресурсов. Засчитываем, только если
// сбор был ПОСЛЕ того, как человек пришёл в аирдроп: так видно живого игрока, а не запись в базе.
// Базы игр только читаем. Crown Miner и Basilisk лежат на этом сервере, Crownville на соседнем (46), ходим по ssh.
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 12000 }, (er, out) => res(er ? null : String(out).trim())));
const toMs = (v) => { const n = Number(v) || 0; return n > 1e12 ? n : n * 1000; };
let minerCache = { ts: 0, game: null };
async function lastCollect(game, tgid) {
  const id = String(tgid); if (!/^\d{4,15}$/.test(id)) return null;
  if (game === 'miner') {
    if (now() - minerCache.ts > 60000) { try { minerCache = { ts: now(), game: JSON.parse(fs.readFileSync(ENV.MINER_DB || '/root/projects/crownminer/data/db.json', 'utf8')).game || {} }; } catch (er) { return null; } }
    const g = minerCache.game[id]; return g ? { at: toMs(g.collectTs), did: toMs(g.collectTs) > 0 } : { at: 0, did: false };   // сбор добычи в майнере это и есть действие игрока
  }
  if (game === 'basilisk') {
    const out = await run('docker', ['exec', 'basilisk-db', 'psql', '-U', 'basilisk', '-d', 'basilisk', '-At', '-c', `select coalesce(data->>'lastCollectedAt','0') || '|' || coalesce(data->'stats'->>'craftedTotal','0') from players where id='${id}'`]);
    if (out === null) return null; const [a, c] = (out.split('\n')[0] || '0|0').split('|'); return { at: toMs(a), did: Number(c) >= 1 };
  }
  if (game === 'crownville') {
    const sql = `select coalesce(max(data->>'lastCollectedAt'),'0') || '|' || coalesce(max((data->>'battlesTotal')::numeric),0) from players where data->>'telegramId'='${id}'`;
    const out = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', 'root@<SERVER_IP>', `docker exec crownville-db-prod psql -U crownville -d crownville -At -c "${sql}"`]);
    if (out === null) return null; const [a, c] = (out.split('\n')[0] || '0|0').split('|'); return { at: toMs(a), did: Number(c) >= 1 };
  }
  return null;
}

fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });
const db = new Database(path.join(DIR, 'data', 'hold.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (tgid TEXT PRIMARY KEY, username TEXT, first_name TEXT, lang TEXT, wallet TEXT, ref_by TEXT, created_at INTEGER, seen_at INTEGER);
CREATE TABLE IF NOT EXISTS buys (id INTEGER PRIMARY KEY AUTOINCREMENT, tgid TEXT, wallet TEXT, status TEXT, plan REAL, ton REAL, crown REAL, before REAL, created_at INTEGER, bought_at INTEGER, tx TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS parts (tgid TEXT PRIMARY KEY, wallet TEXT UNIQUE, status TEXT, pos INTEGER, ton REAL DEFAULT 0, crown REAL DEFAULT 0, bonus REAL DEFAULT 0, baseline REAL, last_at INTEGER, void_reason TEXT, checked_at INTEGER, claim_at INTEGER);
CREATE TABLE IF NOT EXISTS tasks (tgid TEXT, key TEXT, done_at INTEGER, PRIMARY KEY (tgid, key));
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`);
const now = () => Date.now();
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
const WAIT_MIN = +(ENV.WAIT_MIN || 15);   // сколько минут ждём оплату по счёту
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tg(method, body) {
  if (!BOT_TOKEN) return { ok: false, description: 'no token' };
  try { const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) }); return await r.json(); }
  catch (e) { return { ok: false, description: String(e.message || e) }; }
}
// Автовыплата: участнику сообщение в боте на его языке, когда CROWN дошли до кошелька
// заявки раунда 2 (ключ r2:<tgid>:<часть>) проверяет и закрывает модуль раунда 2, хуки подставляются после его создания
const R2EXT = { match: () => false, check: () => 'раунд 2 не загружен', paid: () => {} };
const PAY = makePayout({ db, ENV, DIR, JETTON, tg, log, tonapiHdr: TONAPI_HDR, ownerTg: OWNER_TG, ext: { match: (k) => R2EXT.match(k), check: (r) => R2EXT.check(r), paid: (r, e) => R2EXT.paid(r, e) }, onPaid: (row, tx) => {
  const r2k = String(row.tgid).match(/^r2:(\d+):(\d)$/);
  if (r2k) {
    const u2 = db.prepare('SELECT lang FROM users WHERE tgid=?').get(r2k[1]) || {}, ru2 = /^(ru|uk|be|kk)/i.test(u2.lang || ''), n2 = Number(row.amount).toLocaleString(ru2 ? 'ru-RU' : 'en-US', { maximumFractionDigits: 2 });
    tg('sendMessage', { chat_id: r2k[1], disable_web_page_preview: true, text: ru2
      ? `👑 Часть ${r2k[2]} из 3 бонуса второго раунда: ${n2} CROWN отправлено на ваш кошелёк ${row.wallet}\n\nПеревод в блокчейне: https://tonviewer.com/transaction/${tx}\n\nСпасибо, что держите CROWN!`
      : `👑 Part ${r2k[2]} of 3 of your round 2 bonus: ${n2} CROWN sent to your wallet ${row.wallet}\n\nTransaction: https://tonviewer.com/transaction/${tx}\n\nThank you for holding CROWN!` });
    tg('sendMessage', { chat_id: OWNER_TG, text: `CROWN Airdrop, раунд 2: выплачена часть ${r2k[2]}, ${n2} CROWN игроку ${r2k[1]}\nhttps://tonviewer.com/transaction/${tx}` });
    return;
  }
  const u = db.prepare('SELECT lang FROM users WHERE tgid=?').get(row.tgid) || {};
  const ru = /^(ru|uk|be|kk)/i.test(u.lang || ''), n = Number(row.amount).toLocaleString(ru ? 'ru-RU' : 'en-US', { maximumFractionDigits: 2 });
  tg('sendMessage', { chat_id: row.tgid, disable_web_page_preview: true, text: ru
    ? `👑 Бонус ${n} CROWN отправлен на ваш кошелёк ${row.wallet}\n\nПеревод в блокчейне: https://tonviewer.com/transaction/${tx}\n\nСпасибо, что держите CROWN!`
    : `👑 Your bonus of ${n} CROWN has been sent to your wallet ${row.wallet}\n\nTransaction: https://tonviewer.com/transaction/${tx}\n\nThank you for holding CROWN!` });
  tg('sendMessage', { chat_id: OWNER_TG, text: `Crown Hold: выплачено ${n} CROWN игроку ${row.tgid}\nhttps://tonviewer.com/transaction/${tx}` });
} });
function checkInitData(initData) {
  try {
    const p = new URLSearchParams(initData || ''); const hash = p.get('hash'); if (!hash) return null;
    p.delete('hash');
    const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const okSig = ALL_TOKENS.some((tk) => { const secret = crypto.createHmac('sha256', 'WebAppData').update(tk).digest();
      const calc = crypto.createHmac('sha256', secret).update(str).digest('hex');
      return calc.length === hash.length && crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash)); });
    if (!okSig) return null;
    if (now() / 1000 - +(p.get('auth_date') || 0) > 86400 * 2) return null;
    const u = JSON.parse(p.get('user') || '{}'); if (!u.id) return null;
    return { id: String(u.id), username: u.username || '', first_name: u.first_name || '', lang: u.language_code || '', start_param: p.get('start_param') || '' };
  } catch (e) { return null; }
}

// ── блокчейн (только чтение) ──
async function tonapi(p) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch('https://tonapi.io' + p, { headers: TONAPI_HDR, signal: AbortSignal.timeout(15000) }); if (r.status === 429) { await sleep(1500); continue; } if (r.status === 404) return { _404: true }; if (r.ok) return await r.json(); } catch (e) {}
    await sleep(1000);
  }
  return null;
}
async function crownBalance(wallet) {   // null = не удалось прочитать (это не ноль!)
  const j = await tonapi(`/v2/accounts/${encodeURIComponent(wallet)}/jettons/${JETTON}`);
  if (!j) return null; if (j._404) return 0;
  return Number(j.balance || 0) / 1e9;
}
// Ищем покупку CROWN на бирже с этого кошелька после момента since: действие обмена с выходом в CROWN
// или приход CROWN от контракта биржи (не от обычного кошелька) в событии, где кошелёк отправил TON.
async function findBuy(wallet, since, plan) {
  const d = await tonapi(`/v2/accounts/${encodeURIComponent(wallet)}/events?limit=20`);
  if (!d || !d.events) return null;
  const me = Address.parse(wallet).toRawString();
  for (const e of d.events) {
    if (e.in_progress || (e.timestamp || 0) * 1000 < since - 60000 || db.prepare('SELECT 1 FROM buys WHERE tx=?').get(e.event_id)) continue;
    let crown = 0, ton = 0;
    for (const a of e.actions || []) {
      if (a.status !== 'ok') continue;
      if (a.type === 'JettonSwap' && a.JettonSwap) {
        const s = a.JettonSwap;
        if (String(((s.jetton_master_out || {}).address) || '').toLowerCase() === JETTON_RAW && String(((s.user_wallet || {}).address) || '').toLowerCase() === me) { crown += Number(s.amount_out || 0) / 1e9; ton += Number(s.ton_in || 0) / 1e9; }
      } else if (a.type === 'JettonTransfer' && a.JettonTransfer) {
        const j = a.JettonTransfer;
        if (String(((j.jetton || {}).address) || '').toLowerCase() === JETTON_RAW && String(((j.recipient || {}).address) || '').toLowerCase() === me && (j.sender || {}).is_wallet === false) crown = Math.max(crown, Number(j.amount || 0) / 1e9);
      } else if (a.type === 'TonTransfer' && a.TonTransfer) {
        const t = a.TonTransfer; if (String(((t.sender || {}).address) || '').toLowerCase() === me) ton = Math.max(ton, Number(t.amount || 0) / 1e9);
      }
    }
    if (crown > 0 && ton >= plan * 0.9) return { crown, ton, tx: e.event_id, at: (e.timestamp || 0) * 1000 };
  }
  return null;
}
const RATE = { v: 0, ts: 0 };
async function refreshRate() { try { const r = await fetch(RATE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) }); const j = await r.json(); if (j && j.crownPerGram > 0) { RATE.v = +j.crownPerGram; RATE.ts = now(); } } catch (e) {} }
async function buildSwap(wallet, amount) {   // готовая сделка обмена для кошелька игрока, подписывает он сам
  const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); const t = await r.text(); if (!r.ok) throw new Error('swap ' + r.status + ' ' + t.slice(0, 120)); return JSON.parse(t); };
  const route = await post('https://backend.swap.coffee/v1/route', { input_token: { blockchain: 'ton', address: 'native' }, output_token: { blockchain: 'ton', address: JETTON }, input_amount: amount, max_splits: 1 });
  if (!(route.paths || []).length) throw new Error('no route');
  const built = await post('https://backend.swap.coffee/v2/route/transactions', { sender_address: Address.parse(wallet).toString({ bounceable: false }), slippage: 0.1, paths: route.paths });
  const txs = built.transactions || []; if (!txs.length) throw new Error('no transactions');
  const send = txs.reduce((a, t) => a + Number(t.value), 0) / 1e9; if (send > amount && send - amount < 1) C.gasTon = Math.round((send - amount) * 1000) / 1000;
  return { expected: Number(route.output_amount || 0), send, messages: txs.map((t) => ({ address: Address.parse(t.address).toString(), amount: String(t.value), payload: t.cell })) };
}
// ── раунд 2 ──
const R2 = makeR2({ db, ENV, DIR, tg, log, PAY, tonapi, crownBalance, buildSwap, lastCollect, JETTON, RATE, ownerTg: OWNER_TG, botName: ENV.BOT_NAME || 'NewCrownAirdropBot', botToken: BOT_TOKEN });
Object.assign(R2EXT, R2.ext);
const R2_URL = BASE_URL + 'r2.html';

// ── правила ──
const LIVE = "('hold','ready','claim','paid')";
const poolUsed = () => db.prepare(`SELECT COALESCE(SUM(bonus),0) s FROM parts WHERE status IN ${LIVE}`).get().s;
const tierOf = (ton) => C.tiers.filter((t) => ton >= t.from - 1e-9).pop() || C.tiers[0];
function extras(tgid) {
  const refs = Math.min(C.refMax, db.prepare(`SELECT COUNT(*) c FROM users u JOIN parts p ON p.tgid=u.tgid WHERE u.ref_by=? AND p.status IN ${LIVE}`).get(tgid).c);
  const tasks = db.prepare('SELECT COUNT(*) c FROM tasks WHERE tgid=?').get(tgid).c;
  return { refs, tasks };
}
// личный срок после завершения аирдропа: чем раньше вошёл, тем короче; крупная покупка, друзья и задания сокращают
function holdDays(pos, ton, x) { return Math.max(C.minDays, Math.round((Math.min(C.maxDays, C.baseDays + Math.floor((pos - 1) / C.stepPer)) * (1 - tierOf(ton).cut) - x.refs * C.refDays - x.tasks * C.taskDays) * 100) / 100); }
const unlockAt = (p, x, ev) => (ev ? ev.at + holdDays(p.pos, p.ton, x) * 86400000 : 0);   // пока аирдроп идёт, даты ещё нет
// Завершение акции: пул разобран или idleDays суток не было ни одной покупки. С этого момента у каждого идёт личный срок,
// после которого бонус открывается, если баланс не падал. Завершение необратимо, пишется в meta.
const metaGet = (k) => (db.prepare('SELECT v FROM meta WHERE k=?').get(k) || {}).v;
const lastBuyAt = () => db.prepare("SELECT MAX(bought_at) m FROM buys WHERE status='done'").get().m || 0;
function eventEnd() {
  const at = +(metaGet('ended_at') || 0); if (at) return { at, reason: metaGet('ended_reason') || 'idle' };
  const last = lastBuyAt();
  const reason = last && now() - last > C.idleDays * 86400000 ? 'idle' : (C.end && now() >= C.end) ? 'date' : C.pool - poolUsed() <= 0 ? 'pool' : '';
  if (!reason) return null;
  const ins = db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v'); ins.run('ended_at', String(now())); ins.run('ended_reason', reason);
  db.prepare("DELETE FROM buys WHERE status IN ('pending','quiet')").run(); db.prepare('UPDATE parts SET checked_at=NULL').run();
  const why = { idle: `${C.idleDays} суток не было покупок`, date: 'наступила дата окончания', pool: 'пул бонусов разобран' }[reason];
  log('акция завершена:', why); tg('sendMessage', { chat_id: OWNER_TG, text: 'Crown Hold: акция завершена. Причина: ' + why + '.' });
  return { at: now(), reason };
}
const saleOpen = () => !eventEnd();

// ── метка автора из MemberRewards: кто привёл человека по рекламной кампании ──
try { db.exec('ALTER TABLE users ADD COLUMN src TEXT'); } catch (er) {}
try { db.exec('ALTER TABLE users ADD COLUMN src_at INTEGER'); } catch (er) {}
const MR_TRACK_URL = (ENV.MR_TRACK_URL || 'https://memberrewards.pro/api/pool/track/').replace(/\/?$/, '/');
const MR_TRACK_SECRET = ENV.MR_TRACK_SECRET || '';
function mrTrack(token, kind, value, meta) {
  if (!token || !MR_TRACK_SECRET) return;
  fetch(MR_TRACK_URL + encodeURIComponent(token), { method: 'POST', headers: { 'content-type': 'application/json', 'x-postback-secret': MR_TRACK_SECRET },
    body: JSON.stringify({ kind, value: value || 0, meta: meta || null }), signal: AbortSignal.timeout(10000) })
    .then((r) => { if (!r.ok) log('метка автора:', kind, 'площадка ответила', r.status); }).catch((er) => log('метка автора:', kind, er.message));
}
function touchUser(u, refRaw) {
  const t = now();
  db.prepare('INSERT INTO users(tgid, username, first_name, lang, created_at, seen_at) VALUES(?,?,?,?,?,?) ON CONFLICT(tgid) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, lang=excluded.lang, seen_at=excluded.seen_at').run(u.id, u.username, u.first_name, u.lang, t, t);
  // ссылка друга раунда 2: r2_<id>; в метку автора MemberRewards не попадает
  const r2m = String(refRaw || '').match(/^r2_?(\d{5,15})$/i);
  if (r2m) { try { R2.setRef(u.id, r2m[1]); } catch (er) {} refRaw = ''; }
  const m = String(refRaw || '').match(/^(?:hold_?|h_?)?(\d{5,15})$/i);
  if (m && m[1] !== u.id) { db.prepare('UPDATE users SET ref_by=? WHERE tgid=? AND ref_by IS NULL').run(m[1], u.id); try { R2.setRef(u.id, m[1]); } catch (er) {} }
  // метка автора: 8–24 знака из букв, цифр, _ и -; не цифровая ссылка друга. Запоминаем только первую.
  const tok = String(refRaw || '');
  if (!m && /^[A-Za-z0-9_-]{8,24}$/.test(tok)) {
    const r = db.prepare('UPDATE users SET src=?, src_at=? WHERE tgid=? AND src IS NULL').run(tok, t, u.id);
    if (r.changes) { log('метка автора', tok, 'у', u.id); mrTrack(tok, 'join', 0, { tgid: u.id }); }
  }
  return db.prepare('SELECT * FROM users WHERE tgid=?').get(u.id);
}
// имя в ленте покупок замазано: первые две буквы и последняя
function maskName(u) { const s = String(u.username || u.first_name || 'player'); const m = [...s]; return (u.username ? '@' : '') + m.slice(0, 2).join('') + '***' + (m.length > 3 ? m[m.length - 1] : ''); }
function stateFor(user) {
  const p = db.prepare('SELECT * FROM parts WHERE tgid=?').get(user.tgid) || null;
  const pend = db.prepare("SELECT plan, created_at FROM buys WHERE tgid=? AND status='pending'").get(user.tgid) || null;
  const x = extras(user.tgid), used = poolUsed(), ev = eventEnd();
  const done = db.prepare('SELECT key FROM tasks WHERE tgid=?').all(user.tgid).map((r) => r.key);
  const parts = db.prepare(`SELECT COUNT(*) c FROM parts WHERE status IN ${LIVE}`).get().c;
  const have = p ? p.ton : 0, pos = p ? p.pos : parts + 1, got = boughtAmounts(user.tgid);
  return {
    feed: db.prepare("SELECT b.id, b.tgid, b.plan, b.crown, b.bought_at, u.username, u.first_name FROM buys b LEFT JOIN users u ON u.tgid=b.tgid WHERE b.status='done' ORDER BY b.bought_at DESC, b.id DESC LIMIT 20").all().map((r) => ({ id: r.id, name: maskName(r), me: r.tgid === user.tgid, ton: r.plan, crown: Math.floor(r.crown), at: r.bought_at })),
    ok: true, rules: C, rate: RATE.v, open: !ev, event: { ended: !!ev, reason: ev ? ev.reason : '', at: ev ? ev.at : 0, idle_at: lastBuyAt() ? lastBuyAt() + C.idleDays * 86400000 : 0 },
    pool: { total: C.pool, used: Math.round(used), left: Math.max(0, Math.round(C.pool - used)), holders: parts },
    // что даст каждая вилка с учётом уже купленного
    bought: got,
    options: C.amounts.filter((a) => !got.includes(a)).map((a) => { const t = tierOf(have + a); return { ton: a, est: RATE.v ? Math.floor(a * RATE.v) : 0, mult: t.mult, days: holdDays(pos, have + a, x) }; }),
    pending: pend && { plan: pend.plan, expires_at: pend.created_at + WAIT_MIN * 60000 },
    part: p && { status: p.status, wallet: p.wallet, ton: p.ton, crown: p.crown, bonus: p.bonus, mult: tierOf(p.ton).mult, baseline: p.baseline, pos: p.pos, last_at: p.last_at, void_reason: p.void_reason, days: holdDays(p.pos, p.ton, x), unlock_at: unlockAt(p, x, ev), payout: PAY.forUser(p.tgid), auto_pay: PAY.AUTO },
    extra: { invited: db.prepare('SELECT COUNT(*) c FROM users WHERE ref_by=?').get(user.tgid).c, refs: x.refs, tasks: x.tasks, refCrown: x.refs * C.refBonus, taskCrown: x.tasks * C.taskBonus },
    tasks: TASKS.map((t) => ({ key: t.key, name: t.name, url: t.url, done: done.includes(t.key) })),
    me: { id: user.tgid, wallet: user.wallet || '', link: `https://t.me/${ENV.BOT_NAME || 'NewCrownAirdropBot'}?start=h${user.tgid}` },
  };
}

// ── наблюдатель: ловит покупки и следит, что баланс не падал ──
let busy = false;
async function watch() {
  if (busy) return; busy = true;
  try {
    const ev = eventEnd();
    for (const b of db.prepare("SELECT * FROM buys WHERE status IN ('pending','quiet')").all()) {
      if (now() - b.created_at > WAIT_MIN * 60000) { db.prepare("DELETE FROM buys WHERE id=? AND status IN ('pending','quiet')").run(b.id); log('счёт не оплачен, снят', b.tgid); continue; }
      const f = await findBuy(b.wallet, b.created_at, b.plan); await sleep(1200);
      if (!f) continue;
      const bal = await crownBalance(b.wallet); await sleep(1200);
      if (bal === null) continue;
      let p = db.prepare('SELECT * FROM parts WHERE tgid=?').get(b.tgid);
      if (p && !['hold', 'ready'].includes(p.status)) { db.prepare("DELETE FROM buys WHERE id=?").run(b.id); continue; }   // сгоревшим и завершившим докупка не засчитывается
      db.transaction(() => {
        db.prepare("UPDATE buys SET status='done', ton=?, crown=?, bought_at=?, tx=? WHERE id=?").run(f.ton, f.crown, f.at || now(), f.tx, b.id);
        if (!p) { const pos = db.prepare('SELECT COUNT(*) c FROM parts').get().c + 1; db.prepare("INSERT INTO parts(tgid, wallet, status, pos) VALUES(?,?,'hold',?)").run(b.tgid, b.wallet, pos); }
        const sum = db.prepare("SELECT COALESCE(SUM(plan),0) ton, COALESCE(SUM(crown),0) crown FROM buys WHERE tgid=? AND status='done'").get(b.tgid);
        const old = p ? p.bonus : 0;
        const bonus = Math.max(old, Math.min(Math.floor(sum.crown * tierOf(sum.ton).mult * 100) / 100, old + Math.max(0, C.pool - poolUsed())));
        db.prepare("UPDATE parts SET status='hold', ton=?, crown=?, bonus=?, baseline=?, last_at=?, checked_at=? WHERE tgid=?").run(sum.ton, sum.crown, bonus, Math.round(((p ? p.baseline : b.before) + f.crown) * 100) / 100, f.at || now(), now(), b.tgid);
      })();
      p = db.prepare('SELECT * FROM parts WHERE tgid=?').get(b.tgid);
      log('покупка', b.tgid, f.crown, 'CROWN за', f.ton, 'TON | всего', p.ton, 'TON, бонус', p.bonus, '| место', p.pos, '| баланс', bal);
      { const su = db.prepare('SELECT src FROM users WHERE tgid=?').get(b.tgid); if (su && su.src) mrTrack(su.src, 'conversion', f.ton, { tgid: b.tgid, crown: f.crown, product: 'airdrop' }); }
      tg('sendMessage', { chat_id: OWNER_TG, text: `Crown Hold: покупка засчитана\nигрок ${b.tgid}, куплено ${f.crown.toFixed(2)} CROWN за ${f.ton} GRAM\nвсего ${p.ton} GRAM, бонус ${p.bonus} CROWN, место в очереди ${p.pos}` });
    }
    for (const p of db.prepare("SELECT * FROM parts WHERE status IN ('hold','ready') AND (checked_at IS NULL OR checked_at<?)").all(now() - 10 * 60000)) {
      const bal = await crownBalance(p.wallet); await sleep(1200);
      if (bal === null) continue;
      if (bal < p.baseline - 0.01) { db.prepare("UPDATE parts SET status='void', void_reason='balance', checked_at=? WHERE tgid=?").run(now(), p.tgid); log('бонус сгорел', p.tgid, 'баланс', bal, '<', p.baseline); continue; }
      db.prepare('UPDATE parts SET status=?, checked_at=? WHERE tgid=?').run(ev && now() >= unlockAt(p, extras(p.tgid), ev) ? 'ready' : 'hold', now(), p.tgid);
    }
  } catch (e) { log('наблюдатель:', e.message); } finally { busy = false; }
}

const claiming = new Set();   // защита от двойного нажатия, пока идёт проверка баланса
// ── HTTP ──
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const J = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'POST') return J({ error: 'method' }, 405);
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 20000) return J({ error: 'big' }, 413); }
      let j = {}; try { j = JSON.parse(raw || '{}'); } catch (e) { return J({ error: 'json' }, 400); }
      const au = checkInitData(j.initData);
      if (!au) return J({ ok: false, error: 'auth' }, 401);
      if (!ALLOW.has(au.id) && !ALLOW.has('*')) return J({ ok: false, error: 'closed' }, 403);   // закрытый тест: остальным акция не видна
      const user = touchUser(au, j.startParam || au.start_param);
      if (url.pathname.startsWith('/api/r2/')) {   // раунд 2: только для R2_ALLOW
        if (!R2.allowed(user.tgid)) return J({ ok: false, error: 'closed' }, 403);
        return J(await R2.api(url.pathname.slice(8), j, user));
      }
      if (url.pathname === '/api/log') { log('КЛИЕНТ', user.tgid, String(j.msg || '').slice(0, 700).replace(/\s+/g, ' '), '|', String(req.headers['user-agent'] || '').slice(0, 90)); return J({ ok: true }); }
      if (url.pathname === '/api/state') {
        // личный таймер истёк, а наблюдатель ещё не проверял: проверить баланс сразу, чтобы кнопка «Забрать» появилась без ожидания
        const hp = db.prepare("SELECT * FROM parts WHERE tgid=? AND status='hold'").get(user.tgid); const hev = eventEnd();
        if (hp && hev && now() >= unlockAt(hp, extras(hp.tgid), hev) && hp.checked_at && now() - hp.checked_at > 15000) db.prepare('UPDATE parts SET checked_at=NULL WHERE tgid=?').run(hp.tgid);
        watch(); return J(stateFor(user));
      }
      if (url.pathname === '/api/buy') {
        let wallet; try { wallet = Address.parse(String(j.wallet || '')).toString({ bounceable: false }); } catch (e) { return J({ ok: false, error: 'bad_wallet' }); }
        const amount = Number(j.ton);
        if (!C.amounts.includes(amount)) return J({ ok: false, error: 'bad_amount' });
        if (!saleOpen()) return J({ ok: false, error: 'ended' });
        const p = db.prepare('SELECT * FROM parts WHERE tgid=?').get(user.tgid);
        if (p && !['hold', 'ready'].includes(p.status)) return J({ ok: false, error: 'already' });
        if (p && p.wallet !== wallet) return J({ ok: false, error: 'other_wallet' });   // докупать можно только с того же кошелька
        if (db.prepare('SELECT 1 FROM parts WHERE wallet=? AND tgid<>?').get(wallet, user.tgid)) return J({ ok: false, error: 'wallet_used' });   // один кошелёк — один участник
        if (boughtAmounts(user.tgid).includes(amount)) return J({ ok: false, error: 'cap' });   // эта сумма уже куплена
        const before = await crownBalance(wallet); if (before === null) return J({ ok: false, error: 'chain' });
        let sw; try { sw = await buildSwap(wallet, amount); } catch (e) { log('обмен:', e.message); return J({ ok: false, error: 'swap' }); }
        db.prepare("DELETE FROM buys WHERE tgid=? AND status IN ('pending','quiet')").run(user.tgid);
        db.prepare("INSERT INTO buys(tgid, wallet, status, plan, before, created_at) VALUES(?,?,'pending',?,?,?)").run(user.tgid, wallet, amount, before, now());
        db.prepare('UPDATE users SET wallet=? WHERE tgid=?').run(wallet, user.tgid);
        return J({ ok: true, expected: sw.expected, send: sw.send, tx: { validUntil: Math.floor(now() / 1000) + 600, messages: sw.messages } });
      }
      if (url.pathname === '/api/cancel') { db.prepare("UPDATE buys SET status='quiet' WHERE tgid=? AND status='pending'").run(user.tgid); return J({ ok: true }); }
      if (url.pathname === '/api/task') {
        const t = TASKS.find((x) => x.key === j.key); if (!t) return J({ ok: false, error: 'bad_task' });
        if (t.game) {
          const r = await lastCollect(t.game, user.tgid);
          const at = r ? r.at : null;
          if (at === null) { log('задание', t.key, 'проверка не удалась'); return J({ ok: false, error: 'cant_check' }); }
          const joined = (db.prepare('SELECT created_at FROM users WHERE tgid=?').get(user.tgid) || {}).created_at || now();
          if (!(at > joined) || !r.did) return J({ ok: false, error: 'not_done', hint: !at ? 'no_player' : !r.did ? 'no_action' : 'old' });
        }
        else {
          const r = await tg('getChatMember', { chat_id: t.chat, user_id: +user.tgid });
          if (!r.ok) { log('задание', t.key, 'проверка не удалась:', r.description); return J({ ok: false, error: 'cant_check' }); }
          if (!['member', 'administrator', 'creator', 'restricted'].includes((r.result || {}).status)) return J({ ok: false, error: 'not_done' });
        }
        db.prepare('INSERT OR IGNORE INTO tasks(tgid, key, done_at) VALUES(?,?,?)').run(user.tgid, t.key, now());
        return J({ ok: true });
      }
      if (url.pathname === '/api/claim') {
        const p = db.prepare('SELECT * FROM parts WHERE tgid=?').get(user.tgid);
        // повторное нажатие: вторую выплату не создаём, отдаём ту же заявку
        if (p && ['claim', 'paid'].includes(p.status)) { const po = PAY.forUser(p.tgid); return J({ ok: true, again: true, total: po ? po.amount : 0, auto: !!po, payout: po }); }
        if (!p || p.status !== 'ready') return J({ ok: false, error: 'not_ready' });
        if (claiming.has(p.tgid)) return J({ ok: false, error: 'busy' });
        claiming.add(p.tgid);
        try {
          const bal = await crownBalance(p.wallet); if (bal === null) return J({ ok: false, error: 'chain' });
          if (bal < p.baseline - 0.01) { db.prepare("UPDATE parts SET status='void', void_reason='balance' WHERE tgid=?").run(p.tgid); return J({ ok: false, error: 'void' }); }
          const x = extras(user.tgid), total = Math.round((p.bonus + x.refs * C.refBonus + x.tasks * C.taskBonus) * 100) / 100;
          const moved = db.prepare("UPDATE parts SET status='claim', claim_at=? WHERE tgid=? AND status='ready'").run(now(), p.tgid).changes;
          if (!moved) { const po = PAY.forUser(p.tgid); return J({ ok: true, again: true, total: po ? po.amount : total, auto: !!po, payout: po }); }
          if (PAY.AUTO) {
            const row = PAY.enqueue({ tgid: p.tgid, wallet: p.wallet, amount: total, bonus: p.bonus, refs: x.refs * C.refBonus, tasks: x.tasks * C.taskBonus });
            return J({ ok: true, total, auto: true, payout: PAY.forUser(row.tgid) });
          }
          tg('sendMessage', { chat_id: OWNER_TG, text: `Crown Hold: запрошена выплата бонуса\nигрок ${user.tgid}, кошелёк ${p.wallet}\nк выплате ${total} CROWN (покупка ${p.bonus}, друзья ${x.refs * C.refBonus}, задания ${x.tasks * C.taskBonus})\nАвтовыплата выключена (AUTO_PAY), выплата ручная.` });
          return J({ ok: true, total });
        } finally { claiming.delete(p.tgid); }
      }
      return J({ error: 'not_found' }, 404);
    }
    if (url.pathname === '/tonconnect-manifest.json') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ url: BASE_URL.replace(/\/$/, ''), name: 'CROWN Holders Airdrop', iconUrl: BASE_URL + 'icon.png' })); }
    let f = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, ''); if (!f || /[/\\]$/.test(f)) f = 'index.html';
    const full = path.join(DIR, 'public', f);
    if (!full.startsWith(path.join(DIR, 'public')) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=3600' });
    fs.createReadStream(full).pipe(res);
  } catch (e) { log('http:', e.message); try { J({ error: 'server' }, 500); } catch (e2) {} }
}).listen(PORT, () => log('crownhold слушает', PORT, '| доступ:', [...ALLOW].join(','), '| токен бота', BOT_TOKEN ? 'есть' : 'НЕТ'));

refreshRate(); setInterval(refreshRate, 60000);
setInterval(() => watch(), 20000);
// TG-LINKS 29.12 (Олег): канал и чат под картинкой /start
const TG_LINKS = {"ru":["Канал","Чат"],"uk":["Канал","Чат"],"en":["Channel","Chat"],"es":["Canal","Chat"],"pt":["Canal","Chat"],"de":["Kanal","Chat"],"tr":["Kanal","Sohbet"],"id":["Kanal","Obrolan"],"vi":["Kênh","Trò chuyện"],"zh":["频道","聊天"],"ja":["チャンネル","チャット"],"ko":["채널","채팅"],"hi":["चैनल","चैट"],"ar":["القناة","الدردشة"]};
const tgLinks = (l) => { const x = TG_LINKS[l] || TG_LINKS.en; return [{ text: '📢 ' + x[0], url: 'https://t.me/hificrownville' }, { text: '💬 ' + x[1], url: 'https://t.me/chathificrownville' }]; };
const tgLang = (c) => { const l = String(c || '').slice(0, 2).toLowerCase(); return !l || l === 'be' || l === 'kk' ? 'ru' : l; };
// ── свой бот аирдропа: /start (в том числе по ссылке друга), кнопка открытия, меню ──
const BOT_NAME = ENV.BOT_NAME || 'NewCrownAirdropBot';
const isRu = (l) => /^(ru|uk|be|kk)/i.test(l || '');
// Профиль бота на двух языках: описание до нажатия «Запустить», короткое описание в карточке, список команд.
// Telegram сам показывает нужный вариант по языку приложения у человека. Без кода языка — английский, для остальных.
const BOT_PROFILE = {
  en: {
    name: 'CROWN Holders Airdrop',
    short: 'Buy CROWN, hold it and get the same amount on top from the 250,000 CROWN bonus pool.',
    desc: '👑 CROWN Holders Airdrop\n\nBuy CROWN on an exchange from your own wallet, hold it, and get the same amount on top from the 250,000 CROWN bonus pool.\n\n• Buy for 2, 5 or 10 GRAM: the bigger the buy, the higher the bonus\n• The earlier you join, the sooner you claim\n• Friends and tasks shorten your wait\n• Your tokens stay in your own wallet\n\nTap Start to begin.\n\n🇷🇺 Купите CROWN, держите и получите столько же сверху из пула бонусов. Нажмите «Запустить».',
    commands: [{ command: 'start', description: 'Open the airdrop' }, { command: 'help', description: 'How it works' }, { command: 'ref', description: 'Your link for friends' }],
  },
  ru: {
    name: 'CROWN Holders Airdrop',
    short: 'Купите CROWN, держите и получите столько же сверху из пула бонусов в 250 000 CROWN.',
    desc: '👑 CROWN Holders Airdrop\n\nКупите CROWN на бирже со своего кошелька, не продавайте, и получите столько же сверху из пула бонусов в 250 000 CROWN.\n\n• Покупка на 2, 5 или 10 GRAM: чем больше, тем выше бонус\n• Чем раньше вошли, тем раньше заберёте бонус\n• Друзья и задания сокращают срок\n• Токены остаются на вашем кошельке\n\nНажмите «Запустить», чтобы начать.',
    commands: [{ command: 'start', description: 'Открыть аирдроп' }, { command: 'help', description: 'Как это работает' }, { command: 'ref', description: 'Ссылка для друзей' }],
  },
};
async function setBotProfile() {
  const sets = [['', BOT_PROFILE.en], ['en', BOT_PROFILE.en], ...['ru', 'uk', 'be', 'kk'].map((l) => [l, BOT_PROFILE.ru])];
  let bad = 0;
  for (const [lang, t] of sets) {
    const lc = lang ? { language_code: lang } : {};
    // имя ставим, только если оно отличается: частую смену имени Telegram блокирует почти на сутки
    const cur = await tg('getMyName', lc); const sameName = cur && cur.ok && (cur.result.name === t.name || (lang && lang !== 'en' && cur.result.name === ''));
    for (const [method, body] of [...(sameName ? [] : [['setMyName', { name: t.name }]]), ['setMyShortDescription', { short_description: t.short }], ['setMyDescription', { description: t.desc }], ['setMyCommands', { commands: t.commands }]]) {
      const r = await tg(method, { ...body, ...lc });
      if (!r || !r.ok) { bad++; log('профиль бота:', method, lang || 'по умолчанию', String(r && r.description || '').slice(0, 80)); }
    }
  }
  log(bad ? `профиль бота обновлён с ошибками: ${bad}` : 'профиль бота обновлён на двух языках');
}
const HELP = {
  ru: '👑 Как работает CROWN Holders Airdrop\n\n1. Подключите свой кошелёк TON в приложении.\n2. Купите CROWN на 1, 2 или 5 GRAM. Обмен идёт на бирже, токены приходят на ваш кошелёк.\n3. Не продавайте. Пока идёт аирдроп и до вашей даты разблокировки баланс CROWN на кошельке не должен уменьшаться.\n4. Заберите бонус: столько же CROWN сверху, а за покупку от 2 и от 5 GRAM ещё больше.\n\nАирдроп заканчивается, когда разобран пул в 500 000 CROWN или три дня подряд нет покупок. После этого бонусы открываются по очереди: кто раньше вошёл, тот раньше забирает. Друзья и задания сокращают ваш срок.\n\nCROWN это игровой токен. Доход не гарантируется.',
  en: '👑 How CROWN Holders Airdrop works\n\n1. Connect your TON wallet in the app.\n2. Buy CROWN for 1, 2 or 5 GRAM. The swap happens on an exchange and the tokens arrive in your own wallet.\n3. Hold. While the airdrop runs and until your unlock date, the CROWN balance in your wallet must not go down.\n4. Claim your bonus: the same amount of CROWN on top, and even more for buys of 2 GRAM and 5 GRAM.\n\nThe airdrop ends when the 500,000 CROWN pool is taken or when there are no buys for three days in a row. After that bonuses unlock in turn: the earlier you joined, the sooner you claim. Friends and tasks shorten your wait.\n\nCROWN is a game token. No income is guaranteed.',
};
// Автопилот: любое сообщение админа, кроме команд, становится задачей (текст, голос, фото, файл, пересылка).
const AP_ADMINS = ['<ADMIN_TG_ID>', '<ADMIN_TG_ID>', '446223925'];   // владелец, Олег, Дрон
const AP_ENV = readEnv(path.join(DIR, 'autopilot', 'autopilot.env'));
const AP_INTAKE = makeIntake({ tgApi: tg, botToken: BOT_TOKEN, tasksDir: path.join(DIR, 'bot-tasks'), adminIds: AP_ADMINS, openaiKey: AP_ENV.OPENAI_API_KEY || '' });
setInterval(() => { AP_INTAKE.flushOutbox().catch((e) => log('автопилот, отправка ответа:', e.message)); }, 3000);
async function onUpdate(up) {
  if (WIDGET.handle(up)) return;   // /widget и кнопки wg: , только владелец
  // кнопки владельца под заявкой выше потолка: «Выплатить» / «Отложить»
  const cq = up.callback_query;
  if (cq) {
    const mm = String(cq.data || '').match(/^pay(ok|no):((?:r2:)?\d{4,15}(?::\d)?)$/);
    if (!mm || !TEAM_TG.includes(String(cq.from.id))) return tg('answerCallbackQuery', { callback_query_id: cq.id });
    const res = PAY.approve(mm[2], cq.from.id, mm[1] === 'ok');
    tg('answerCallbackQuery', { callback_query_id: cq.id, text: res });
    if (cq.message) tg('editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    for (const id of TEAM_TG) tg('sendMessage', { chat_id: id, text: `Crown Hold: заявка ${mm[2]}: ${res} (${cq.from.id})` });
    return;
  }
  const m = up.message; if (!m || !m.from || m.chat.type !== 'private') return;
  const text = String(m.text || '');
  // владельцу: /pool — кошелёк пула и очередь, /payok <tgid> — одобрить выплату выше потолка
  // владельцу: /r2test <start|parts|pool|vol|end> [число] — черновик отбивки раунда 2 в личку (в чат не уходит)
  if (String(m.from.id) === OWNER_TG && /^\/r2test\b/i.test(text)) {
    const [, type = 'start', v] = text.trim().split(/\s+/);
    const dv = { parts: 25, pool: 25, vol: 100 }[type] || 0;
    const r = await R2.draft(type, +(v || dv), 'Черновик отбивки в чат Crownville (в чат НЕ отправлено)');
    if (!r.ok) tg('sendMessage', { chat_id: OWNER_TG, text: 'Черновик не отправился: ' + r.why + '. Типы: start, parts, pool, vol, end' });
    return;
  }
  if (TEAM_TG.includes(String(m.from.id)) && /^\/(pool|payok|payno)\b/i.test(text)) {
    const [cmd, arg] = text.trim().split(/\s+/);
    if (/payok|payno/i.test(cmd)) { const rr = PAY.approve(arg, m.from.id, /payok/i.test(cmd)); for (const id of TEAM_TG) tg('sendMessage', { chat_id: id, text: 'Заявка ' + arg + ': ' + rr + ' (' + m.from.id + ')' }); return; }
    const b = await PAY.balances().catch(() => ({}));
    const q = db.prepare('SELECT status, COUNT(*) c, ROUND(SUM(amount),2) s FROM payouts GROUP BY status').all().map((r) => `${r.status}: ${r.c} на ${r.s} CROWN`).join('\n') || 'заявок нет';
    return tg('sendMessage', { chat_id: m.from.id, disable_web_page_preview: true, text: `Кошелёк пула аирдропа\n${PAY.address()}\n${b.crown ?? '?'} CROWN, ${b.ton ?? '?'} GRAM\nАвтовыплата: ${PAY.AUTO ? (PAY.DRY ? 'сухой прогон' : 'включена') : 'выключена'}, потолок ${PAY.CAP} CROWN\n\n${q}` });
  }
  if (AP_INTAKE.isAdmin(m.from.id) && (!text.startsWith('/') || /^\/status(@\w+)?\s*$/i.test(text))) { AP_INTAKE.handleAdminTask(m).catch((e) => log('автопилот, приём задачи:', e.message)); return; }
  const u = { id: String(m.from.id), username: m.from.username || '', first_name: m.from.first_name || '', lang: m.from.language_code || '' };
  const ru = isRu(u.lang);
  if (!ALLOW.has(u.id) && !ALLOW.has('*')) {   // закрытый тест: остальных не записываем и приложение не показываем
    return tg('sendMessage', { chat_id: u.id, text: ru ? 'CROWN Holders Airdrop скоро откроется. Следите за новостями: @hificrownville' : 'CROWN Holders Airdrop opens soon. Follow the news: @hificrownville' });
  }
  touchUser(u, text.startsWith('/start') ? text.split(/\s+/)[1] || '' : '');
  const r2on = R2.allowed(u.id);   // раунд 2 под флагом: таким людям кнопки ведут на страницу раунда 2
  const open = { inline_keyboard: [[{ text: ru ? 'Открыть Airdrop' : 'Open Airdrop', web_app: { url: r2on ? R2_URL : BASE_URL } }]] };
  // кнопка меню слева от поля ввода: подпись на языке человека (у Telegram она задаётся на чат, а не на язык)
  tg('setChatMenuButton', { chat_id: u.id, menu_button: { type: 'web_app', text: ru ? 'Аирдроп' : 'Airdrop', web_app: { url: r2on ? R2_URL : BASE_URL } } });
  if (r2on && /^\/(start|r2)\b/i.test(text.trim())) {
    const cap2 = ru
      ? '👑 CROWN Holders Airdrop, раунд 2\n\nКупите CROWN на 2, 5 или 10 GRAM, держите и получите ×2, ×2,1 или ×2,25 по токенам из пула 250 000 CROWN. Бонус открывается тремя частями: через 3, 7 и 14 дней после завершения раунда.'
      : '👑 CROWN Holders Airdrop, round 2\n\nBuy CROWN for 2, 5 or 10 GRAM, hold it and get ×2, ×2.1 or ×2.25 in tokens from the 250,000 CROWN pool. The bonus unlocks in three parts: 3, 7 and 14 days after the round ends.';
    return tg('sendMessage', { chat_id: u.id, text: cap2, reply_markup: { inline_keyboard: [[{ text: ru ? 'Открыть раунд 2' : 'Open round 2', web_app: { url: R2_URL } }], [{ text: ru ? 'Раунд 1: мой бонус' : 'Round 1: my bonus', web_app: { url: BASE_URL } }], tgLinks(tgLang(u.lang))] } });
  }
  if (/^\/help(@\w+)?$/i.test(text.trim())) return tg('sendMessage', { chat_id: u.id, text: ru ? HELP.ru : HELP.en, reply_markup: open });
  if (/^\/ref(@\w+)?$/i.test(text.trim())) {
    const link = `https://t.me/${BOT_NAME}?start=h${u.id}`;
    return tg('sendMessage', { chat_id: u.id, disable_web_page_preview: true, text: ru
      ? `🤝 Ваша ссылка для друзей:\n${link}\n\nКаждый друг, который купит CROWN по вашей ссылке, сокращает ваш срок до бонуса.`
      : `🤝 Your link for friends:\n${link}\n\nEvery friend who buys CROWN through your link shortens your wait for the bonus.`,
      reply_markup: { inline_keyboard: [[{ text: ru ? 'Поделиться' : 'Share', url: 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(ru ? 'CROWN Holders Airdrop: купи CROWN, держи и получи столько же сверху' : 'CROWN Holders Airdrop: buy CROWN, hold it and get the same amount on top') }]] } });
  }
  const cap = ru
    ? 'CROWN Holders Airdrop\n\nКупите CROWN, не продавайте, и получите столько же сверху из пула бонусов. Чем раньше вы вошли, тем раньше заберёте бонус.'
    : 'CROWN Holders Airdrop\n\nBuy CROWN, hold it, and get the same amount on top from the bonus pool. The earlier you join, the sooner you claim your bonus.';
  return tg('sendMessage', { chat_id: u.id, text: cap, reply_markup: { inline_keyboard: [[{ text: ru ? 'Открыть Airdrop' : 'Open Airdrop', web_app: { url: BASE_URL } }], tgLinks(tgLang(u.lang))] } });
}
const WIDGET = makeWidget({ tg, log, DIR, BOT_TOKEN, OWNER_TG, BASE_URL, R2_URL, TOKEN: JETTON });
setTimeout(() => WIDGET.tick(), 20000);
async function botLoop() {
  if (!BOT_TOKEN) return log('токен бота не задан, бот не запущен');
  const me = await tg('getMe'); log('бот:', me.ok ? '@' + me.result.username : me.description);
  await tg('deleteWebhook', {});
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Airdrop', web_app: { url: R2.allowed('0') ? R2_URL : BASE_URL } } });
  await setBotProfile().catch((er) => log('профиль бота:', er.message));
  let offset = +(metaGet('tg_offset_' + BOT_TOKEN.split(':')[0]) || 0);
  const setOff = db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
  for (;;) {
    let r; try { const x = await fetch(`${WIDGET.pollBase()}/bot${BOT_TOKEN}/getUpdates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'widget_query', 'shared_widget_query'] }), signal: AbortSignal.timeout(35000) }); r = await x.json(); } catch (e) { r = { ok: false }; }
    if (!r.ok) { await sleep(3000); continue; }
    for (const up of r.result || []) { offset = up.update_id + 1; setOff.run('tg_offset_' + BOT_TOKEN.split(':')[0], String(offset)); try { await onUpdate(up); } catch (e) { log('бот:', e.message); } }
  }
}
botLoop().catch((e) => log('бот упал:', e.message));
PAY.start();
