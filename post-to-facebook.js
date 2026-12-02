import fs from 'fs';

const PAGE_ID = process.env.FB_PAGE_ID;
const PAGE_TOKEN = process.env.FB_PAGE_TOKEN;

function readJsonStripBom(path) {
  const raw = fs.readFileSync(path, 'utf-8');
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

const products = readJsonStripBom('./sample/products.json');
const imgMap = readJsonStripBom('./img-map.json');
let posted = readJsonStripBom('./posted-log.json');

// sku -> pid (pid_map.json ключі мають формат "sku|нормалізована_назва")
const pidMapRaw = readJsonStripBom('./db/pid_map.json');
const skuToPid = {};
for (const key of Object.keys(pidMapRaw)) {
  const sku = key.split('|')[0];
  skuToPid[sku] = pidMapRaw[key].pid;
}

// pid -> готова анотація
const annotRaw = readJsonStripBom('./db/backups/annotations-20260603-205210.json');
const pidToAnnotation = {};
for (const r of annotRaw[0].results) {
  pidToAnnotation[r.pid] = r.annotation;
}

// sku -> slug сторінки товару на сайті (генерується скриптом make-slug-map.mjs з бази D1)
const skuToSlug = readJsonStripBom('./db/slug_map.json');

// Фото беремо з бази сайту (D1, таблиця product_images → ключі R2), а не зі застарілого
// img-map.json: адмінка при заміні фото кладе нове під новий ключ up/... і видаляє старий файл.
// Для кожного кандидата — один запит за індексом по pid (1–2 прочитані рядки), щоб не палити
// ліміт читання рядків D1. Потрібні CF_ACCOUNT_ID і CF_API_TOKEN (токен із правом читання D1).
// Якщо їх нема — запасний варіант img-map.json.
const D1_DATABASE_ID = 'b5d676d5-53a5-4b81-8888-4c77a967cf32';
const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID;
const CF_API_TOKEN = process.env.CF_API_TOKEN;
const USE_D1 = Boolean(CF_ACCOUNT_ID && CF_API_TOKEN);
if (!USE_D1) console.warn('CF_ACCOUNT_ID/CF_API_TOKEN не задані — беру фото з img-map.json (може бути застарілим)');

const photoCache = new Map();

// шлях (ключ R2) головного фото товару; null — фото нема
async function photoPathFor(p) {
  if (!USE_D1) return imgMap[p.n] || null;
  const pid = skuToPid[p.sku];
  if (!pid) return null;
  if (photoCache.has(pid)) return photoCache.get(pid);
  let path = null;
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + CF_API_TOKEN },
        body: JSON.stringify({
          sql: 'SELECT path FROM product_images WHERE pid = ? ORDER BY sort, id LIMIT 1',
          params: [pid],
        }),
      }
    );
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(`HTTP ${res.status} ${JSON.stringify(data.errors || data).slice(0, 300)}`);
    const row = data.result?.[0]?.results?.[0];
    path = row?.path ? String(row.path).replace(/^\/+/, '') : null;
  } catch (e) {
    console.warn('D1: не вдалося прочитати фото, беру img-map.json:', e.message);
    path = imgMap[p.n] || null;
  }
  photoCache.set(pid, path);
  return path;
}

// Перевірка, що анотація справді про цей товар: хоча б половина «сортових» слів
// з назви (після назви культури, до першої цифри чи дужки) має зустрічатися в тексті.
// Порівнюємо за початком слова (5 літер), щоб не залежати від відмінка.
function annotationMatchesName(name, annotation) {
  const head = String(name).split(/[\d(]/)[0];
  const words = head.toLowerCase().split(/[^a-zа-яіїєґ'’-]+/i).filter(Boolean);
  const variety = words.slice(1).filter(w => w.length >= 4);
  if (!variety.length) return true; // нема чого порівнювати
  const text = String(annotation).toLowerCase();
  const hits = variety.filter(w => text.includes(w.slice(0, 5))).length;
  return hits * 2 >= variety.length;
}

let skippedNoSlug = 0;
let skippedMismatch = 0;

// Товар в наявності, з фото, сторінкою на сайті і готовою анотацією, що збігається з назвою,
// якого ще не публікували
const candidates = products.filter(p => {
  if (!p.inStock || posted.includes(p.sku) || (!USE_D1 && !imgMap[p.n])) return false;
  if (!skuToSlug[p.sku]) { skippedNoSlug++; return false; }
  const pid = skuToPid[p.sku];
  if (!(pid && pidToAnnotation[pid])) return false;
  if (!annotationMatchesName(p.n, pidToAnnotation[pid])) {
    skippedMismatch++;
    console.warn('Пропущено (анотація не збігається з назвою):', p.sku, '|', p.n);
    return false;
  }
  return true;
});

if (skippedNoSlug || skippedMismatch) {
  console.log(`Пропущено: без сторінки на сайті — ${skippedNoSlug}, анотація не про цей товар — ${skippedMismatch}`);
}

if (!candidates.length) {
  console.log('Усі товари вже опубліковані — скидаю лог і починаю заново');
  posted = [];
  fs.writeFileSync('./posted-log.json', JSON.stringify(posted, null, 2));
  process.exit(0);
}

const MAX_FB_ATTEMPTS = 5;      // реальні спроби публікації у Facebook
const MAX_PHOTO_CHECKS = 500;   // скільки товарів максимум перевірити на наявність фото
// Мінімальна довша сторона фото (px). Менші виглядають розмитими у Facebook — такі товари
// пропускаються, доки фото не замінять в адмінці. Можна перевизначити змінною MIN_PHOTO_PX.
const MIN_PHOTO_PX = Number(process.env.MIN_PHOTO_PX) || 400;

// Розмір зображення (ширина, висота) з заголовка webp / png / jpeg; null — не вдалося визначити
function imageSize(b) {
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
      return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L' && b[20] === 0x2f) {
      const v = b.readUInt32LE(21);
      return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
    }
    if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  }
  if (b.length > 24 && b.toString('latin1', 1, 4) === 'PNG') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(m))
        return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}
