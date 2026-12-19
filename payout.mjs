// Автовыплата бонусов CROWN Holders Airdrop (решение владельца 23.10.2026).
// Участник жмёт «Забрать» → заявка в таблице payouts (одна на участника, ключ tgid) → очередь шлёт CROWN
// с отдельного кошелька пула аирдропа (v4R2, ключ в /root/.secrets/crownhold-pool.json, код отправки как в Crown Miner).
// Отправки строго по одной: seqno вырос + реальный исходящий JettonTransfer в цепочке = выплачено.
// Если seqno вырос, а перевода не видно, — статус 'check', владельцу сообщение, повторно НЕ шлём (защита от двойной выплаты).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { TonClient, WalletContractV4, JettonMaster, internal, toNano, fromNano, Address, beginCell, external, storeMessage } from '@ton/ton';
import { mnemonicToPrivateKey } from '@ton/crypto';

const OP_TRANSFER = 0xf8a7ea5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makePayout({ db, ENV, DIR, JETTON, tg, log, tonapiHdr, ownerTg, onPaid, ext }) {
  // ext (раунд 2, 05.11.2026): заявки с ключом вида 'r2:<tgid>:<часть>' проверяет и закрывает модуль раунда 2; раунд 1 (ключ = tgid) как раньше
  const extOf = (key) => (ext && ext.match(String(key)) ? ext : null);
  const AUTO = /^(1|true|on|yes)$/i.test(String(ENV.AUTO_PAY || ''));
  const DRY = /^(1|true|on|yes)$/i.test(String(ENV.PAY_DRY || ''));          // собрать и подписать, но не отправлять
  const CAP = +(ENV.PAY_CAP || 5000);                                           // крупнее — только с подтверждения владельца
  const ATTACH = ENV.PAY_ATTACH_TON || '0.06';                                  // GRAM к переводу жетона, сдача вернётся
  const MIN_TON = +(ENV.PAY_MIN_TON || 0.1);                                    // меньше на кошельке — ждём пополнения
  const RETRY_MS = +(ENV.PAY_RETRY_MIN || 5) * 60000;
  const COMMENT = ENV.PAY_COMMENT || 'CROWN Holders Airdrop bonus';
  const KEY_FILE = ENV.POOL_WALLET_FILE || '/root/.secrets/crownhold-pool.json';
  const LOG_FILE = path.join(DIR, 'data', 'payouts.log');

  db.exec(`CREATE TABLE IF NOT EXISTS payouts (tgid TEXT PRIMARY KEY, wallet TEXT NOT NULL, amount REAL NOT NULL, bonus REAL, refs INTEGER, tasks INTEGER,
    status TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, attempts INTEGER DEFAULT 0, seqno INTEGER, sent_at INTEGER, tx TEXT, error TEXT, approved_by TEXT, notified INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS payout_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, tgid TEXT, event TEXT, detail TEXT);`);
  const journal = (tgid, event, detail) => {
    const d = typeof detail === 'string' ? detail : JSON.stringify(detail || {});
    db.prepare('INSERT INTO payout_log(at, tgid, event, detail) VALUES(?,?,?,?)').run(Date.now(), tgid || '', event, d);
    try { fs.appendFileSync(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), tgid, event, detail }) + '\n'); } catch (e) {}
    log('выплата', tgid || '', event, d.slice(0, 200));
  };
  const meta = { get: (k) => (db.prepare('SELECT v FROM meta WHERE k=?').get(k) || {}).v, set: (k, v) => db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)) };

  // ── кошелёк пула ──
  let client = null, wallet = null, keyPair = null, jw = null, ready = null;
  async function init() {
    if (ready) return ready;
    ready = (async () => {
      const k = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
      keyPair = await mnemonicToPrivateKey(String(k.mnemonic).split(' '));
      wallet = WalletContractV4.create({ workchain: 0, publicKey: keyPair.publicKey });
      if (wallet.address.toString({ bounceable: false }) !== k.address_uq) throw new Error('адрес из ключа не совпал с файлом');
      client = new TonClient({ endpoint: 'https://toncenter.com/api/v2/jsonRPC', apiKey: k.toncenter_key || '' });
      jw = await client.open(JettonMaster.create(Address.parse(JETTON))).getWalletAddress(wallet.address);
      log('кошелёк пула аирдропа', k.address_uq, '| автовыплата', AUTO ? (DRY ? 'ВКЛ (сухой прогон)' : 'ВКЛ') : 'выкл', '| потолок', CAP);
      return true;
    })().catch((e) => { ready = null; throw e; });
    return ready;
  }
  const address = () => (wallet ? wallet.address.toString({ bounceable: false }) : '');
  async function balances() {
    await init();
    const out = { ton: null, crown: null };
    try { out.ton = Number(fromNano(await client.getBalance(wallet.address))); } catch (e) {}
    try { const r = await fetch(`https://tonapi.io/v2/accounts/${wallet.address.toString()}/jettons/${JETTON}`, { headers: tonapiHdr, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) out.crown = 0; else if (r.ok) out.crown = Number((await r.json()).balance || 0) / 1e9; } catch (e) {}
    return out;
  }
  function transferBody(dest, amount) {
    const comment = beginCell().storeUint(0, 32).storeStringTail(COMMENT).endCell();
    return beginCell().storeUint(OP_TRANSFER, 32).storeUint(BigInt(Date.now()), 64)
      .storeCoins(toNano(amount.toFixed(2))).storeAddress(Address.parse(dest)).storeAddress(wallet.address)
      .storeMaybeRef(null).storeCoins(toNano('0.01')).storeMaybeRef(comment).endCell();
  }
  // Сухой прогон: собрать и подписать внешнее сообщение, ничего не отправлять.
  async function buildSigned(dest, amount) {
    await init();
    const wc = client.open(wallet);
    const seqno = await wc.getSeqno();
    const body = wallet.createTransfer({ seqno, secretKey: keyPair.secretKey, messages: [internal({ to: jw, value: toNano(ATTACH), body: transferBody(dest, amount), bounce: true })] });
    const ext = beginCell().store(storeMessage(external({ to: wallet.address, init: seqno === 0 ? wallet.init : undefined, body }))).endCell();
    return { seqno, from: address(), jettonWallet: jw.toString(), boc: ext.toBoc().toString('base64'), hash: ext.hash().toString('hex') };
  }
  // ищем исходящий перевод CROWN на адрес получателя после sinceTs
  async function findSent(dest, amount, sinceTs) {
    const me = wallet.address.toRawString().toLowerCase(), to = Address.parse(dest).toRawString().toLowerCase(), want = Math.round(amount * 100);
    const r = await fetch(`https://tonapi.io/v2/accounts/${wallet.address.toString()}/jettons/${JETTON}/history?limit=50`, { headers: tonapiHdr, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return undefined;
    for (const e of (await r.json()).events || []) {
      if (e.in_progress || (e.timestamp || 0) + 30 < sinceTs) continue;
      for (const a of e.actions || []) {
        const j = a.JettonTransfer; if (a.type !== 'JettonTransfer' || !j || a.status === 'failed') continue;
        if (String((j.sender || {}).address || '').toLowerCase() !== me || String((j.recipient || {}).address || '').toLowerCase() !== to) continue;
        if (Math.abs(Math.round(Number(j.amount || 0) / 1e7) - want) <= 1 && !db.prepare('SELECT 1 FROM payouts WHERE tx=?').get(e.event_id)) return e.event_id;   // уже засчитанный перевод другой заявки не берём
      }
    }
    return null;
  }

  const upd = (tgid, f) => { const k = Object.keys(f); db.prepare(`UPDATE payouts SET ${k.map((x) => x + '=?').join(',')}, updated_at=? WHERE tgid=?`).run(...k.map((x) => f[x]), Date.now(), tgid); };
  const fmt = (n) => Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 2 });

  // RIGHTS-20261204: Алексей, Олег и Дрон равны — решения/алерты уходят всем троим; подтвердить может любой, первый ответивший.
  const TEAM = ['<ADMIN_TG_ID>', '<ADMIN_TG_ID>', '446223925'];
  const tgTeam = (body) => { for (const id of TEAM) { try { Promise.resolve(tg('sendMessage', Object.assign({}, body, { chat_id: id }))).catch(() => {}); } catch (e) {} } };
  const finLog = (e) => { try { fs.appendFileSync(path.join(path.dirname(LOG_FILE), 'fin-journal.jsonl'), JSON.stringify(Object.assign({ ts: new Date().toISOString(), project: 'crownhold', currency: 'CROWN' }, e)) + '\n'); } catch (_) {} };
  // ── заявка: одна на участника; повторное нажатие возвращает ту же ──
  function enqueue({ tgid, wallet: dest, amount, bonus, refs, tasks }) {
    const st = amount > CAP ? 'approval' : 'queued';
    const r = db.prepare('INSERT OR IGNORE INTO payouts(tgid, wallet, amount, bonus, refs, tasks, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(tgid, Address.parse(dest).toString({ bounceable: false }), amount, bonus, refs, tasks, st, Date.now(), Date.now());
    const row = db.prepare('SELECT * FROM payouts WHERE tgid=?').get(tgid);
    if (r.changes) {
      journal(tgid, 'заявка', { amount, wallet: row.wallet, status: st });
      if (st === 'approval') tgTeam({ text: `Crown Hold: выплата выше потолка ${fmt(CAP)} CROWN ждёт подтверждения (любой из троих: Алексей, Олег, Дрон)\nигрок ${tgid}, кошелёк ${row.wallet}\nсумма ${fmt(amount)} CROWN (покупка ${fmt(bonus)}, друзья ${refs}, задания ${tasks})`,
        reply_markup: { inline_keyboard: [[{ text: 'Выплатить ' + fmt(amount) + ' CROWN', callback_data: 'payok:' + tgid }, { text: 'Отложить', callback_data: 'payno:' + tgid }]] } });
      else kick();
    }
    return row;
  }
  function approve(tgid, by, yes) {
    const row = db.prepare('SELECT * FROM payouts WHERE tgid=?').get(String(tgid));
    if (!row || row.status !== 'approval') return row ? 'уже обработано (' + row.status + (row.approved_by ? ', ' + row.approved_by : '') + ')' : 'нет заявки';
    upd(row.tgid, yes ? { status: 'queued', approved_by: String(by) } : { status: 'held', approved_by: String(by) });
    journal(row.tgid, yes ? 'одобрено (Алексей/Олег/Дрон)' : 'отложено (Алексей/Олег/Дрон)', { by }); if (yes) finLog({ by: String(by), op: 'payout_approved', tgid: row.tgid, amount: row.amount, to: row.wallet });
    if (yes) kick();
    return yes ? 'одобрено, ушло в очередь' : 'отложено';
  }

  // ── очередь: по одной ──
  let busy = false, nextAt = 0, timer = null;
  function kick() { nextAt = 0; setTimeout(() => step().catch(() => {}), 500); }
  async function lowFunds(need, bal) {
    if (meta.get('pay_low_notified') === '1') return;
    meta.set('pay_low_notified', '1');
    journal('', 'мало на кошельке пула', { need, ...bal });
    tgTeam({ text: `Crown Hold: пополните кошелёк пула аирдропа\n${address()}\nна нём ${bal.crown === null ? '?' : fmt(bal.crown)} CROWN и ${bal.ton === null ? '?' : fmt(bal.ton)} GRAM, для ближайшей выплаты нужно ${fmt(need)} CROWN и ${MIN_TON} GRAM на комиссию.\nВыплаты ждут и продолжатся сами после пополнения (проверка раз в ${RETRY_MS / 60000} мин).` });
  }
  async function step() {
    if (!AUTO || busy || Date.now() < nextAt) return;
    busy = true;
    try {
      await init();
      // 1) незавершённая отправка (служба перезапускалась посреди): смотрим цепочку, вслепую не повторяем
      const s = db.prepare("SELECT * FROM payouts WHERE status='sending' ORDER BY updated_at LIMIT 1").get();
      if (s) return await resolveSending(s);
      const row = db.prepare("SELECT * FROM payouts WHERE status='queued' ORDER BY created_at LIMIT 1").get();
      if (!row) return;
      const xh = extOf(row.tgid), why = xh ? xh.check(row) : null;
      if (xh && why) { upd(row.tgid, { status: 'held', error: why }); journal(row.tgid, 'остановлено', why); return; }
      const part = xh ? { status: 'claim' } : db.prepare('SELECT status FROM parts WHERE tgid=?').get(row.tgid);
      if (!part || part.status !== 'claim') { upd(row.tgid, { status: 'held', error: 'участник не в статусе claim: ' + (part && part.status) }); journal(row.tgid, 'остановлено', 'статус участника ' + (part && part.status)); return; }
      if (row.amount > CAP && !row.approved_by) { upd(row.tgid, { status: 'approval' }); return; }
      const bal = await balances();
      if (bal.ton === null || bal.crown === null) { nextAt = Date.now() + 60000; return; }
      if (bal.crown < row.amount || bal.ton < MIN_TON) { await lowFunds(row.amount, bal); nextAt = Date.now() + RETRY_MS; return; }
      if (DRY) { const b = await buildSigned(row.wallet, row.amount); journal(row.tgid, 'сухой прогон: подписано, НЕ отправлено', { seqno: b.seqno, hash: b.hash, amount: row.amount }); nextAt = Date.now() + RETRY_MS; return; }
      // 2) отправка
      const wc = client.open(wallet);
      const seqno = await wc.getSeqno();
      const sinceTs = Math.floor(Date.now() / 1000) - 15;
      upd(row.tgid, { status: 'sending', seqno, sent_at: sinceTs, attempts: (row.attempts || 0) + 1, error: null });
      journal(row.tgid, 'отправка', { amount: row.amount, wallet: row.wallet, seqno }); finLog({ by: row.approved_by || 'auto', op: 'payout_send', tgid: row.tgid, amount: row.amount, to: row.wallet, seqno });
      try { await wc.sendTransfer({ seqno, secretKey: keyPair.secretKey, messages: [internal({ to: jw, value: toNano(ATTACH), body: transferBody(row.wallet, row.amount), bounce: true })] }); }
      catch (e) { journal(row.tgid, 'ошибка отправки', e.message); }
      let ok = false;
      for (let i = 0; i < 36; i++) { await sleep(5000); try { if ((await wc.getSeqno()) > seqno) { ok = true; break; } } catch (e) {} }
      if (!ok) { upd(row.tgid, { status: 'queued', error: 'seqno не вырос' }); journal(row.tgid, 'не ушло (seqno не вырос), вернул в очередь', { seqno }); nextAt = Date.now() + 60000; return; }
      await resolveSending(db.prepare('SELECT * FROM payouts WHERE tgid=?').get(row.tgid));
    } catch (e) { log('выплата: очередь:', e.message); nextAt = Date.now() + 60000; }
    finally { busy = false; }
  }
  async function resolveSending(row) {
    const wc = client.open(wallet);
    for (let i = 0; i < 24; i++) {
      const ev = await findSent(row.wallet, row.amount, row.sent_at || 0).catch(() => undefined);
      if (ev) return markPaid(row, ev);
      await sleep(5000);
    }
    let cur = null; try { cur = await wc.getSeqno(); } catch (e) {}
    if (cur !== null && row.seqno !== null && cur <= row.seqno) { upd(row.tgid, { status: 'queued', error: 'транзакция не ушла' }); journal(row.tgid, 'транзакция не ушла, вернул в очередь', { seqno: row.seqno, cur }); return; }
    upd(row.tgid, { status: 'check', error: 'seqno вырос, перевод CROWN не найден' });
    journal(row.tgid, 'ПРОВЕРИТЬ ВРУЧНУЮ', { seqno: row.seqno, cur });
    tgTeam({ text: `Crown Hold: выплату игроку ${row.tgid} (${fmt(row.amount)} CROWN) надо проверить вручную: транзакция ушла, но перевод CROWN не найден. Повторно не отправляю.\nкошелёк пула ${address()}` });
  }
  function markPaid(row, ev) {
    const xh = extOf(row.tgid);
    db.transaction(() => { upd(row.tgid, { status: 'paid', tx: ev, error: null }); if (xh) xh.paid(row, ev); else db.prepare("UPDATE parts SET status='paid' WHERE tgid=?").run(row.tgid); })();
    meta.set('pay_low_notified', '0');
    journal(row.tgid, 'выплачено', { amount: row.amount, wallet: row.wallet, tx: ev }); finLog({ by: row.approved_by || 'auto', op: 'payout_paid', tgid: row.tgid, amount: row.amount, to: row.wallet, tx: ev });
    try { onPaid && onPaid(row, ev); } catch (e) {}
    nextAt = 0;
  }
  function start() { if (!AUTO) return; init().then(() => { timer = setInterval(() => step().catch(() => {}), 30000); kick(); }).catch((e) => log('выплата: кошелёк пула не поднят:', e.message)); }
  const forUser = (tgid) => { const r = db.prepare('SELECT status, amount, tx, updated_at FROM payouts WHERE tgid=?').get(tgid); return r ? { status: r.status, amount: r.amount, tx: r.tx || '', at: r.updated_at } : null; };
  return { AUTO, DRY, CAP, init, address, balances, buildSigned, enqueue, approve, step, start, forUser, journal };
}
