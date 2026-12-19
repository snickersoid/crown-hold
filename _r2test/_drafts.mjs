// Черновики анонсов раунда 2 владельцу в личку через @CrownAirdropBot (05.11.2026). В чат и канал НЕ публикует.
import fs from 'fs';
const env = {}; for (const l of fs.readFileSync('/root/.secrets/crownairdrop-bot.env', 'utf8').split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0) env[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
const TOKEN = env.CROWNAIRDROP_BOT_TOKEN, OWNER = '<ADMIN_TG_ID>', IMG = '/root/projects/crownhold/data/r2img/';
const api = (m, body) => fetch(`https://api.telegram.org/bot${TOKEN}/${m}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
async function photo(file, caption) {
  const fd = new FormData(); fd.append('chat_id', OWNER); fd.append('caption', caption); fd.append('parse_mode', 'HTML');
  fd.append('photo', new Blob([fs.readFileSync(IMG + file)], { type: 'image/jpeg' }), file);
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: 'POST', body: fd }).then((x) => x.json());
  console.log(file, r.ok ? 'ok ' + caption.length + ' зн.' : r.description);
}
const D = JSON.parse(fs.readFileSync('/tmp/r2drafts.json', 'utf8'));
const head = await api('sendMessage', { chat_id: OWNER, parse_mode: 'HTML', disable_web_page_preview: true, text: D.head,
  reply_markup: { inline_keyboard: [[{ text: 'Открыть раунд 2 (только вам)', web_app: { url: 'https://test.crownville.online/hold/r2.html' } }]] } });
console.log('head', head.ok ? 'ok' : head.description);
await photo('start-1.jpg', D.announce);
await photo('summary-1.jpg', D.summary);
await photo('parts-1.jpg', D.example);