// Помилки, після яких пробувати інший товар марно (токен, права, ліміти)
const FATAL_CODES = new Set([4, 10, 17, 32, 102, 190, 200, 368]);

// Завантажуємо фото самі і перевіряємо, що це справді зображення
async function downloadPhoto(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; agronom-fb-poster)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new Error(`невірний content-type: ${type || 'порожній'}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 2000) throw new Error(`фото завмале (${buf.length} байт)`);
  const size = imageSize(buf);
  if (size && Math.max(size[0], size[1]) < MIN_PHOTO_PX)
    throw new Error(`фото замале: ${size[0]}x${size[1]}, потрібно від ${MIN_PHOTO_PX} px`);
  return { buf, type };
}

let photoChecks = 0;
let fbAttempts = 0;
for (const candidate of candidates) {
  if (fbAttempts >= MAX_FB_ATTEMPTS || photoChecks >= MAX_PHOTO_CHECKS) break;
  photoChecks++;

  const pid = skuToPid[candidate.sku];
  const annotation = pidToAnnotation[pid];
  const productUrl = `https://agronom.pp.ua/p/${skuToSlug[candidate.sku]}`;
  const caption = `${annotation}\n\n💰 Ціна: ${candidate.p} грн\n🛒 Купити: ${productUrl}`;

  const photoPath = await photoPathFor(candidate);
  if (!photoPath) {
    console.warn('Пропущено (нема фото):', candidate.sku, '|', candidate.n);
    continue;
  }
  const photoUrl = `https://agronom.pp.ua/${photoPath.split('/').map(encodeURIComponent).join('/')}`;

  // Пробний запуск: DRY_RUN=1 лише показує допис, нічого не публікує і не змінює лог
  if (process.env.DRY_RUN) {
    console.log('--- DRY RUN: нічого не опубліковано ---');
    console.log(caption);
    console.log('Фото:', photoUrl);
    process.exit(0);
  }

  let photo;
  try {
    photo = await downloadPhoto(photoUrl);
  } catch (e) {
    console.warn(`Пропущено (фото відхилено: ${e.message}):`, candidate.sku, '|', candidate.n, '|', photoUrl);
    continue;
  }

  fbAttempts++;
  const form = new FormData();
  form.append('source', new Blob([photo.buf], { type: photo.type }), ({ 'image/png': 'photo.png', 'image/webp': 'photo.webp' })[photo.type] || 'photo.jpg');
  form.append('caption', caption);
  form.append('access_token', PAGE_TOKEN);

  const postRes = await fetch(`https://graph.facebook.com/v26.0/${PAGE_ID}/photos`, { method: 'POST', body: form });
  const postResult = await postRes.json();

  if (postResult.id) {
    posted.push(candidate.sku);
    fs.writeFileSync('./posted-log.json', JSON.stringify(posted, null, 2));
    console.log('Опубліковано:', candidate.n, '| фото:', photoUrl, '| посилання:', productUrl);
    process.exit(0);
  }

  console.error('Помилка публікації:', candidate.sku, '|', candidate.n, '|', JSON.stringify(postResult));
  if (FATAL_CODES.has(postResult?.error?.code)) process.exit(1);
}

console.error(`Не вдалося опублікувати жоден товар (перевірено фото: ${photoChecks}, спроб у Facebook: ${fbAttempts})`);
process.exit(1);
