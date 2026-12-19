// CROWN Holders Airdrop, раунд 2 (утверждён владельцем 05.11.2026). Отдельный модуль: свои таблицы r2_*, свои API /api/r2/*,
// своя страница public/r2.html. Раунд 1 (таблицы users/buys/parts/payouts без префикса) не трогаем, его данные история.
// Механика: вилки 2 / 5 / 10 GRAM, каждую один раз, потолок 17 GRAM на аккаунт и кошелёк; бонус = купленное × множитель
// (итог по токенам ×2 / ×2,1 / ×2,25) плюс проценты к бонусу (держатель раунда 1 без продаж, первые 100, Genesis NFT, друзья, задания).
// Планка баланса = баланс CROWN кошелька в момент первой покупки раунда 2 + всё купленное в раунде 2. Ниже планки до последней
// разблокировки = выбыл (бонус и все незабранные части аннулируются). Завершение: пул разобран или IDLE суток без покупок.
// Разблокировка тремя частями от завершения: через 3, 7 и 14 дней, каждая своей кнопкой «Забрать», выплата очередью payout.mjs
// (ключ заявки 'r2:<tgid>:<часть>').
// Флаги .env: R2_ALLOW (кто видит раунд, по умолчанию только владелец; '*' всем), R2_LIVE (1 = раунд идёт публично: работает завершение
// по простою и отбивки в чат; 0 = закрытый тест, отбивки только черновиками владельцу).
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { Address } from '@ton/core';

