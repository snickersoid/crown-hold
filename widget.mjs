// «Живые виджеты» в Telegram (прототип 05.11.2026): ТОЛЬКО для владельца. Живая карточка CROWN и «моя шахта».
// Сообщение обновляется само (editMessageMedia / editMessageText). Команда: /widget. Остальным не отвечает вообще.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export function makeWidget({ tg, log, DIR, BOT_TOKEN, OWNER_TG, BASE_URL, R2_URL, TOKEN, MINER_BOT = 'CrownMinerBot' }) {
  const WDIR = path.join(DIR, 'widget'), PUB = path.join(DIR, 'public');
  const STATE_F = path.join(DIR, 'data', 'widget.json');
  const POOL = 'EQByE9rKDNG3GDrd23Gu0CzxZPVRrQCslYkG1w7smYSLqcGM';
  const PUB_URL = BASE_URL;   // https://test.crownville.online/hold/
  const BUY_URL = 'https://dedust.io/swap/TON/' + TOKEN;
  const UA = 'Mozilla/5.0 (compatible; CrownWidget/1.0)';
  const UP = '▲', DN = '▼';
  const def = { on: false, interval: 300, daily: false, lastDaily: '', period: '24h', live: {} };
  let S = { ...def }; try { S = { ...def, ...JSON.parse(fs.readFileSync(STATE_F, 'utf8')) }; } catch (e) {}
  const save = () => { try { fs.writeFileSync(STATE_F, JSON.stringify(S, null, 1)); } catch (e) { log('виджет: не записал состояние', e.message); } };

  // ── форматирование ──
  const ru = (s) => String(s).replace('.', ',');
  const num = (n, d = 0) => ru(Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/,/g, ' '));
  const price = (n) => ru(Number(n).toFixed(n >= 1 ? 2 : Math.min(8, 3 - Math.floor(Math.log10(n)))));
  const short = (n) => n >= 1e9 ? ru((n / 1e9).toFixed(1)) + ' млрд' : n >= 1e6 ? ru((n / 1e6).toFixed(1)) + ' млн' : n >= 1e4 ? ru((n / 1e3).toFixed(1)) + ' тыс' : num(n, 0);
  const usdShort = (n) => '$' + (n >= 1e4 ? short(n) : num(n, 0));
  const msk = (d = new Date()) => d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
  const mskDay = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
  const mskHour = () => +new Date().toLocaleString('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', hour12: false });
  const gj = async (url) => { const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json;version=20230302' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(url.split('/')[2] + ' ' + r.status); return r.json(); };
  const chTxt = (v) => (v >= 0 ? '+' : '') + ru(v.toFixed(2)) + '%';

  // ── данные (кэш 4 минуты) ──
  const PER = { '24h': { tf: 'hour', agg: 1, lim: 24, label: 'Цена в GRAM, 24 часа' }, '7d': { tf: 'hour', agg: 4, lim: 42, label: 'Цена в GRAM, 7 дней' }, '30d': { tf: 'day', agg: 1, lim: 30, label: 'Цена в GRAM, 30 дней' } };
  let cache = null, cacheAt = 0; const serCache = {};
  async function crownData(force) {
    if (!force && cache && Date.now() - cacheAt < 4 * 60 * 1000) return cache;
    const [p, chain] = await Promise.all([
      gj(`https://api.geckoterminal.com/api/v2/networks/ton/pools/${POOL}`),
      gj('https://crown.crownville.online/chain.json?t=' + Date.now()).catch(() => ({})),
    ]);
    const a = p.data.attributes;
    const o = { usd: +a.base_token_price_usd, gram: +a.base_token_price_native_currency, gramUsd: +a.quote_token_price_usd, ch24: +(a.price_change_percentage || {}).h24 || 0,
      liq: +a.reserve_in_usd, vol24: +(a.volume_usd || {}).h24 || 0, tx24: ((a.transactions || {}).h24 || {}),
      burned: chain.burnedTotal || 0, supply: chain.supply || 0, emission: chain.emission || 10000000, holders: chain.holders || 0, at: Date.now() };
    cache = o; cacheAt = Date.now(); return o;
  }
  async function series(period) {
    const c = serCache[period]; if (c && Date.now() - c.at < 4 * 60 * 1000) return c.v;
    const P = PER[period];
    try {
      const r = await gj(`https://api.geckoterminal.com/api/v2/networks/ton/pools/${POOL}/ohlcv/${P.tf}?aggregate=${P.agg}&limit=${P.lim}&currency=token`);
      const v = r.data.attributes.ohlcv_list.sort((x, y) => x[0] - y[0]).map((x) => +x[4]);
      serCache[period] = { at: Date.now(), v }; return v;
    } catch (e) { log('виджет: график', e.message); return c ? c.v : []; }
  }
  const minerData = (uid) => new Promise((res) => execFile('node', [path.join(WDIR, 'miner.mjs'), String(uid || OWNER_TG)], { timeout: 20000, maxBuffer: 1e6 }, (e, out) => { try { res(JSON.parse(out)); } catch (x) { res({ ok: false }); } }));
  const render = (payload, out) => new Promise((res) => { const p = execFile('python3', [path.join(WDIR, 'render.py')], { timeout: 30000 }, (e, so, se) => { if (e) log('виджет: рисование', String(se || e.message).slice(0, 300)); res(!e); }); p.stdin.end(JSON.stringify({ ...payload, out, coin: path.join(PUB, 'coin.png') })); });

  // ── картинки и тексты ──
  async function cardPng(d, ser, period, out) {
    const P = PER[period], hi = ser.length ? Math.max(...ser) : 0, lo = ser.length ? Math.min(...ser) : 0;
    return render({ kind: 'crown', title: 'CROWN', subtitle: 'пул DeDust · CROWN / GRAM', time: msk() + ' МСК', price_usd: d.usd, price_usd_s: '$' + price(d.usd), price_gram_s: ru(d.gram.toFixed(6)),
      change24: d.ch24, series: ser, chart_label: P.label, hi_s: ser.length ? ru(hi.toFixed(5)) : '', lo_s: ser.length ? ru(lo.toFixed(5)) : '',
      stats: [['Сожжено навсегда', num(d.burned), ru((d.burned / d.emission * 100).toFixed(1)) + '% эмиссии'], ['Держатели', num(d.holders), ''], ['Ликвидность пула', usdShort(d.liq), ''],
        ['Объём за 24 ч', usdShort(d.vol24), (d.tx24.buys || 0) + ' пок / ' + (d.tx24.sells || 0) + ' прод'], ['В обращении', short(d.supply), 'кап. ' + usdShort(d.supply * d.usd)]],
      footer: 'crown.crownville.online · данные: GeckoTerminal, блокчейн TON' }, out);
  }
  const captionCrown = (d) => `<b>👑 CROWN</b>  $${price(d.usd)} · ${ru(d.gram.toFixed(6))} GRAM\n${d.ch24 >= 0 ? UP : DN} ${chTxt(d.ch24)} за 24 ч\n🔥 сожжено ${num(d.burned)} · 👥 ${num(d.holders)} · 💧 ${usdShort(d.liq)}\n<i>Обновлено ${msk()} МСК</i>`;
  const kbCrown = (period) => ({ inline_keyboard: [
    [{ text: '🛒 Купить', url: BUY_URL }, { text: '🎁 Airdrop', web_app: { url: R2_URL || BASE_URL } }],
    [{ text: '📈 График ' + period, callback_data: 'wg:g' }, { text: '🔄 Обновить', callback_data: 'wg:r' }],
    [{ text: 'Подробнее', web_app: { url: PUB_URL + 'widget.html' } }]] });
  const kbMiner = () => ({ inline_keyboard: [[{ text: '⛏ Открыть игру', url: `https://t.me/${MINER_BOT}` }, { text: '🔄 Обновить', callback_data: 'wg:m' }]] });

  function richHtml(d, period, chartUrl) {
    const pl = period === '24h' ? '24 часа' : period === '7d' ? '7 дней' : '30 дней';
    return `<h2>👑 CROWN</h2>
<p><b>$${price(d.usd)}</b> · ${ru(d.gram.toFixed(6))} GRAM · <mark>${d.ch24 >= 0 ? UP : DN} ${chTxt(d.ch24)} за 24 ч</mark></p>
<figure><img src="${chartUrl}"/><figcaption>Цена CROWN в GRAM, ${pl}</figcaption></figure>
<table bordered striped compact>
<tr><td>🔥 Сожжено навсегда</td><td align="right"><b>${num(d.burned)}</b> (${ru((d.burned / d.emission * 100).toFixed(1))}%)</td></tr>
<tr><td>👥 Держатели</td><td align="right"><b>${num(d.holders)}</b></td></tr>
<tr><td>💧 Ликвидность</td><td align="right"><b>${usdShort(d.liq)}</b></td></tr>
<tr><td>📊 Объём за 24 ч</td><td align="right"><b>${usdShort(d.vol24)}</b> · ${d.tx24.buys || 0} пок / ${d.tx24.sells || 0} прод</td></tr>
<tr><td>🪙 В обращении</td><td align="right"><b>${short(d.supply)}</b> CROWN</td></tr></table>
<footer>Обновлено ${msk()} МСК · обновляется само раз в ${Math.round(S.interval / 60)} мин</footer>
<tg-button-row align="center">
<tg-button type="url" style="success" url="${BUY_URL}">Купить</tg-button>
<tg-button type="web_app" url="${R2_URL || BASE_URL}">Airdrop</tg-button>
<tg-button type="callback_data" style="primary" data="wg:g">График ${period}</tg-button>
<tg-button type="callback_data" data="wg:r">Обновить</tg-button>
</tg-button-row>
<tg-button-row align="center"><tg-button type="web_app" url="${PUB_URL}widget.html">Подробнее</tg-button></tg-button-row>`;
  }
  const textApp = (d) => `👑 <b>CROWN</b>  $${price(d.usd)}  (${ru(d.gram.toFixed(6))} GRAM)\n${d.ch24 >= 0 ? UP : DN} ${chTxt(d.ch24)} за 24 ч\n\n🔥 Сожжено: <b>${num(d.burned)}</b>\n👥 Держатели: <b>${num(d.holders)}</b>\n💧 Ликвидность: <b>${usdShort(d.liq)}</b>\n\n<i>${msk()} МСК · живой дашборд внутри</i>`;
  const kbApp = () => ({ inline_keyboard: [[{ text: '📱 Открыть дашборд', web_app: { url: PUB_URL + 'widget.html' } }], [{ text: '🛒 Купить', url: BUY_URL }, { text: '🔄 Обновить', callback_data: 'wg:r' }]] });

  async function minerCard(m, d, out) {
    const fmtDate = (s) => { try { return new Date(s).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit' }); } catch (e) { return ''; } };
    return render({ kind: 'miner', title: 'Моя шахта', subtitle: 'Crown Miner · только для вас', time: msk() + ' МСК',
      big: num(m.paidSum) + ' CROWN', big_sub: 'выплачено всего · ' + m.paidCount + ' выплат' + (d ? ' ≈ $' + num(m.paidSum * d.usd, 0) : ''),
      stats: [['Накоплено золота', short(m.gold), ''], ['Накоплено руды', short(m.ore), ''], ['К расчёту начислено', ru(m.crownReal.toFixed(2)) + ' CROWN', d ? '≈ $' + ru((m.crownReal * d.usd).toFixed(3)) : ''],
        ['Последняя выплата', m.last ? num(m.last.amount) + ' CROWN' : 'нет', m.last ? fmtDate(m.last.at) : ''], ['Уровень клика', String(m.clickLvl), ''], ['Серия дней', String(m.streak), 'глубина ' + short(m.depth)]],
      footer: 'данные игры, только чтение · ' + (m.wallet ? 'кошелёк привязан' : 'кошелёк не привязан') }, out);
  }
  const captionMiner = (m) => `<b>⛏ Моя шахта</b>\nВыплачено всего: <b>${num(m.paidSum)} CROWN</b> (${m.paidCount} выплат)\nЗолото ${short(m.gold)} · руда ${short(m.ore)}\nК расчёту начислено: ${ru(m.crownReal.toFixed(2))} CROWN\n<i>Обновлено ${msk()} МСК</i>`;

  // ── Telegram: фото с загрузкой файла ──
  async function tgForm(method, fields, file, fileField) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    if (file) fd.append(fileField, new Blob([fs.readFileSync(file)], { type: 'image/png' }), 'card.png');
    try { const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) }); return await r.json(); }
    catch (e) { return { ok: false, description: String(e.message) }; }
  }
  const sendPhotoFile = (chat, file, caption, kb) => tgForm('sendPhoto', { chat_id: String(chat), caption, parse_mode: 'HTML', reply_markup: kb }, file, 'photo');
  const editPhoto = (chat, id, file, caption, kb) => tgForm('editMessageMedia', { chat_id: String(chat), message_id: String(id), media: { type: 'photo', media: 'attach://p', caption, parse_mode: 'HTML' }, reply_markup: kb }, file, 'p');
  const okOrSame = (r) => r.ok || /not modified/i.test(r.description || '');

  // ── обновление одной живой карточки ──
  async function refreshOne(kind, force) {
    const L = S.live[kind]; if (!L) return;
    const chat = OWNER_TG; let r;
    if (kind === 'card' || kind === 'miner') {
      let d = null; try { d = await crownData(force); } catch (e) { log('виджет: данные', e.message); }
      const out = path.join(WDIR, kind + '.png');
      if (kind === 'card') {
        if (!d) return;
        const sig = [d.usd.toPrecision(4), d.ch24.toFixed(1), d.burned, d.holders, Math.round(d.liq), S.period].join('|');
        if (!force && sig === L.sig && Date.now() - L.at < 30 * 60 * 1000) return;
        if (!(await cardPng(d, await series(S.period), S.period, out))) return;
        r = await editPhoto(chat, L.id, out, captionCrown(d), kbCrown(S.period)); L.sig = sig;
      } else {
        const m = await minerData(); if (!m.ok) return;
        const sig = [m.crownReal.toFixed(2), Math.round(m.gold / 1e3), Math.round(m.ore / 1e3), m.paidCount].join('|');
        if (!force && sig === L.sig && Date.now() - L.at < 30 * 60 * 1000) return;
        if (!(await minerCard(m, d, out))) return;
        r = await editPhoto(chat, L.id, out, captionMiner(m), kbMiner()); L.sig = sig;
      }
    } else if (kind === 'rich') {
      const d = await crownData(force).catch(() => null); if (!d) return;
      await cardPng(d, await series(S.period), S.period, path.join(PUB, 'widget-chart.png'));   // для rich: график картинкой по ссылке, версия в адресе
      r = await tg('editMessageText', { chat_id: chat, message_id: L.id, rich_message: { html: richHtml(d, S.period, `${PUB_URL}widget-chart.png?v=${Date.now()}`) } });
    } else if (kind === 'app') {
      const d = await crownData(force).catch(() => null); if (!d) return;
      r = await tg('editMessageText', { chat_id: chat, message_id: L.id, text: textApp(d), parse_mode: 'HTML', reply_markup: kbApp() });
    }
    if (r && okOrSame(r)) { L.at = Date.now(); L.err = 0; }
    else if (r) {
      L.err = (L.err || 0) + 1; log('виджет: правка', kind, (r.description || '').slice(0, 200));
      if (/message to edit not found|can't be edited|MESSAGE_ID_INVALID/i.test(r.description || '') || L.err >= 5) { delete S.live[kind]; log('виджет: карточка', kind, 'снята с обновления'); }
    }
    save();
  }
  async function writeDashData() {
    try {
      const d = await crownData(false); const ser = {};
      for (const p of Object.keys(PER)) ser[p] = await series(p);
      fs.writeFileSync(path.join(PUB, 'widget-data.json'), JSON.stringify({ at: Date.now(), usd: d.usd, gram: d.gram, ch24: d.ch24, liq: d.liq, vol24: d.vol24, tx24: d.tx24, burned: d.burned, supply: d.supply, emission: d.emission, holders: d.holders, series: ser }));
    } catch (e) { log('виджет: данные страницы', e.message); }
  }

  // ── отправка новой карточки (старая того же вида остаётся, но больше не обновляется) ──
  async function post(kind) {
    const chat = OWNER_TG; let r;
    const d = await crownData(true).catch(() => null);
    if (kind === 'card') {
      if (!d) return 'нет данных цены';
      const out = path.join(WDIR, 'card.png'); await cardPng(d, await series(S.period), S.period, out);
      r = await sendPhotoFile(chat, out, captionCrown(d), kbCrown(S.period));
    } else if (kind === 'miner') {
      const m = await minerData(); if (!m.ok) return 'не нашёл вашу шахту в базе';
      const out = path.join(WDIR, 'miner.png'); await minerCard(m, d, out);
      r = await sendPhotoFile(chat, out, captionMiner(m), kbMiner());
    } else if (kind === 'rich') {
      if (!d) return 'нет данных цены';
      await cardPng(d, await series(S.period), S.period, path.join(PUB, 'widget-chart.png'));
      r = await tg('sendRichMessage', { chat_id: chat, rich_message: { html: richHtml(d, S.period, `${PUB_URL}widget-chart.png?v=${Date.now()}`) } });
    } else if (kind === 'app') {
      if (!d) return 'нет данных цены';
      r = await tg('sendMessage', { chat_id: chat, text: textApp(d), parse_mode: 'HTML', reply_markup: kbApp() });
    }
    if (!r || !r.ok) return 'Telegram не принял: ' + ((r && r.description) || '?');
    S.live[kind] = { id: r.result.message_id, at: Date.now(), sig: '', err: 0 }; S.on = true; save(); return '';
  }


  // ── НАСТОЯЩИЙ живой виджет Bot API 10.4 (sendWidget, 06.11.2026): shared-виджет, данные в public_data ──
  const BETA = `https://api.telegram.org/beta/bot${BOT_TOKEN}/`;
  const tgb = async (method, body) => { try { const r = await fetch(BETA + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(20000) }); return await r.json(); } catch (e) { return { ok: false, description: String(e.message) }; } };
  const LIVE_HTML = path.join(WDIR, 'live.html');
  if (!S.shared) S.shared = { on: false, id: 0, wid: '', r: 0, sig: '', at: 0, err: 0 };
  const series2 = (v, n) => { if (!v || v.length < 2) return ''; let a = v; if (a.length > n) a = Array.from({ length: n }, (_, i) => v[Math.round(i * (v.length - 1) / (n - 1))]); const lo = Math.min(...a), hi = Math.max(...a); return a.map((x) => String(hi === lo ? 50 : Math.round((x - lo) / (hi - lo) * 99)).padStart(2, '0')).join(''); };
  async function livePayload() {
    const d = await crownData(false); const s24 = await series('24h'), s7 = await series('7d');
    const d7 = s7.length > 1 && s7[0] ? (s7[s7.length - 1] / s7[0] - 1) * 100 : 0;
    return { u: '$' + price(d.usd), g: ru(d.gram.toFixed(6)), c: +d.ch24.toFixed(2), d: +d7.toFixed(2), b: short(d.burned), n: num(d.holders), l: usdShort(d.liq), s: series2(s24, 24), w: series2(s7, 42) };
  }
  const packPublic = (body, r) => JSON.stringify({ r, t: msk(), ...body });
  async function liveSend() {
    const body = await livePayload();
    const r = (S.shared.r || 0) + 1;
    const pub = packPublic(body, r);
    const res = await tgb('sendWidget', { chat_id: OWNER_TG, html: fs.readFileSync(LIVE_HTML, 'utf8'), width: 0, height: 0, public_data: pub, allow_queries: true, is_shared: true,
      caption: '👑 CROWN live: курс, сожжённое, ваша шахта', reply_markup: { inline_keyboard: [[{ text: '🛒 Купить CROWN', url: BUY_URL }]] } });
    if (!res.ok) return 'Telegram не принял: ' + (res.description || '?');
    log('виджет live: отправлено', JSON.stringify(res.result).slice(0, 400));
    const m = res.result || {}; const wid = (m.widget && (m.widget.id || m.widget.widget_id)) || m.widget_id || '';
    S.shared = { on: true, id: m.message_id, wid: String(wid), r, sig: JSON.stringify(body), at: Date.now(), err: 0 }; save();
    if (!wid) return 'виджет отправлен, но id объекта не найден в ответе (обновление пойдёт по сообщению)';
    return '';
  }
  async function liveRefresh(force) {
    const L = S.shared; if (!L || !L.on) return;
    let body; try { body = await livePayload(); } catch (e) { log('виджет live: данные', e.message); return; }
    const sig = JSON.stringify(body);
    if (!force && sig === L.sig && Date.now() - L.at < 15 * 60 * 1000) return;
    const r = (L.r || 0) + 1, pub = packPublic(body, r);
    const res = L.wid ? await tgb('editSharedWidgetData', { widget_id: L.wid, public_data: pub, cache_time: 30 }) : await tgb('editMessageWidgetData', { chat_id: OWNER_TG, message_id: L.id, public_data: pub });
    if (res.ok || /not modified/i.test(res.description || '')) { L.r = r; L.sig = sig; L.at = Date.now(); L.err = 0; log('виджет live: данные обновлены r=' + r, pub.length + ' байт'); }
    else { L.err = (L.err || 0) + 1; log('виджет live: правка', (res.description || '').slice(0, 200)); if (L.err >= 10) { L.on = false; log('виджет live: снят с обновления'); } }
    save();
  }
  const minerRace = (uid) => Promise.race([minerData(uid), new Promise((r) => setTimeout(() => r({ ok: false, slow: true }), 9000))]);
  async function liveQuery(q) {
    const ans = (data) => tgb('answerWidgetQuery', { widget_query_id: q.id, ...(data ? { data: String(data).slice(0, 1000) } : {}) });
    try {
      if (!q.from) return ans();   // 06.11: каждый видит только СВОЮ шахту (по своему tg id)
      if (q.data === 'mine') {
        const m = await minerRace(q.from.id);
        if (!m.ok) return ans(JSON.stringify({ e: m.slow ? 'Шахта отвечает долго, попробуйте ещё раз' : 'Не нашёл вашу шахту в базе' }));
        const fd = (s) => { try { return new Date(s).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit' }); } catch (e) { return ''; } };
        return ans(JSON.stringify({ a: num(m.paidSum), k: m.paidCount + ' выплат', g: short(m.gold), o: short(m.ore), c: ru(m.crownReal.toFixed(2)), z: m.last ? num(m.last.amount) + ' CROWN, ' + fd(m.last.at) : '' }));
      }
      return ans();
    } catch (e) { log('виджет live: запрос', e.message); return ans(JSON.stringify({ e: 'Ошибка, попробуйте ещё раз' })); }
  }

  const HELP = 'Живые виджеты (прототип, только для вас)\n\n/widget on: включить, прислать живую карточку CROWN, она обновляется сама\n/widget off: выключить обновление\n/widget card: карточка-картинка в стиле бренда\n/widget rich: то же текстом-виджетом (Rich Message)\n/widget app: короткая сводка с кнопкой «дашборд» (мини-приложение)\n/widget miner: карточка «моя шахта»\n/widget daily on|off: присылать новую карточку каждый день в 10:00 МСК\n/widget 5 или /widget 10: обновлять раз в 5 или 10 минут\n/widget status: что сейчас включено\n\n/widget live: НАСТОЯЩИЙ живой виджет (Bot API 10.4): курс, график 24ч/7д, кнопка «Моя шахта»\n/widget live off: остановить его обновление\n/widget live status: состояние';
  const say = (t) => tg('sendMessage', { chat_id: OWNER_TG, text: t });
  async function command(text) {
    const a = text.trim().split(/\s+/).slice(1).map((x) => x.toLowerCase());
    const c = a[0] || 'help';
    if (c === 'live') {
      if (a[1] === 'off') { S.shared.on = false; save(); return say('Живой виджет остановлен: сообщение остаётся, данные больше не обновляются. Включить: /widget live'); }
      if (a[1] === 'status') return say(`Живой виджет: ${S.shared.on ? 'включён' : 'выключен'}\nсообщение ${S.shared.id || '-'}, объект ${S.shared.wid || '-'}, версия данных ${S.shared.r}\nпоследнее обновление: ${S.shared.at ? msk(new Date(S.shared.at)) + ' МСК' : '-'}`);
      const e = await liveSend(); return say(e ? 'Живой виджет: ' + e : 'Живой виджет отправлен. Данные обновляются сами, пока он включён (/widget live off выключает).');
    }
    if (c === 'on') { S.on = true; save(); const e = S.live.card ? '' : await post('card'); return say(e ? 'Не вышло: ' + e : 'Виджет включён: карточка обновляется сама раз в ' + Math.round(S.interval / 60) + ' мин.'); }
    if (c === 'off') { S.on = false; save(); return say('Виджет выключен: сообщения остаются, но больше не обновляются. Включить: /widget on'); }
    if (['card', 'rich', 'app', 'miner'].includes(c)) { const e = await post(c); return e ? say('Не вышло: ' + e) : null; }
    if (c === 'daily') { S.daily = a[1] !== 'off'; if (S.daily && mskHour() >= 10) S.lastDaily = mskDay(); save(); return say(S.daily ? 'Каждый день в 10:00 МСК пришлю свежую карточку CROWN.' : 'Ежедневная карточка выключена.'); }
    if (c === '5' || c === '10') { S.interval = +c * 60; save(); return say('Обновление раз в ' + c + ' мин.'); }
    if (c === 'status') return say(`Виджет: ${S.on ? 'включён' : 'выключен'}\nОбновление: раз в ${Math.round(S.interval / 60)} мин\nЕжедневно в 10:00 МСК: ${S.daily ? 'да' : 'нет'}\nГрафик: ${S.period}\nАктивные: ${Object.keys(S.live).join(', ') || 'нет'}`);
    return say(HELP);
  }
  async function callback(cq) {
    const ans = (t) => tg('answerCallbackQuery', { callback_query_id: cq.id, text: t || '' });
    if (!S.on) return ans('Виджет выключен: /widget on');
    const mid = cq.message && cq.message.message_id;
    const kind = Object.keys(S.live).find((k) => S.live[k].id === mid);
    if (!kind) return ans('Эта карточка больше не обновляется');
    if (cq.data === 'wg:g') { S.period = S.period === '24h' ? '7d' : S.period === '7d' ? '30d' : '24h'; save(); await ans('График: ' + S.period); await refreshOne(kind, true); return; }
    await ans('Обновляю'); await refreshOne(kind, true);
  }
  // true = обновление моё, дальше не обрабатывать; чужим не отвечаем вообще
  function handle(up) {
    const cq = up.callback_query;
    if (cq && /^wg:/.test(cq.data || '')) { if (String(cq.from.id) === OWNER_TG) callback(cq).catch((e) => log('виджет:', e.message)); else tg('answerCallbackQuery', { callback_query_id: cq.id }); return true; }
    const wq = up.widget_query || up.shared_widget_query;
    if (wq) { liveQuery(wq).catch((e) => log('виджет live:', e.message)); return true; }
    const m = up.message;
    if (m && m.text && /^\/widget(@\w+)?(\s|$)/i.test(m.text) && m.chat.type === 'private') {
      if (String(m.from.id) === OWNER_TG) command(m.text).catch((e) => { log('виджет:', e.message); if (!/429/.test(e.message)) say('Ошибка виджета: ' + e.message); });
      return true;
    }
    return false;
  }
  let busy = false;
  let liveBusy = false;
  async function liveTick() { if (liveBusy || !S.shared || !S.shared.on) return; liveBusy = true; try { await liveRefresh(false); } catch (e) { log('виджет live: тик', e.message); } finally { liveBusy = false; } }
  setInterval(liveTick, 60 * 1000);
  // 06.11: файл-триггер data/widget-live-send -> прислать живой виджет владельцу заново (без команды)
  setInterval(async () => { const f = path.join(DIR, 'data', 'widget-live-send'); if (!fs.existsSync(f) || liveBusy) return; fs.unlinkSync(f); liveBusy = true; try { const e = await liveSend(); if (e) log('виджет live: триггер', e); } catch (e) { log('виджет live: триггер', e.message); } finally { liveBusy = false; } }, 5000);
  async function tick() {
    if (busy) return; busy = true;
    try {
      if (S.on && S.daily && mskHour() >= 10 && S.lastDaily !== mskDay()) { S.lastDaily = mskDay(); save(); const e = await post('card'); if (e) log('виджет: ежедневная карточка', e); }
      if (S.on) {
        for (const k of Object.keys(S.live)) { const L = S.live[k]; if (L && Date.now() - L.at >= S.interval * 1000 - 5000) await refreshOne(k, false); }
        await writeDashData();
      }
    } catch (e) { log('виджет: тик', e.message); } finally { busy = false; }
  }
  setInterval(tick, 60 * 1000);
  log('виджет: готов, владелец', OWNER_TG, '| включён:', S.on);
  // pollfix 16.11: /beta-эндпоинт мёртв — опрос getUpdates всегда через стабильную базу
  return { handle, tick, pollBase: () => 'https://api.telegram.org' };
}
