import Database from "better-sqlite3"; import { makeR2 } from "./r2.mjs";
const db = new Database("/tmp/r2test/hold2.db");
const R = makeR2({ db, ENV: { R2_LIVE: "1", R2_POOL: "3000" }, DIR: "/tmp/r2test", tg: async () => ({ ok: true }), log: () => {}, PAY: { forUser: () => null }, tonapi: async () => null, crownBalance: async () => 0, buildSwap: async () => ({}), lastCollect: async () => null, JETTON: "EQAU00W6spteZHUV6UijgGkUXLT1ZP6E5NcDCYiUsGjtLzBs", RATE: { v: 177 }, ownerTg: "<ADMIN_TG_ID>", botName: "CrownAirdropBot" });
R.scanEvents(); console.log(JSON.stringify(db.prepare("select id,status from r2_notify").all())); process.exit();