export function makeR2({ db, ENV, DIR, tg, log, PAY, tonapi, crownBalance, buildSwap, lastCollect, JETTON, RATE, ownerTg, botName, botToken }) {
  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const list = (v, d) => String(v == null || v === '' ? d : v).split(',').map((s) => s.trim()).filter(Boolean);
  const ALLOW = new Set(list(ENV.R2_ALLOW, String(ownerTg)));
  const LIVE = /^(1|true|on|yes)$/i.test(String(ENV.R2_LIVE || ''));
  const JRAW = Address.parse(JETTON).toRawString();
  const C = {
    amounts: list(ENV.R2_AMOUNTS, '2,5,10').map(Number).filter((x) => x > 0),
    tiers: list(ENV.R2_TIERS, '0:1,5:1.1,10:1.25').map((t) => { const [from, mult] = t.split(':').map(Number); return { from, mult }; }),
    pool: +(ENV.R2_POOL || 250000),
    idleDays: +(ENV.R2_IDLE_DAYS || 3),
    unlock: list(ENV.R2_UNLOCK, '3,7,14').map(Number),
    pctR1: +(ENV.R2_PCT_R1 || 15), pctFirst: +(ENV.R2_PCT_FIRST || 10), firstN: +(ENV.R2_FIRST_N || 100), pctNft: +(ENV.R2_PCT_NFT || 10),
    pctRef: +(ENV.R2_PCT_REF || 3), pctRefMax: +(ENV.R2_PCT_REF_MAX || 15), pctTask: +(ENV.R2_PCT_TASK || 1),
    gasTon: 0.15, waitMin: +(ENV.WAIT_MIN || 15),
  };
  C.capTon = C.amounts.reduce((a, b) => a + b, 0);
  const GENESIS = ENV.R2_GENESIS || 'EQDSoIlm50Hrl3m18FtBQRMESf4Gt3DT5aD4SYf7pwSUjZwU';   // коллекция Genesis NFT (как в Crown Miner)
  const CHAT = ENV.CHAT || '@chathificrownville';
  const TASKS = [
    { key: 'sub_chat', kind: 'chat', url: 'https://t.me/' + CHAT.replace('@', ''), name: { ru: 'Вступить в чат Crownville', en: 'Join the Crownville chat' } },
    { key: 'yt', kind: 'visit', url: 'https://www.youtube.com/@crownvillegame', name: { ru: 'YouTube Crownville: подписаться', en: 'Crownville on YouTube: subscribe' } },
    { key: 'vk', kind: 'visit', url: 'https://vk.ru/crownville_game', name: { ru: 'VK Crownville: вступить в группу', en: 'Crownville on VK: join the group' } },
    { key: 'x', kind: 'visit', url: 'https://x.com/crowntoken_ton', name: { ru: 'X @crowntoken_ton: подписаться', en: 'X @crowntoken_ton: follow' } },
    { key: 'lands', kind: 'lands', url: 'https://t.me/NewCrownLandsBot', name: { ru: 'Новые Земли: зайти в игру', en: 'New Lands: open the game' } },
    { key: 'miner', kind: 'miner', url: 'https://t.me/CrownMinerBot', name: { ru: 'Crown Miner: зайти и собрать добычу', en: 'Crown Miner: open the game and collect' } },
  ];

  db.exec(`
  CREATE TABLE IF NOT EXISTS r2_users (tgid TEXT PRIMARY KEY, joined_at INTEGER, ref_by TEXT, ref_at INTEGER);
  CREATE TABLE IF NOT EXISTS r2_buys (id INTEGER PRIMARY KEY AUTOINCREMENT, tgid TEXT, wallet TEXT, status TEXT, plan REAL, ton REAL, crown REAL, before REAL, created_at INTEGER, bought_at INTEGER, tx TEXT UNIQUE);
  CREATE TABLE IF NOT EXISTS r2_parts (tgid TEXT PRIMARY KEY, wallet TEXT UNIQUE, status TEXT, pos INTEGER, ton REAL DEFAULT 0, crown REAL DEFAULT 0, bonus REAL DEFAULT 0,
    before REAL, baseline REAL, created_at INTEGER, last_at INTEGER, void_reason TEXT, void_at INTEGER, checked_at INTEGER, last_bal REAL,
    r1_ok INTEGER DEFAULT 0, r1_need REAL, r1_at INTEGER, nft INTEGER DEFAULT 0, nft_at INTEGER, final REAL, final_json TEXT);
  CREATE TABLE IF NOT EXISTS r2_tasks (tgid TEXT, key TEXT, done_at INTEGER, how TEXT, PRIMARY KEY (tgid, key));
  CREATE TABLE IF NOT EXISTS r2_visits (tgid TEXT, key TEXT, at INTEGER, PRIMARY KEY (tgid, key));
  CREATE TABLE IF NOT EXISTS r2_claims (tgid TEXT, n INTEGER, amount REAL, status TEXT, claim_at INTEGER, PRIMARY KEY (tgid, n));
  CREATE TABLE IF NOT EXISTS r2_notify (id TEXT PRIMARY KEY, type TEXT, created_at INTEGER, status TEXT, sent_at INTEGER, msg_id INTEGER, detail TEXT);
  `);
  const mget = (k) => (db.prepare('SELECT v FROM meta WHERE k=?').get(k) || {}).v;
  const mset = (k, v) => db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
  if (LIVE && !mget('r2_started_at')) { mset('r2_started_at', now()); log('раунд 2: публичный старт записан'); }
  const allowed = (id) => ALLOW.has('*') || ALLOW.has(String(id));

  // ── курс: CROWN за GRAM из пула (RATE от службы), цена в $ из GeckoTerminal ──
  const USD = { crown: 0, gram: 0, ts: 0 };
  async function refreshUsd() {
    try {
      const r = await fetch('https://api.geckoterminal.com/api/v2/networks/ton/pools/' + (ENV.R2_GT_POOL || 'EQByE9rKDNG3GDrd23Gu0CzxZPVRrQCslYkG1w7smYSLqcGM'), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
      const a = ((await r.json()).data || {}).attributes || {};
      if (+a.base_token_price_usd > 0) { USD.crown = +a.base_token_price_usd; USD.gram = +a.quote_token_price_usd || 0; USD.ts = now(); }
    } catch (e) {}
  }
  refreshUsd(); setInterval(refreshUsd, 5 * 60000);

  // ── правила ──
  const LIVE_ST = "('hold','done')";
  const tierOf = (ton) => C.tiers.filter((t) => ton >= t.from - 1e-9).pop() || C.tiers[0];
  const bought = (tgid) => db.prepare("SELECT plan FROM r2_buys WHERE tgid=? AND status='done'").all(tgid).map((r) => r.plan);
  function pctOf(p) {
    const refs = db.prepare(`SELECT COUNT(*) c FROM r2_users u JOIN r2_parts p ON p.tgid=u.tgid WHERE u.ref_by=? AND p.status IN ${LIVE_ST}`).get(p.tgid).c;
    const tasks = db.prepare('SELECT COUNT(*) c FROM r2_tasks WHERE tgid=?').get(p.tgid).c;
    const it = { r1: p.r1_ok ? C.pctR1 : 0, first: p.pos && p.pos <= C.firstN ? C.pctFirst : 0, nft: p.nft ? C.pctNft : 0, refs: Math.min(C.pctRefMax, refs * C.pctRef), tasks: tasks * C.pctTask };
    return { ...it, refsN: refs, tasksN: tasks, total: it.r1 + it.first + it.nft + it.refs + it.tasks };
  }
  const r2 = (x) => Math.floor(x * 100) / 100;
  const totalOf = (p) => (p.final != null ? p.final : r2(p.bonus * (1 + pctOf(p).total / 100)));
  const poolUsed = () => db.prepare(`SELECT * FROM r2_parts WHERE status IN ${LIVE_ST}`).all().reduce((a, p) => a + totalOf(p), 0);
  const lastBuyAt = () => db.prepare("SELECT MAX(bought_at) m FROM r2_buys WHERE status='done'").get().m || 0;
  const startedAt = () => +(mget('r2_started_at') || 0);
  function ended() {
    const at = +(mget('r2_ended_at') || 0); if (at) return { at, reason: mget('r2_ended_reason') || 'idle' };
    if (!LIVE) return null;   // закрытый тест под флагом не завершается
    const from = Math.max(lastBuyAt(), startedAt());
    const reason = from && now() - from > C.idleDays * 86400000 ? 'idle' : C.pool - poolUsed() < 1 ? 'pool' : '';
    return reason ? finish(reason) : null;
  }
  // завершение необратимо: фиксируем итог каждого участника (проценты на момент завершения), даты частей считаются от него
  function finish(reason, at) {
    at = at || now();
    db.transaction(() => {
      mset('r2_ended_at', at); mset('r2_ended_reason', reason);
      for (const p of db.prepare("SELECT * FROM r2_parts WHERE status='hold'").all()) { const pc = pctOf(p); db.prepare('UPDATE r2_parts SET final=?, final_json=?, checked_at=NULL WHERE tgid=?').run(r2(p.bonus * (1 + pc.total / 100)), JSON.stringify(pc), p.tgid); }
      db.prepare("DELETE FROM r2_buys WHERE status IN ('pending','quiet')").run();
    })();
    log('раунд 2 завершён:', reason);
    tg('sendMessage', { chat_id: ownerTg, text: 'CROWN Airdrop, раунд 2 завершён. Причина: ' + (reason === 'pool' ? 'пул разобран' : C.idleDays + ' суток без покупок') + '. Части бонуса откроются ' + C.unlock.map((d) => fmtDate(at + d * 86400000)).join(', ') + '.' });
    return { at, reason };
  }
  const unlockAt = (ev, n) => (ev ? ev.at + C.unlock[n - 1] * 86400000 : 0);
  function tranches(p, ev) {
    const fin = p.final != null ? p.final : totalOf(p), base = r2(fin / C.unlock.length);
    return C.unlock.map((d, i) => {
      const n = i + 1, amount = n < C.unlock.length ? base : r2(fin - base * (C.unlock.length - 1));
      const c = db.prepare('SELECT * FROM r2_claims WHERE tgid=? AND n=?').get(p.tgid, n);
      const at = unlockAt(ev, n);
      const st = c ? c.status : p.status === 'void' ? 'void' : ev && now() >= at ? 'ready' : 'wait';
      return { n, days: d, at, amount: c ? c.amount : amount, status: st, payout: c ? PAY.forUser(`r2:${p.tgid}:${n}`) : null };
    });
  }
  const fmtDate = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 16).replace(/^(\d+)-(\d+)-(\d+)T/, '$3.$2 ');   // МСК

  // ── проверки по блокчейну ──
  async function findBuy(wallet, since, plan) {   // как в раунде 1: обмен с выходом в CROWN с этого кошелька после since
    const d = await tonapi(`/v2/accounts/${encodeURIComponent(wallet)}/events?limit=20`);
    if (!d || !d.events) return null;
    const me = Address.parse(wallet).toRawString();
    for (const e of d.events) {
      if (e.in_progress || (e.timestamp || 0) * 1000 < since - 60000) continue;
      if (db.prepare('SELECT 1 FROM r2_buys WHERE tx=?').get(e.event_id) || db.prepare('SELECT 1 FROM buys WHERE tx=?').get(e.event_id)) continue;
      let crown = 0, ton = 0;
      for (const a of e.actions || []) {
        if (a.status !== 'ok') continue;
        if (a.type === 'JettonSwap' && a.JettonSwap) { const s = a.JettonSwap; if (String(((s.jetton_master_out || {}).address) || '').toLowerCase() === JRAW && String(((s.user_wallet || {}).address) || '').toLowerCase() === me) { crown += Number(s.amount_out || 0) / 1e9; ton += Number(s.ton_in || 0) / 1e9; } }
        else if (a.type === 'JettonTransfer' && a.JettonTransfer) { const j = a.JettonTransfer; if (String(((j.jetton || {}).address) || '').toLowerCase() === JRAW && String(((j.recipient || {}).address) || '').toLowerCase() === me && (j.sender || {}).is_wallet === false) crown = Math.max(crown, Number(j.amount || 0) / 1e9); }
        else if (a.type === 'TonTransfer' && a.TonTransfer) { const t = a.TonTransfer; if (String(((t.sender || {}).address) || '').toLowerCase() === me) ton = Math.max(ton, Number(t.amount || 0) / 1e9); }
      }
      if (crown > 0 && ton >= plan * 0.9) return { crown, ton, tx: e.event_id, at: (e.timestamp || 0) * 1000 };
    }
    return null;
  }
  // держатель раунда 1 без продаж: на кошельке раунда 1 не меньше, чем он получил в раунде 1 (куплено + выплаченный бонус).
  // Если кошелёк тот же, что в раунде 2, купленное в раунде 2 из баланса вычитаем, чтобы новая покупка не «прикрыла» продажу.
  async function r1Check(tgid, p2) {
    const p1 = db.prepare('SELECT * FROM parts WHERE tgid=?').get(tgid);
    if (!p1 || p1.status === 'void') return { ok: 0, need: 0 };
    const po = db.prepare("SELECT amount FROM payouts WHERE tgid=? AND status='paid'").get(tgid);
    const need = r2(p1.crown + (po ? po.amount : 0));
    const bal = await crownBalance(p1.wallet); if (bal === null) return null;
    const same = p2 && p2.wallet === p1.wallet ? p2.crown : 0;
    return { ok: bal - same >= need - 0.01 ? 1 : 0, need, bal };
  }
  async function nftCheck(wallet) {   // Genesis NFT: сначала общий счётчик MemberRewards (как у игр), запасной путь tonapi
    try {
      const r = await fetch('https://nft.memberrewards.pro/api/nft/holdings/all?owner=' + encodeURIComponent(wallet), { signal: AbortSignal.timeout(9000) });
      const d = await r.json(); if (d && d.genesis && d.genesis.ok) return (d.genesis.count | 0) > 0 ? 1 : 0;
    } catch (e) {}
    const j = await tonapi(`/v2/accounts/${encodeURIComponent(wallet)}/nfts?collection=${GENESIS}&limit=1`);
    if (!j) return null; if (j._404) return 0;
    return (j.nft_items || []).length > 0 ? 1 : 0;
  }
  const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 15000 }, (er, out) => res(er ? null : String(out).trim())));
  async function landsSeen(tgid) {   // «Новые Земли»: файл профиля игрока на 136 обновляется при входе в игру
    const id = String(tgid); if (!/^\d{4,15}$/.test(id)) return null;
    const out = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', 'root@<SERVER_IP>', `stat -c %Y /root/projects/crownlands-world/mp-data/profiles/${id}.json 2>/dev/null || echo 0`]);
    return out === null ? null : (+out || 0) * 1000;
  }

  // ── наблюдатель ──
  let busy = false;
  async function watch() {
    if (busy) return; busy = true;
    try {
      const ev = ended();
      for (const b of db.prepare("SELECT * FROM r2_buys WHERE status IN ('pending','quiet')").all()) {
        if (now() - b.created_at > C.waitMin * 60000) { db.prepare("DELETE FROM r2_buys WHERE id=? AND status IN ('pending','quiet')").run(b.id); log('раунд 2: счёт не оплачен, снят', b.tgid); continue; }
        const f = await findBuy(b.wallet, b.created_at, b.plan); await sleep(1200);
        if (!f) continue;
        let p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(b.tgid);
        if (p && p.status !== 'hold') { db.prepare('DELETE FROM r2_buys WHERE id=?').run(b.id); continue; }
        const isNew = !p;
        db.transaction(() => {
          db.prepare("UPDATE r2_buys SET status='done', ton=?, crown=?, bought_at=?, tx=? WHERE id=?").run(f.ton, f.crown, f.at || now(), f.tx, b.id);
          // планка: баланс на момент первой покупки раунда 2 (до неё) + всё купленное в раунде 2; уже лежавшее на кошельке в бонус не идёт
          if (isNew) { const pos = db.prepare('SELECT COUNT(*) c FROM r2_parts').get().c + 1; db.prepare("INSERT INTO r2_parts(tgid, wallet, status, pos, before, created_at) VALUES(?,?,'hold',?,?,?)").run(b.tgid, b.wallet, pos, b.before, now()); }
          const cur = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(b.tgid);
          const sum = db.prepare("SELECT COALESCE(SUM(plan),0) ton, COALESCE(SUM(crown),0) crown FROM r2_buys WHERE tgid=? AND status='done'").get(b.tgid);
          const k = 1 + pctOf(cur).total / 100, left = Math.max(0, C.pool - poolUsed() + totalOf(cur));
          const bonus = Math.max(cur.bonus, Math.min(r2(sum.crown * tierOf(sum.ton).mult), r2(left / k)));
          db.prepare('UPDATE r2_parts SET ton=?, crown=?, bonus=?, baseline=?, last_at=?, checked_at=? WHERE tgid=?').run(sum.ton, sum.crown, bonus, r2(cur.before + sum.crown), f.at || now(), now(), b.tgid);
        })();
        p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(b.tgid);
        if (isNew) { await checkExtras(p, true); p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(b.tgid); }
        log('раунд 2: покупка', b.tgid, f.crown, 'CROWN за', f.ton, 'GRAM | всего', p.ton, 'GRAM, бонус', p.bonus, '| место', p.pos, '| планка', p.baseline);
        tg('sendMessage', { chat_id: ownerTg, text: `CROWN Airdrop, раунд 2: покупка засчитана\nигрок ${b.tgid}, куплено ${f.crown.toFixed(2)} CROWN за ${f.ton} GRAM\nвсего ${p.ton} GRAM, бонус ${p.bonus} CROWN (+${pctOf(p).total}%), место ${p.pos}\nпланка баланса ${p.baseline} CROWN` });
      }
      // баланс не ниже планки, пока не забраны все части; до завершения раз в 30 мин пересчитываем «держатель раунда 1» и Genesis
      for (const p of db.prepare("SELECT * FROM r2_parts WHERE status='hold' AND (checked_at IS NULL OR checked_at<?)").all(now() - 10 * 60000)) {
        const bal = await crownBalance(p.wallet); await sleep(1200);
        if (bal === null) continue;
        if (bal < p.baseline - 0.01) { voidPart(p, bal); continue; }
        db.prepare('UPDATE r2_parts SET checked_at=?, last_bal=? WHERE tgid=?').run(now(), bal, p.tgid);
        if (!ev && (!p.r1_at || now() - p.r1_at > 30 * 60000)) await checkExtras(p, false);
      }
    } catch (e) { log('раунд 2, наблюдатель:', e.message); } finally { busy = false; }
  }
  function voidPart(p, bal) {
    db.prepare("UPDATE r2_parts SET status='void', void_reason='balance', void_at=?, checked_at=?, last_bal=? WHERE tgid=? AND status='hold'").run(now(), now(), bal, p.tgid);
    log('раунд 2: выбыл (баланс ниже планки)', p.tgid, bal, '<', p.baseline);
    tg('sendMessage', { chat_id: ownerTg, text: `CROWN Airdrop, раунд 2: игрок ${p.tgid} выбыл, баланс ${bal} CROWN ниже планки ${p.baseline}. Незабранные части бонуса аннулированы.` });
  }
  async function checkExtras(p, first) {
    const r = await r1Check(p.tgid, p); await sleep(800);
    const n = await nftCheck(p.wallet);
    const f = { r1_at: now() };
    if (r) { f.r1_ok = r.ok; f.r1_need = r.need; }
    if (n !== null) { f.nft = n; f.nft_at = now(); }
    const k = Object.keys(f); db.prepare(`UPDATE r2_parts SET ${k.map((x) => x + '=?').join(',')} WHERE tgid=?`).run(...k.map((x) => f[x]), p.tgid);
    if (first) log('раунд 2: доп. бонусы', p.tgid, JSON.stringify(f));
  }
  setInterval(() => watch(), 20000);

  // ── состояние для страницы ──
  function maskName(u) { const s = String((u && (u.username || u.first_name)) || 'player'); const m = [...s]; return (u && u.username ? '@' : '') + m.slice(0, 2).join('') + '***' + (m.length > 3 ? m[m.length - 1] : ''); }
  function joinUser(tgid) { db.prepare('INSERT OR IGNORE INTO r2_users(tgid, joined_at) VALUES(?,?)').run(tgid, now()); return db.prepare('SELECT * FROM r2_users WHERE tgid=?').get(tgid); }
  // друг: ссылка раунда 2 (r2_<id>) или старая ссылка h<id>; засчитываем только тем, кто ещё не участвует в раунде 2
  function setRef(tgid, ref) {
    if (!ref || String(ref) === String(tgid)) return;
    joinUser(tgid);
    if (db.prepare('SELECT 1 FROM r2_parts WHERE tgid=?').get(tgid)) return;
    db.prepare('UPDATE r2_users SET ref_by=?, ref_at=? WHERE tgid=? AND ref_by IS NULL').run(String(ref), now(), tgid);
  }
  // ── превью прибавок до первой покупки (только отображение): r1 по кошельку раунда 1, Genesis по подключённому кошельку; кэш 10 мин ──
  const PV_R1 = new Map(), PV_NFT = new Map(), PV_TTL = 10 * 60000, PV_FAIL = 60000;
  const tail = (w) => { try { return Address.parse(String(w)).toString({ bounceable: false }).slice(-4); } catch (e) { return ''; } };
  async function previewFor(tgid, wantWallet) {
    try {
      if (db.prepare('SELECT 1 FROM r2_parts WHERE tgid=?').get(tgid)) return null;
      let wallet = ''; try { wallet = Address.parse(String(wantWallet || '')).toString({ bounceable: false }); } catch (e) {}
      if (!wallet) { const u = db.prepare('SELECT wallet FROM users WHERE tgid=?').get(tgid); try { wallet = u && u.wallet ? Address.parse(String(u.wallet)).toString({ bounceable: false }) : ''; } catch (e) {} }
      const p1 = db.prepare('SELECT wallet FROM parts WHERE tgid=?').get(tgid);
      let a = PV_R1.get(tgid);
      if (!a || now() - a.ts > (a.v ? PV_TTL : PV_FAIL)) { let v = null; try { v = await r1Check(tgid, null); } catch (e) {} a = { v, ts: now() }; PV_R1.set(tgid, a); }
      let n = null;
      if (wallet) {
        let c = PV_NFT.get(wallet);
        if (!c || now() - c.ts > (c.v !== null ? PV_TTL : PV_FAIL)) { let v = null; try { v = await nftCheck(wallet); } catch (e) {} c = { v, ts: now() }; PV_NFT.set(wallet, c); if (PV_NFT.size > 3000) PV_NFT.clear(); }
        n = c.v;
      }
      const r = a.v;
      return { r1_ok: r ? r.ok : null, r1_need: r ? r.need : 0, r1_bal: r && r.bal != null ? r2(r.bal) : null, r1_has: !!(r && r.need > 0), r1_tail: p1 ? tail(p1.wallet) : '', nft: n, wallet_tail: wallet ? tail(wallet) : '' };
    } catch (e) { return null; }
  }
  function state(user, pv) {
    const tgid = user.tgid, ru = joinUser(tgid), ev = ended();
    const p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(tgid) || null;
    const pend = db.prepare("SELECT plan, created_at FROM r2_buys WHERE tgid=? AND status='pending'").get(tgid) || null;
    const used = poolUsed(), holders = db.prepare(`SELECT COUNT(*) c FROM r2_parts WHERE status IN ${LIVE_ST}`).get().c;
    const got = bought(tgid), have = p ? p.ton : 0, haveC = p ? p.crown : 0, haveB = p ? p.bonus : 0;
    const pc = p ? (p.final_json ? JSON.parse(p.final_json) : pctOf(p)) : pctOf({ tgid, pos: holders + 1, r1_ok: pv && pv.r1_ok ? 1 : 0, nft: pv && pv.nft ? 1 : 0 });
    const done = db.prepare('SELECT key FROM r2_tasks WHERE tgid=?').all(tgid).map((r) => r.key);
    const vis = db.prepare('SELECT key FROM r2_visits WHERE tgid=?').all(tgid).map((r) => r.key);
    const p1 = db.prepare('SELECT status, crown, bonus FROM parts WHERE tgid=?').get(tgid);
    const vol = db.prepare("SELECT COALESCE(SUM(plan),0) s FROM r2_buys WHERE status='done'").get().s;
    return {
      ok: true, round: 2, live: LIVE, rules: C, rate: RATE.v, usd: { crown: USD.crown, gram: USD.gram },
      open: !ev, event: { ended: !!ev, reason: ev ? ev.reason : '', at: ev ? ev.at : 0, idle_at: LIVE ? Math.max(lastBuyAt(), startedAt()) + C.idleDays * 86400000 : 0, unlock: ev ? C.unlock.map((d) => ev.at + d * 86400000) : [] },
      pool: { total: C.pool, used: Math.round(used), left: Math.max(0, Math.round(C.pool - used)), holders, volume: vol },
      feed: db.prepare("SELECT b.id, b.tgid, b.plan, b.crown, b.bought_at, u.username, u.first_name FROM r2_buys b LEFT JOIN users u ON u.tgid=b.tgid WHERE b.status='done' ORDER BY b.bought_at DESC, b.id DESC LIMIT 20").all().map((r) => ({ id: r.id, name: maskName(r), me: r.tgid === tgid, ton: r.plan, crown: Math.floor(r.crown), at: r.bought_at })),
      bought: got,
      options: C.amounts.filter((a) => !got.includes(a)).map((a) => { const t = tierOf(have + a), est = RATE.v ? Math.floor(a * RATE.v) : 0; return { ton: a, est, mult: t.mult, gain: est ? Math.max(0, Math.floor((haveC + est) * t.mult) - Math.floor(haveB)) : 0 }; }),
      pending: pend && { plan: pend.plan, expires_at: pend.created_at + C.waitMin * 60000 },
      pct: pc, preview: p ? null : (pv || null),
      part: p && { status: p.status, wallet: p.wallet, ton: p.ton, crown: p.crown, bonus: p.bonus, mult: tierOf(p.ton).mult, total: totalOf(p), before: p.before, baseline: p.baseline, pos: p.pos, last_bal: p.last_bal, void_reason: p.void_reason, r1_ok: !!p.r1_ok, r1_need: p.r1_need, nft: !!p.nft, final: p.final, tranches: tranches(p, ev) },
      r1: p1 ? { status: p1.status, crown: p1.crown, bonus: p1.bonus } : null,
      friends: { invited: db.prepare('SELECT COUNT(*) c FROM r2_users WHERE ref_by=?').get(tgid).c, bought: pc.refsN || 0 },
      tasks: TASKS.map((t) => ({ key: t.key, kind: t.kind, name: t.name, url: t.url, done: done.includes(t.key), visited: vis.includes(t.key) })),
      me: { id: tgid, link: `https://t.me/${botName}?start=r2_${tgid}`, joined_at: ru.joined_at },
    };
  }

  // ── API раунда 2 ──
  const claiming = new Set();
  async function api(name, j, user) {
    const tgid = user.tgid;
    if (name === 'state') { watch(); return state(user, await previewFor(tgid, j && j.wallet)); }
    if (name === 'buy') {
      let wallet; try { wallet = Address.parse(String(j.wallet || '')).toString({ bounceable: false }); } catch (e) { return { ok: false, error: 'bad_wallet' }; }
      const amount = Number(j.ton);
      if (!C.amounts.includes(amount)) return { ok: false, error: 'bad_amount' };
      if (ended()) return { ok: false, error: 'ended' };
      if (C.pool - poolUsed() < 1) return { ok: false, error: 'pool_empty' };
      const p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(tgid);
      if (p && p.status !== 'hold') return { ok: false, error: p.status === 'void' ? 'void' : 'already' };
      if (p && p.wallet !== wallet) return { ok: false, error: 'other_wallet' };
      if (db.prepare('SELECT 1 FROM r2_parts WHERE wallet=? AND tgid<>?').get(wallet, tgid)) return { ok: false, error: 'wallet_used' };
      if (bought(tgid).includes(amount)) return { ok: false, error: 'cap' };
      const before = await crownBalance(wallet); if (before === null) return { ok: false, error: 'chain' };
      let sw; try { sw = await buildSwap(wallet, amount); } catch (e) { log('раунд 2, обмен:', e.message); return { ok: false, error: 'swap' }; }
      db.prepare("DELETE FROM r2_buys WHERE tgid=? AND status IN ('pending','quiet')").run(tgid);
      db.prepare("INSERT INTO r2_buys(tgid, wallet, status, plan, before, created_at) VALUES(?,?,'pending',?,?,?)").run(tgid, wallet, amount, before, now());
      return { ok: true, expected: sw.expected, send: sw.send, tx: { validUntil: Math.floor(now() / 1000) + 600, messages: sw.messages } };
    }
    if (name === 'cancel') { db.prepare("UPDATE r2_buys SET status='quiet' WHERE tgid=? AND status='pending'").run(tgid); return { ok: true }; }
    if (name === 'visit') {   // переход по ссылке соцсети: честная отметка, подписку проверить нельзя
      const t = TASKS.find((x) => x.key === j.key && x.kind === 'visit'); if (!t) return { ok: false, error: 'bad_task' };
      db.prepare('INSERT OR IGNORE INTO r2_visits(tgid, key, at) VALUES(?,?,?)').run(tgid, t.key, now()); return { ok: true };
    }
    if (name === 'task') {
      const t = TASKS.find((x) => x.key === j.key); if (!t) return { ok: false, error: 'bad_task' };
      const joined = joinUser(tgid).joined_at; let how = '';
      if (t.kind === 'visit') {
        const v = db.prepare('SELECT at FROM r2_visits WHERE tgid=? AND key=?').get(tgid, t.key);
        if (!v) return { ok: false, error: 'not_visited' };
        if (now() - v.at < 10000) return { ok: false, error: 'too_fast' };
        how = 'переход по ссылке';
      } else if (t.kind === 'chat') {
        const r = await tg('getChatMember', { chat_id: CHAT, user_id: +tgid });
        if (!r.ok) return { ok: false, error: 'cant_check' };
        if (!['member', 'administrator', 'creator', 'restricted'].includes((r.result || {}).status)) return { ok: false, error: 'not_done' };
        how = 'бот проверил участие в чате';
      } else if (t.kind === 'lands') {
        const at = await landsSeen(tgid); if (at === null) return { ok: false, error: 'cant_check' };
        if (!(at > joined)) return { ok: false, error: 'not_done', hint: at ? 'old' : 'no_player' };
        how = 'вход в игру после вступления';
      } else if (t.kind === 'miner') {
        const r = await lastCollect('miner', tgid); if (!r) return { ok: false, error: 'cant_check' };
        if (!(r.at > joined) || !r.did) return { ok: false, error: 'not_done', hint: !r.at ? 'no_player' : 'old' };
        how = 'сбор добычи после вступления';
      }
      db.prepare('INSERT OR IGNORE INTO r2_tasks(tgid, key, done_at, how) VALUES(?,?,?,?)').run(tgid, t.key, now(), how);
      return { ok: true };
    }
    if (name === 'claim') {
      const n = +j.n; if (!(n >= 1 && n <= C.unlock.length)) return { ok: false, error: 'bad_part' };
      const key = `r2:${tgid}:${n}`;
      const had = db.prepare('SELECT * FROM r2_claims WHERE tgid=? AND n=?').get(tgid, n);
      if (had) { const po = PAY.forUser(key); return { ok: true, again: true, total: had.amount, auto: !!po, payout: po }; }
      const ev = ended(); const p = db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(tgid);
      if (!p || !ev) return { ok: false, error: 'not_ready' };
      if (p.status === 'void') return { ok: false, error: 'void' };
      if (now() < unlockAt(ev, n)) return { ok: false, error: 'not_ready' };
      if (claiming.has(tgid)) return { ok: false, error: 'busy' };
      claiming.add(tgid);
      try {
        const bal = await crownBalance(p.wallet); if (bal === null) return { ok: false, error: 'chain' };
        if (bal < p.baseline - 0.01) { voidPart(p, bal); return { ok: false, error: 'void' }; }
        const tr = tranches(db.prepare('SELECT * FROM r2_parts WHERE tgid=?').get(tgid), ev).find((x) => x.n === n);
        const ins = db.prepare("INSERT OR IGNORE INTO r2_claims(tgid, n, amount, status, claim_at) VALUES(?,?,?,'claim',?)").run(tgid, n, tr.amount, now());
        if (!ins.changes) { const po = PAY.forUser(key); return { ok: true, again: true, total: tr.amount, auto: !!po, payout: po }; }
        if (db.prepare("SELECT COUNT(*) c FROM r2_claims WHERE tgid=?").get(tgid).c >= C.unlock.length) db.prepare("UPDATE r2_parts SET status='done' WHERE tgid=?").run(tgid);
        const pc = p.final_json ? JSON.parse(p.final_json) : pctOf(p);
        if (PAY.AUTO) { PAY.enqueue({ tgid: key, wallet: p.wallet, amount: tr.amount, bonus: r2(p.bonus / C.unlock.length), refs: pc.refs, tasks: pc.tasks }); return { ok: true, total: tr.amount, auto: true, payout: PAY.forUser(key) }; }
        tg('sendMessage', { chat_id: ownerTg, text: `CROWN Airdrop, раунд 2: запрошена часть ${n} бонуса\nигрок ${tgid}, кошелёк ${p.wallet}\nк выплате ${tr.amount} CROWN. Автовыплата выключена (AUTO_PAY), выплата ручная.` });
        return { ok: true, total: tr.amount };
      } finally { claiming.delete(tgid); }
    }
    return { ok: false, error: 'not_found' };
  }

  // ── хуки очереди выплат для заявок раунда 2 ──
  const ext = {
    match: (k) => /^r2:\d{4,15}:\d$/.test(k),
    check: (row) => { const [, tgid, n] = row.tgid.split(':'); const c = db.prepare('SELECT status FROM r2_claims WHERE tgid=? AND n=?').get(tgid, +n); return c && c.status === 'claim' ? null : 'часть раунда 2 не в статусе claim: ' + (c && c.status); },
    paid: (row) => { const [, tgid, n] = row.tgid.split(':'); db.prepare("UPDATE r2_claims SET status='paid' WHERE tgid=? AND n=?").run(tgid, +n); },
    userOf: (key) => String(key).split(':')[1],
    partOf: (key) => +String(key).split(':')[2],
  };

  // ── отбивки в чат Crownville ──
  // события: старт; каждые 25 участников; разобрано 25/50/75/100% пула; каждые 100 GRAM покупок; завершение с датами частей.
  // Не чаще 1 в 2 ч, тихие часы 01–08 МСК, общий лимит 4 поста в сутки вместе с демоном чата (crown-chat на 136, таблица posts)
  // и уведомлениями crown-notify: перед отправкой читаем журнал демона, после отправки дописываем туда свой пост (kind r2-airdrop).
  const IMG = path.join(DIR, 'data', 'r2img');
  const NB = ' ';
  const n0 = (x) => Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, NB);
  const usdS = (crown) => (USD.crown ? ' (около $' + n0(crown * USD.crown) + ')' : '');
  const plural = (n, a, b, c) => { const x = Math.abs(n) % 100, y = x % 10; return x > 10 && x < 20 ? c : y > 1 && y < 5 ? b : y === 1 ? a : c; };
  const FOOT = `\n\n🎁 <a href="https://t.me/${botName}?start=chat">Участвовать в аирдропе</a>\n📢 <a href="https://t.me/hificrownville">Канал</a>  |  💬 <a href="https://t.me/chathificrownville">Чат</a>`;
  function snap() {
    const holders = db.prepare('SELECT COUNT(*) c FROM r2_parts').get().c, used = poolUsed();
    const vol = db.prepare("SELECT COALESCE(SUM(plan),0) s FROM r2_buys WHERE status='done'").get().s;
    return { holders, used, left: Math.max(0, C.pool - used), pct: Math.min(100, used / C.pool * 100), vol, ev: ended() };
  }
  function caption(type, v, s) {
    s = s || snap();
    const orJoin = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' или ' + a[a.length - 1] : a.join(''));
    const mult = orJoin(C.tiers.map((t) => '×' + String(1 + t.mult).replace('.', ',')));
    if (type === 'start') return `👑 <b>CROWN Holders Airdrop: второй раунд открыт</b>\n\nПул бонусов <b>${n0(C.pool)}${NB}CROWN</b>${usdS(C.pool)}.\nКупите CROWN на ${orJoin(C.amounts.map(String))} GRAM прямо в боте, держите и получите ${mult} по токенам.\n\n➕ Сверху к бонусу: держателям первого раунда без продаж +${C.pctR1}%, первым ${C.firstN} участникам +${C.pctFirst}%, владельцам Genesis NFT +${C.pctNft}%, за друзей до +${C.pctRefMax}%, за задания по +${C.pctTask}%.` + FOOT;
    if (type === 'parts') return `👥 <b>Во втором раунде уже ${v}${NB}${plural(v, 'участник', 'участника', 'участников')}</b>\n\nВ пуле осталось <b>${n0(s.left)}${NB}CROWN</b>${usdS(s.left)}. Первым ${C.firstN} участникам +${C.pctFirst}% к бонусу.` + FOOT;
    if (type === 'pool') return `⏳ <b>Разобрано ${v}% пула второго раунда</b>\n\nОсталось <b>${n0(s.left)}${NB}CROWN</b> из ${n0(C.pool)}. Аирдроп закончится, когда пул разберут или ${C.idleDays} дня подряд не будет покупок.` + FOOT;
    if (type === 'vol') return `💰 <b>Участники купили CROWN на ${v}${NB}GRAM</b>\n\nЭто покупки второго раунда аирдропа, все токены на кошельках участников. В пуле осталось <b>${n0(s.left)}${NB}CROWN</b>.` + FOOT;
    if (type === 'end') {
      const at = (s.ev && s.ev.at) || now(), d = C.unlock.map((x) => `<b>${fmtDate(at + x * 86400000).slice(0, 5)}</b>`);
      return `🏁 <b>Второй раунд CROWN Holders Airdrop завершён</b>\n\nУчастников: <b>${s.holders}</b>, бонусов начислено <b>${n0(s.used)}${NB}CROWN</b>.\nБонус открывается тремя частями: ${d[0]}, ${d[1]} и ${d[2]}. Каждую часть забираете кнопкой в боте.\nУсловие одно: не продавать купленное до последней части.` + `\n\n🎁 <a href="https://t.me/${botName}">Открыть бот аирдропа</a>\n📢 <a href="https://t.me/hificrownville">Канал</a>  |  💬 <a href="https://t.me/chathificrownville">Чат</a>`;
    }
    return '';
  }
  function scanEvents() {
    if (!LIVE || !startedAt()) return;
    const s = snap(), add = (id, type, detail) => db.prepare("INSERT OR IGNORE INTO r2_notify(id, type, created_at, status, detail) VALUES(?,?,?,'pending',?)").run(id, type, now(), String(detail));
    add('start', 'start', '');
    for (let k = 25; k <= s.holders; k += 25) add('parts:' + k, 'parts', k);
    for (const q of [25, 50, 75, 100]) if (s.pct >= q) add('pool:' + q, 'pool', q);
    for (let k = 100; k <= s.vol; k += 100) add('vol:' + k, 'vol', k);
    if (s.ev) add('end', 'end', '');
    // из нескольких ждущих одного типа остаётся самое свежее; «пул 100%» заменяется завершением
    for (const t of ['parts', 'pool', 'vol']) { const rows = db.prepare("SELECT id FROM r2_notify WHERE type=? AND status='pending' ORDER BY CAST(detail AS REAL) DESC").all(t); for (const r of rows.slice(1)) db.prepare("UPDATE r2_notify SET status='merged' WHERE id=?").run(r.id); }
    if (s.ev) db.prepare("UPDATE r2_notify SET status='merged' WHERE type IN ('start','pool','parts','vol') AND status='pending'").run();
  }
  const CN = (() => { const o = {}; try { for (const l of fs.readFileSync('/root/.secrets/crown-notify.env', 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } } catch (e) {} return o; })();
  const CHAT_ID = ENV.R2_CHAT_ID || CN.CN_CROWNVILLE_CHAT || '-1002196179399';
  const CHAT_DB = '/root/projects/crown-chat/data/chat.db';
  const STATS_BOT = (CN.CN_STATS_TOKEN || '').split(':')[0];
  async function budget() {   // сколько постов в чате сегодня (МСК) и когда был последний, по журналу демона crown-chat на 136
    const d0 = Math.floor((Date.now() + 3 * 3600000) / 86400000) * 86400 - 3 * 3600;
    const like = "(text like '%ожжено%' or text like '%Genesis%' or text like '%Crown Miner%')";
    const q = `select (select count(*) from posts where ts>=${d0} and kind not in ('rating','pinned','address')) + (select count(*) from msgs where uid=${+STATS_BOT || 0} and ts>=${d0} and ${like}), max(coalesce((select max(ts) from posts where kind not like 'dry-%'),0), coalesce((select max(ts) from msgs where uid=${+STATS_BOT || 0} and ${like}),0))`;
    const out = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', 'root@<SERVER_IP>', `sqlite3 -separator '|' ${CHAT_DB} "${q}"`]);
    if (!out) return null; const [cnt, last] = out.split('|').map(Number); return { today: cnt || 0, last: last || 0 };
  }
  async function sendPhoto(token, chat, type, text) {
    const files = fs.existsSync(IMG) ? fs.readdirSync(IMG).filter((f) => f.startsWith(type + '-') && /\.jpe?g$/.test(f)).sort() : [];
    const rot = +(mget('r2_rot_' + type) || 0); mset('r2_rot_' + type, rot + 1);
    const img = files.length ? path.join(IMG, files[rot % files.length]) : null;
    let r = null;
    try {
      if (img) { const fd = new FormData(); fd.append('chat_id', chat); fd.append('caption', text); fd.append('parse_mode', 'HTML'); fd.append('photo', new Blob([fs.readFileSync(img)], { type: 'image/jpeg' }), path.basename(img)); r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: fd, signal: AbortSignal.timeout(45000) }).then((x) => x.json()); }
      if (!r || !r.ok) r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }), signal: AbortSignal.timeout(30000) }).then((x) => x.json());
    } catch (e) { return { ok: false, why: e.message }; }
    return r.ok ? { ok: true, id: r.result.message_id } : { ok: false, why: String(r.description || '').slice(0, 120) };
  }
  const BOT_TOKEN = botToken || '';
  // черновик владельцу в личку через бот аирдропа (под флагом и по команде /r2test)
  async function draft(type, v, note) {
    const text = (note ? note + '\n\n' : '') + caption(type, v);
    return sendPhoto(BOT_TOKEN, ownerTg, type, text);
  }
  let nbusy = false;
  async function notifyTick() {
    if (nbusy || !LIVE) return; nbusy = true;
    try {
      scanEvents();
      const pr = { end: 0, start: 1, pool: 2, parts: 3, vol: 4 };
      const pend = db.prepare("SELECT * FROM r2_notify WHERE status='pending'").all().sort((a, b) => pr[a.type] - pr[b.type] || a.created_at - b.created_at);
      if (!pend.length) return;
      const h = new Date(Date.now() + 3 * 3600000).getUTCHours(); if (h >= 1 && h < 8) return;   // тихие часы МСК
      const b = await budget(); if (!b) return;
      if (Date.now() / 1000 - b.last < 7200 || b.today >= 4) return;
      const e = pend[0];
      if (!CN.CN_STATS_TOKEN) return;
      const r = await sendPhoto(CN.CN_STATS_TOKEN, CHAT_ID, e.type, caption(e.type, +e.detail));
      log('раунд 2: отбивка', e.id, JSON.stringify(r));
      if (r.ok) {
        db.prepare("UPDATE r2_notify SET status='sent', sent_at=?, msg_id=? WHERE id=?").run(now(), r.id, e.id);
        await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', 'root@<SERVER_IP>', `sqlite3 ${CHAT_DB} "insert into posts(ts,kind,msg_id) values(${Math.floor(Date.now() / 1000)},'r2-airdrop',${+r.id})"`]);
      }
    } catch (e) { log('раунд 2, отбивки:', e.message); } finally { nbusy = false; }
  }
  setInterval(() => notifyTick(), 5 * 60000);

  return { C, LIVE, allowed, api, state, setRef, joinUser, ext, caption, draft, snap, watch, finish, ended, pctOf, totalOf, tranches, poolUsed, USD, budget, scanEvents, TASKS };
}
