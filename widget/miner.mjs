// Читает ТОЛЬКО ЧТЕНИЕ db.json майнера, печатает короткую сводку игрока (аргумент: tg id)
import fs from 'node:fs';
const id = String(process.argv[2] || '');
let d = null;
for (let i = 0; i < 10 && !d; i++) { try { d = JSON.parse(fs.readFileSync('/root/projects/crownminer/data/db.json', 'utf8')); } catch (e) { await new Promise((r) => setTimeout(r, 400)); } }
if (!d) { console.log(JSON.stringify({ ok: false })); process.exit(0); }
const g = (d.game || {})[id];
if (!g) { console.log(JSON.stringify({ ok: false, why: 'нет игрока' })); process.exit(0); }
const ws = Object.values(d.crownWithdrawals || {}).filter((w) => String(w.uid) === id && w.status === 'completed');
ws.sort((a, b) => String(a.completedAt || a.createdAt).localeCompare(String(b.completedAt || b.createdAt)));
const last = ws[ws.length - 1];
console.log(JSON.stringify({ ok: true, crownReal: g.crownReal || 0, gold: g.gold || 0, ore: g.ore || 0, depth: g.depth || 0, clickLvl: g.clickLvl || 0, streak: g.streak || 0,
  build: g.buildLvl || {}, lastDayCrown: g.lastDayCrown || 0, paidCount: ws.length, paidSum: ws.reduce((s, w) => s + (+w.amount || 0), 0),
  last: last ? { amount: last.amount, at: last.completedAt || last.createdAt } : null, wallet: !!(d.wallets || {})[id] }));
