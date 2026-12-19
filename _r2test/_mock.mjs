import Database from "better-sqlite3"; import fs from "fs"; import { makeR2 } from "./r2.mjs";
const db = new Database("/tmp/r2test/shot.db");
const mk = (live) => makeR2({ db, ENV: { R2_LIVE: live ? "1" : "0" }, DIR: "/tmp/r2test", tg: async () => ({ ok: true }), log: () => {}, PAY: { forUser: (k) => { const r = db.prepare("select status,amount,tx,updated_at from payouts where tgid=?").get(k); return r ? { status: r.status, amount: r.amount, tx: r.tx || "", at: r.updated_at } : null; } }, tonapi: async () => null, crownBalance: async () => 0, buildSwap: async () => ({}), lastCollect: async () => null, JETTON: "EQAU00W6spteZHUV6UijgGkUXLT1ZP6E5NcDCYiUsGjtLzBs", RATE: { v: 177.2 }, ownerTg: "<ADMIN_TG_ID>", botName: "CrownAirdropBot" });
const R = mk(false); await new Promise((r) => setTimeout(r, 4000));
const u = { tgid: "<ADMIN_TG_ID>" };
// 1) идёт раунд: снимаем завершение и заявки
db.exec("delete from meta where k in ('r2_ended_at','r2_ended_reason'); delete from r2_claims; delete from payouts where tgid like 'r2:%'; update r2_parts set final=null, final_json=null, status='hold' where tgid='<ADMIN_TG_ID>'; delete from r2_buys where tgid='<ADMIN_TG_ID>' and plan=10");
db.exec("update r2_parts set ton=7, crown=1239, bonus=1362.9, baseline=1739 where tgid='<ADMIN_TG_ID>'");
fs.writeFileSync("/tmp/r2test/mock-run.json", JSON.stringify(R.state(u)));
const n = { tgid: "5550009999" }; fs.writeFileSync("/tmp/r2test/mock-new.json", JSON.stringify(R.state(n)));
// 2) после завершения: часть 1 выплачена, часть 2 открыта, часть 3 ждёт
R.finish("idle", Date.now() - 8 * 86400000);
db.prepare("insert into r2_claims values(?,?,?,?,?)").run("<ADMIN_TG_ID>", 1, 1000, "paid", Date.now() - 4 * 86400000);
db.prepare("insert or replace into payouts(tgid,wallet,amount,status,created_at,updated_at,tx) values(?,?,?,?,?,?,?)").run("r2:<ADMIN_TG_ID>:1", "UQ", 1000, "paid", Date.now(), Date.now(), "abc123");
const s2 = R.state(u); fs.writeFileSync("/tmp/r2test/mock-end.json", JSON.stringify(s2));
console.log(JSON.stringify(s2.part.tranches.map((x) => [x.n, x.status, x.amount])), s2.usd);
process.exit();
