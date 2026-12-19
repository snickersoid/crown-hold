// Однократно: создаёт кошелёк пула аирдропа (v4R2, как у Crown Miner). Мнемоника только в файле, наружу печатается адрес.
import fs from "fs"; import { execSync } from "child_process";
import { WalletContractV4 } from "@ton/ton"; import { mnemonicNew, mnemonicToPrivateKey } from "@ton/crypto";
const F = "/root/.secrets/crownhold-pool.json";
if (fs.existsSync(F)) { console.log("уже есть"); process.exit(1); }
const words = await mnemonicNew(24); const kp = await mnemonicToPrivateKey(words);
const w = WalletContractV4.create({ workchain: 0, publicKey: kp.publicKey });
let tc = ""; try { const l = JSON.parse(execSync("pm2 jlist", { maxBuffer: 64e6 }).toString()); tc = (l.find((p) => p.name === "crownminer-api") || {}).pm2_env?.TON_API_KEY || ""; } catch (e) {}
const o = { label: "CROWN Holders Airdrop pool wallet (crownhold)", version: "v4r2", created_at: new Date().toISOString(), address_uq: w.address.toString({ bounceable: false }), address_eq: w.address.toString({ bounceable: true }), address_raw: w.address.toRawString(), pubkey: kp.publicKey.toString("hex"), mnemonic: words.join(" "), toncenter_key: tc };
fs.writeFileSync(F, JSON.stringify(o, null, 1), { mode: 0o600 });
console.log(o.address_uq, "| raw", o.address_raw, "| toncenter key", tc ? "скопирован" : "НЕТ");
