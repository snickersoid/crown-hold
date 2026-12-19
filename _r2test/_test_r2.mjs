// Тест раунда 2 на КОПИИ базы (/tmp/r2test/hold.db). Блокчейн и Telegram замоканы, выплаты PAY_DRY (подпись без отправки).
import Database from 'better-sqlite3';
import { Address } from '@ton/core';
import { makeR2 } from './r2.mjs';
import { makePayout } from './payout.mjs';
const JETTON = 'EQAU00W6spteZHUV6UijgGkUXLT1ZP6E5NcDCYiUsGjtLzBs', JRAW = Address.parse(JETTON).toRawString();
const db = new Database(process.argv[2] || '/tmp/r2test/hold.db');
const live = process.argv[3] === 'live', smallPool = process.argv[4];
const sent = []; const tg = async (m, b) => { sent.push([m, b && (b.text || b.caption || '').slice(0, 90)]); if (m === 'getChatMember') return { ok: true, result: { status: b.user_id === <ADMIN_TG_ID> ? 'member' : 'left' } }; return { ok: true, result: { message_id: 1 } }; };
const log = (...a) => console.log('   log:', ...a);
const ENV = { R2_ALLOW: '<ADMIN_TG_ID>', R2_LIVE: live ? '1' : '0', AUTO_PAY: '1', PAY_DRY: '1', PAY_CAP: '5000', ...(smallPool ? { R2_POOL: smallPool } : {}) };
const PAY = makePayout({ db, ENV, DIR: '/tmp/r2test', JETTON, tg, log, tonapiHdr: {}, ownerTg: '<ADMIN_TG_ID>', ext: { match: (k) => X.match(k), check: (r) => X.check(r), paid: (r, e) => X.paid(r, e) } });
const X = {};
// мок блокчейна
const bal = {}; const swaps = {};   // wallet -> [{crown, ton, id, ts}]
const crownBalance = async (w) => bal[w] ?? 0;
const tonapi = async (p) => {
  const m = p.match(/accounts\/([^/]+)\/events/); if (m) { const w = decodeURIComponent(m[1]), me = Address.parse(w).toRawString();
    return { events: (swaps[w] || []).map((s) => ({ event_id: s.id, timestamp: s.ts, actions: [{ status: 'ok', type: 'JettonSwap', JettonSwap: { jetton_master_out: { address: JRAW }, user_wallet: { address: me }, amount_out: String(s.crown * 1e9), ton_in: String(s.ton * 1e9) } }] })) }; }
  if (/nfts\?collection/.test(p)) return { nft_items: [] };
  return null;
};
const buildSwap = async (w, a) => ({ expected: a * 177, send: a + 0.15, messages: [] });
const lastCollect = async (g, id) => ({ at: Date.now(), did: true });
const R = makeR2({ db, ENV, DIR: '/tmp/r2test', tg, log, PAY, tonapi, crownBalance, buildSwap, lastCollect, JETTON, RATE: { v: 177.2 }, ownerTg: '<ADMIN_TG_ID>', botName: 'CrownAirdropBot', botToken: '' });
Object.assign(X, R.ext);
const ok = (c, msg) => { console.log((c ? 'OK   ' : 'FAIL ') + msg); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let evn = 0;
async function doBuy(tgid, w, amount, crown) {
  const r = await R.api('buy', { wallet: w, ton: amount }, { tgid }); if (!r.ok) return r;
  (swaps[w] = swaps[w] || []).unshift({ id: 'ev' + (++evn) + '_' + tgid, crown, ton: amount, ts: Math.floor(Date.now() / 1000) + 5 });
  bal[w] = (bal[w] || 0) + crown;
  await R.watch(); return r;
}
const A = '<ADMIN_TG_ID>', WA = 'UQCe9sVnMsFgyXF3EikEaCXeQ0EJtAS1347e2R54fzZPUQOR', B = '5550001111', WB = 'UQAN5xAoiY-F10wlWsYSx9PF7HMoHWqHoLtnY_46M50KCB_-', Cc = '5550002222', WC = Address.parse('EQBANB_ReZ0yim_7Otwio7Ut6s-3tP9GBG6SadLpC9j1QHGZ').toString({ bounceable: false });
(async () => {
  console.log('== режим', live ? 'LIVE' : 'под флагом', smallPool ? 'пул ' + smallPool : '');
  ok(R.allowed(A) && !R.allowed(B), 'флаг: раунд 2 виден только владельцу');
  // владелец раунда 1: что у него в parts
  const p1 = db.prepare('SELECT status, wallet, crown FROM parts WHERE tgid=?').get(A); console.log('   раунд 1 владельца:', JSON.stringify(p1));
  if (p1) bal[p1.wallet] = (bal[p1.wallet] || 0) + 100000;   // держит раунд 1
  bal[WA] = (bal[WA] || 0) + 500;   // на кошельке уже было 500 до раунда 2 (в бонус не идёт)
  R.joinUser(A);
  // друзья: B пришёл по ссылке A
  R.setRef(B, A); R.setRef(Cc, A);
  let r = await doBuy(A, WA, 2, 354); ok(r.ok, 'покупка 2 GRAM');
  let s = R.state({ tgid: A }); let p = s.part;
  ok(p && p.before === bal[WA] - 354 && p.baseline === p.before + 354, `планка = баланс до первой покупки (${p.before}) + купленное = ${p.baseline}`);
  ok(Math.abs(p.bonus - 354) < 0.01 && p.mult === 1, `×2 по токенам: бонус ${p.bonus}`);
  r = await R.api('buy', { wallet: WA, ton: 2 }, { tgid: A }); ok(!r.ok && r.error === 'cap', 'повтор вилки 2 GRAM запрещён');
  r = await R.api('buy', { wallet: WB, ton: 5 }, { tgid: A }); ok(!r.ok && r.error === 'other_wallet', 'докупка с другого кошелька запрещена');
  r = await doBuy(A, WA, 5, 885); s = R.state({ tgid: A }); p = s.part;
  ok(p.ton === 7 && Math.abs(p.bonus - Math.floor(1239 * 1.1 * 100) / 100) < 0.02 && p.baseline === p.before + 1239, `7 GRAM: ×2,1, бонус ${p.bonus}, планка ${p.baseline}`);
  r = await doBuy(A, WA, 10, 1770); s = R.state({ tgid: A }); p = s.part;
  ok(p.ton === 17 && Math.abs(p.bonus - 3009 * 1.25) < 0.02, `17 GRAM: ×2,25, бонус ${p.bonus}`);
  ok(s.options.length === 0, 'потолок 17 GRAM: вилок больше нет');
  console.log('   проценты:', JSON.stringify(s.pct));
  ok(s.pct.first === 10, 'первые 100: +10%');
  ok(p1 && p1.status !== 'void' ? s.pct.r1 === 15 : s.pct.r1 === 0, 'держатель раунда 1 без продаж: ' + s.pct.r1 + '%');
  // задания
  r = await R.api('task', { key: 'yt' }, { tgid: A }); ok(!r.ok && r.error === 'not_visited', 'YouTube без перехода не засчитан');
  await R.api('visit', { key: 'yt' }, { tgid: A }); r = await R.api('task', { key: 'yt' }, { tgid: A }); ok(!r.ok && r.error === 'too_fast', 'YouTube сразу после перехода не засчитан');
  db.prepare("UPDATE r2_visits SET at=at-20000 WHERE tgid=?").run(A); r = await R.api('task', { key: 'yt' }, { tgid: A }); ok(r.ok, 'YouTube засчитан по переходу');
  r = await R.api('task', { key: 'sub_chat' }, { tgid: A }); ok(r.ok, 'чат засчитан (бот проверил участие)');
  r = await R.api('task', { key: 'miner' }, { tgid: A }); ok(r.ok, 'Crown Miner засчитан');
  r = await R.api('task', { key: 'lands' }, { tgid: A }); console.log('   Новые Земли (реальная проверка профиля на 136):', JSON.stringify(r));
  // друзья купили
  bal[WB] = 0; await doBuy(B, WB, 2, 350);
  bal[WC] = 1000; await doBuy(Cc, WC, 2, 350);
  s = R.state({ tgid: A }); ok(s.pct.refs === 6, 'двое друзей купили: +6% (' + s.pct.refs + ')');
  ok(!R.state({ tgid: B }).part.r1_ok, 'у нового игрока нет прибавки раунда 1');
  // C продал: баланс ниже планки → выбыл
  bal[WC] = 1200; db.prepare('UPDATE r2_parts SET checked_at=0').run(); await R.watch();
  ok(R.state({ tgid: Cc }).part.status === 'void', 'C продал часть (1200 < планки 1350): выбыл');
  s = R.state({ tgid: A }); ok(s.pct.refs === 3, 'выбывший друг не считается: +3%');
  ok(R.state({ tgid: B }).part.status === 'hold', 'B держит: в игре');
  const tot = s.part.total; console.log('   итог A:', s.part.bonus, '+', s.pct.total + '% =', tot, '| пул занят', Math.round(R.poolUsed()));
  // под флагом раунд не завершается
  ok(live || !R.ended(), 'под флагом раунд сам не завершается');
  // завершаем 15 дней назад: все три части открыты
  R.finish('idle', Date.now() - 15 * 86400000);
  s = R.state({ tgid: A }); const tr = s.part.tranches;
  ok(s.part.final === tot && tr.every((x) => x.status === 'ready'), 'после завершения итог зафиксирован, три части открыты: ' + tr.map((x) => x.amount).join(' + '));
  ok(Math.abs(tr.reduce((a, x) => a + x.amount, 0) - tot) < 0.011, 'сумма частей = итог');
  r = await R.api('task', { key: 'vk' }, { tgid: A }); s = R.state({ tgid: A }); ok(s.part.final === tot, 'задание после завершения итог не меняет');
  r = await R.api('buy', { wallet: WA, ton: 2 }, { tgid: A }); ok(!r.ok && r.error === 'ended', 'после завершения покупка закрыта');
  r = await R.api('claim', { n: 1 }, { tgid: A }); ok(r.ok && r.auto, 'часть 1 запрошена: ' + JSON.stringify(r.payout));
  r = await R.api('claim', { n: 1 }, { tgid: A }); ok(r.ok && r.again, 'повторное нажатие отдаёт ту же заявку');
  await PAY.step(); const lg = db.prepare("SELECT event, detail FROM payout_log WHERE tgid=? ORDER BY id DESC LIMIT 1").get('r2:' + A + ':1'); console.log('   очередь:', JSON.stringify(lg));
  ok(lg && /сухой прогон|мало на кошельке|отправка/.test(lg.event + lg.detail) || db.prepare("SELECT status FROM payouts WHERE tgid=?").get('r2:' + A + ':1').status === 'queued', 'очередь приняла заявку раунда 2 (хук check пропустил)');
  X.paid({ tgid: 'r2:' + A + ':1' }); ok(R.state({ tgid: A }).part.tranches[0].status === 'paid', 'хук paid закрыл часть 1');
  // B продал между частями: часть 2 и 3 аннулированы
  await R.api('claim', { n: 1 }, { tgid: B }); bal[WB] = 100;
  r = await R.api('claim', { n: 2 }, { tgid: B }); const sb = R.state({ tgid: B }).part;
  ok(!r.ok && r.error === 'void' && sb.status === 'void' && sb.tranches[1].status === 'void' && sb.tranches[0].status === 'claim', 'B продал после части 1: часть 1 остаётся, 2 и 3 аннулированы');
  r = await R.api('claim', { n: 2 }, { tgid: A }); r = await R.api('claim', { n: 3 }, { tgid: A });
  ok(R.state({ tgid: A }).part.status === 'done', 'все три части запрошены: статус done');
  ok(db.prepare("SELECT COUNT(*) c FROM payouts WHERE tgid LIKE 'r2:%'").get().c === 4, 'в очереди 4 заявки раунда 2 (3 у A, 1 у B)');
  // раунд 1 не задет
  const r1 = db.prepare("SELECT status, COUNT(*) c FROM parts GROUP BY status").all(); console.log('   раунд 1 после теста:', JSON.stringify(r1));
  ok(r1.find((x) => x.status === 'ready').c === 3, 'раунд 1: трое по-прежнему ready');
  console.log('\n== отбивки');
  for (const ty of ['start', 'parts', 'pool', 'vol', 'end']) console.log('--', ty, '\n' + R.caption(ty, { parts: 25, pool: 50, vol: 100 }[ty] || 0).replace(/<[^>]+>/g, ''));
  console.log('   бюджет чата сегодня:', JSON.stringify(await R.budget()));
  R.scanEvents(); console.log('   события:', JSON.stringify(db.prepare('SELECT id, status FROM r2_notify').all()));
  console.log('tg:', sent.length, 'сообщений (мок)');
  process.exit();
})().catch((e) => { console.error(e); process.exit(1); });
