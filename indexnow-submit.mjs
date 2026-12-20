import fs from "node:fs";

const HOST = "agronom.pp.ua";
const KEY = "55d82a1503b84c55b70c1614b7b7aba3";
const BASE = `https://${HOST}`;
const STATE = "indexnow-sent.json";

const flag = n => process.argv.indexOf(n);
const DAYS = flag("--days") > -1 ? Number(process.argv[flag("--days") + 1]) : null;
const NEW_ONLY = flag("--new") > -1;
const INIT = flag("--init") > -1;

async function getEntries(url) {
  const xml = await (await fetch(url)).text();
  if (xml.includes("<sitemapindex")) {
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1]);
    return (await Promise.all(locs.map(getEntries))).flat();
  }
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(m => ({
    loc: /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(m[1])?.[1],
    lastmod: /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/.exec(m[1])?.[1],
  })).filter(e => e.loc);
}

let entries = await getEntries(`${BASE}/sitemap.xml`);
if (DAYS !== null) {
  const cutoff = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);
  entries = entries.filter(e => e.lastmod && e.lastmod.slice(0, 10) >= cutoff);
}
let all = [...new Set(entries.map(e => e.loc))].filter(u => u.startsWith(BASE));

const sent = new Set(fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : []);

if (INIT) {
  fs.writeFileSync(STATE, JSON.stringify(all));
  console.log(`Збережено ${all.length} URL як уже надіслані (без надсилання)`);
  process.exit(0);
}
if (NEW_ONLY) all = all.filter(u => !sent.has(u));

console.log(`До надсилання URL: ${all.length}`);
if (!all.length) process.exit(0);

for (let i = 0; i < all.length; i += 1000) {
  const batch = all.slice(i, i + 1000);
  const res = await fetch("https://api.indexnow.org/IndexNow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: HOST,
      key: KEY,
      keyLocation: `${BASE}/${KEY}.txt`,
      urlList: batch,
    }),
  });
  console.log(`Пачка ${i / 1000 + 1} (${batch.length} URL): HTTP ${res.status}`);
  if (res.status === 200 || res.status === 202) {
    batch.forEach(u => sent.add(u));
    fs.writeFileSync(STATE, JSON.stringify([...sent]));
  }
}
