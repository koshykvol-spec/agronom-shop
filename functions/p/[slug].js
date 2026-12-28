// Cloudflare Pages Function — серверна сторінка товару /p/<slug> з D1.
// Binding D1: env.DB

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function isWeight(p) {
  const n = (p.name || '').toLowerCase();
  return p.category === 'НАСІННЯ ВАГОВЕ' || n.includes(', кг') || n.includes(' ваговий') || n.endsWith(',кг');
}

// Google для JSON-LD Product.category офіційно приймає власну таксономію (не обов'язково
// свою англомовну), АЛЕ вимагає ієрархічного формату "Рівень1 > Рівень2 > ...".
// Наші p.category з D1 — пласкі однорівневі назви (АГРОХІМІКАТИ, КРАПЕЛЬНЕ ЗРОШУВАННЯ...) —
// саме це GSC й позначав як "Недійсне значення в полі category" (навіть коли поле не пусте).
const CATEGORY_HIERARCHY = {
  'АГРОХІМІКАТИ': 'Агротовари > Агрохімікати',
  'НАСІННЯ ІМПОРТНЕ': 'Агротовари > Насіння > Імпортне',
  'НАСІННЯ ВІТЧИЗНЯНЕ': 'Агротовари > Насіння > Вітчизняне',
  'НАСІННЯ ВАГОВЕ': 'Агротовари > Насіння > Вагове',
  'МАТЕРІАЛИ': 'Агротовари > Матеріали',
  'КРАПЕЛЬНЕ ЗРОШУВАННЯ': 'Агротовари > Полив > Крапельне зрошування',
  'ГРУНТ': 'Агротовари > Ґрунти та субстрати',
  'ГОРЩИКИ': 'Агротовари > Горщики та касети',
  'ПРОТИ КОМАХ': 'Агротовари > Засоби від шкідників > Проти комах',
  'ДЛЯ ТВАРИН': 'Агротовари > Товари для тварин',
  'РОЗСАДА': 'Агротовари > Розсада'
};
// Серверний рендер мінімального Markdown (дзеркало md-render.js), щоб опис був у HTML для Googlebot без JS.
function mdToHtml(md) {
  const inl = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
  const lines = String(md || '').split(/\r?\n/);
  let html = '', i = 0;
  while (i < lines.length) {
    const b = lines[i].trim();
    if (!b) { i++; continue; }
    if (/^### /.test(b)) { html += '<h4>' + esc(b.slice(4)) + '</h4>'; i++; continue; }
    if (/^## /.test(b))  { html += '<h3>' + esc(b.slice(3)) + '</h3>'; i++; continue; }
    if (/^# /.test(b))   { html += '<h3>' + esc(b.slice(2)) + '</h3>'; i++; continue; }
    if (/^- /.test(b)) {
      const items = [];
      while (i < lines.length && /^- /.test(lines[i].trim())) { items.push('<li>' + inl(lines[i].trim().replace(/^-\s*/, '')) + '</li>'); i++; }
      html += '<ul>' + items.join('') + '</ul>'; continue;
    }
    if (/^\d+\.\s/.test(b)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i].trim())) { items.push('<li>' + inl(lines[i].trim().replace(/^\d+\.\s*/, '')) + '</li>'); i++; }
      html += '<ol>' + items.join('') + '</ol>'; continue;
    }
    html += '<p>' + inl(b) + '</p>'; i++;
  }
  return html;
}

// Прибирає markdown-розмітку для meta/og/JSON-LD, де потрібен простий текст.
function mdToPlain(md) {
  return String(md || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/^\s*(?:-|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// <title> ≤ 70 символів (Bing Site Scan): додаємо суфікс лише якщо влізає, інакше — обрізаємо по слову з «…».
function buildTitle(base, suffix) {
  const MAX = 70;
  const n = String(base == null ? '' : base).trim();
  const full = n + suffix;
  if (full.length <= MAX) return full;
  if (n.length <= MAX) return n;
  const cut = n.slice(0, MAX - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > 40 ? cut.slice(0, sp) : cut).replace(/[\s,;:.\-–—]+$/, '') + '…';
}

function hierCategory(raw) {
  const v = (raw && String(raw).trim()) ? String(raw).trim() : '';
  if (!v) return undefined;
  return CATEGORY_HIERARCHY[v.toUpperCase()] || ('Агротовари > ' + v);
}

// Пул кандидатів «схожих товарів» для категорії насіння: [pid, name, slug, price, in_stock, group_id],
// у порядку індексу (in_stock DESC, pid). Один скан категорії раз на REL_POOL_TTL (Cache API, окремо на кожен
// дата-центр) замість скану на кожен перегляд сторінки; фільтрація й пріоритет культури — в JS.
const REL_POOL_TTL = 21600; // 6 год
async function relPool(env, category) {
  const cache = caches.default;
  const key = new Request('https://agronom.internal/rel-pool/' + encodeURIComponent(String(category || '')));
  const hit = await cache.match(key);
  if (hit) return await hit.json();
  const rows = (await env.DB.prepare(
    `SELECT pr.pid, COALESCE(NULLIF(c.display_name,''),pr.name) AS name, c.slug, pr.price, pr.in_stock, c.group_id
       FROM products pr JOIN product_content c ON c.pid=pr.pid
      WHERE pr.category=? AND c.visible=1
      ORDER BY pr.in_stock DESC, pr.pid LIMIT 3000`
  ).bind(category).all()).results || [];
  const pool = rows.map(r => [r.pid, r.name, r.slug, r.price, r.in_stock, r.group_id]);
  await cache.put(key, new Response(JSON.stringify(pool), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=' + REL_POOL_TTL }
  }));
  return pool;
}

// Кеш через Cache API + захист від збоїв D1.
// Pages Function виконується ПЕРЕД CDN-кешем, тому самого Cache-Control недостатньо.
//  - успішна відповідь кешується (TTL із заголовка) і ще раз як "запасна копія" на 7 днів;
//  - якщо D1 недоступна (виняток, 5xx або мітка x-degraded) — віддаємо запасну копію
//    (X-Cache: STALE, без кешування), а якщо її немає — чесний 503 + Retry-After;
//  - помилки та деградовані відповіді в кеш не потрапляють.
// opts: skipCache (не читати/не писати кеш), serveDegraded (за відсутності запасної копії
// віддати деградовану відповідь як є), errorBody/errorType (тіло 503).
async function cached(context, render, opts = {}) {
  const { request } = context;
  if (request.method !== 'GET') return render(context);
  const url = new URL(request.url);
  const cache = caches.default;
  const key = new Request(url.origin + url.pathname);
  const staleKey = new Request(url.origin + '/__stale' + url.pathname);
  const useCache = !opts.skipCache;

  if (useCache) {
    const hit = await cache.match(key);
    if (hit) {
      const r = new Response(hit.body, hit);
      r.headers.set('X-Cache', 'HIT');
      return r;
    }
  }

  let res = null;
  try { res = await render(context); } catch (e) { res = null; }
  const failed = !res || res.status >= 500 || res.headers.has('x-degraded');

  if (!failed) {
    const store = useCache && res.status === 200;
    if (store) {
      // ДІАГНОСТИКА джерела піків D1: кожен промах кешу = реальний рендер із запитами до D1. Видалити, коли причину встановлено.
      console.log(JSON.stringify({ t: 'miss', host: url.hostname, path: url.pathname, ua: (request.headers.get('user-agent') || '').slice(0, 120), ip: request.headers.get('cf-connecting-ip'), asn: request.cf && request.cf.asn }));
      context.waitUntil(cache.put(key, res.clone()));
      const copy = res.clone();
      const h = new Headers(copy.headers);
      h.set('cache-control', 'public, max-age=604800'); // запасна копія живе 7 днів
      context.waitUntil(cache.put(staleKey, new Response(copy.body, { status: 200, headers: h })));
    }
    res.headers.set('X-Cache', store ? 'MISS' : 'BYPASS');
    return res;
  }

  if (useCache) {
    const stale = await cache.match(staleKey);
    if (stale) {
      const r = new Response(stale.body, stale);
      r.headers.set('cache-control', 'no-store');
      r.headers.set('X-Cache', 'STALE');
      return r;
    }
  }
  if (res && res.status < 500 && opts.serveDegraded) {
    res.headers.delete('x-degraded');
    res.headers.set('cache-control', 'no-store');
    res.headers.set('X-Cache', 'BYPASS');
    return res;
  }
  return new Response(opts.errorBody || 'Сервіс тимчасово недоступний. Спробуйте за кілька хвилин.', {
    status: 503,
    headers: {
      'content-type': opts.errorType || 'text/plain; charset=utf-8',
      'retry-after': '300',
      'cache-control': 'no-store',
      'X-Cache': 'ERROR'
    }
  });
}

export async function onRequest(context) {
  // ?r=thanks|robot — повідомлення після форми відгуку: завжди свіжа відповідь без кешу
  const pageOpts = { errorBody: `<!DOCTYPE html><html lang="uk"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Тимчасово недоступно — Агроном</title></head><body style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 20px"><h1>Сторінка тимчасово недоступна</h1><p>Ми вже працюємо над цим. Спробуйте оновити сторінку за кілька хвилин або <a href="/katalog">відкрийте каталог</a>.</p></body></html>`, errorType: 'text/html; charset=utf-8' };
  if (new URL(context.request.url).searchParams.has('r')) return cached(context, renderProduct, { ...pageOpts, skipCache: true });
  return cached(context, renderProduct, pageOpts);
}

async function renderProduct(context) {
  const { params, env, request } = context;
  const slug = params.slug;
  const origin = new URL(request.url).origin;

  const p = await env.DB.prepare(
    `SELECT p.pid,p.sku,p.name,p.price,p.category,p.brand,p.in_stock,
            c.slug,c.annotation,c.keywords,c.meta_title,c.meta_desc,c.sale_price,c.sale_until,c.display_name,c.group_id,c.variant_label,c.image_ok,c.active_ingredient,c.dosage,c.divisible,c.divisor
       FROM products p JOIN product_content c ON c.pid=p.pid
      WHERE c.slug=? AND c.visible=1`
  ).bind(slug).first();

  if (!p) return new Response('Товар не знайдено', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

  const displayName = (p.display_name && String(p.display_name).trim()) ? String(p.display_name).trim() : p.name;

  let s_name = 'Агроном', s_city = 'м. Володимир', s_tskey = '', s_addr = '', s_phone = '063 462 52 06', s_viber = '';
  let seoReturnDays = 14, seoShipCost = 0;
  try {
    const ss = (await env.DB.prepare(`SELECT key,value FROM site_settings WHERE key IN ('name','city','turnstile_sitekey','address','phoneDisplay','viberPhone','seo_return_days','seo_ship_cost')`).all()).results || [];
    for (const r of ss) {
      if (r.key === 'name' && r.value) s_name = r.value;
      if (r.key === 'city' && r.value) s_city = r.value;
      if (r.key === 'turnstile_sitekey' && r.value) s_tskey = r.value;
      if (r.key === 'address' && r.value) s_addr = r.value;
      if (r.key === 'phoneDisplay' && r.value) s_phone = r.value;
      if (r.key === 'viberPhone' && r.value) s_viber = String(r.value).replace(/[^\d]/g, '');
      if (r.key === 'seo_return_days' && r.value) { const d = parseInt(r.value, 10); if (d > 0) seoReturnDays = d; }
      if (r.key === 'seo_ship_cost' && r.value !== undefined && r.value !== '') { const c = parseFloat(String(r.value).replace(',', '.')); if (!isNaN(c) && c >= 0) seoShipCost = c; }
    }
  } catch (e) {}

  let doseCalc = null;
  if (p.dosage) {
    const dm = String(p.dosage).replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*(мл|г|кг|л)\s*(?:на|\/|за|–|—|-|x|×)?\s*(\d+(?:\.\d+)?)\s*л/i);
    if (dm && parseFloat(dm[3]) > 0) doseCalc = { amount: parseFloat(dm[1]), unit: dm[2], per: parseFloat(dm[3]) };
  }

  let variantSelector = '';
  // Групи фасовок: усі варіанти мають canonical на основний (найменший pid), щоб Google бачив одну сторінку на сорт.
  let canonicalSlug = p.slug;
  if (p.group_id) {
    let sibs = [];
    try {
      sibs = (await env.DB.prepare(
        `SELECT c.pid, c.slug, c.variant_label, pr.price, pr.in_stock
           FROM products pr JOIN product_content c ON c.pid=pr.pid
          WHERE c.group_id=? AND c.visible=1 ORDER BY pr.price`
      ).bind(p.group_id).all()).results || [];
    } catch (e) {}
    if (sibs.length > 1) {
      const mainSib = sibs.reduce((m, x) => (x.slug && (!m || x.pid < m.pid) ? x : m), null);
      if (mainSib) canonicalSlug = mainSib.slug;
      variantSelector = '<div style="margin:10px 0 6px"><div style="font-size:.85rem;color:#777;margin-bottom:6px">Фасовка <span style="color:#aaa">(ціна за варіант):</span></div><div style="display:flex;flex-wrap:wrap;gap:8px">'
        + sibs.map(s => {
            const cur = s.slug === p.slug, oos = s.in_stock === 0;
            const st = `display:inline-flex;flex-direction:column;align-items:center;line-height:1.25;padding:7px 13px;border-radius:8px;border:2px solid ${cur ? '#2d6a2d' : '#ccc'};text-decoration:none;${cur ? 'background:#2d6a2d;color:#fff;' : 'color:#222;'}${oos ? 'opacity:.5;' : ''}`;
            const lbl = `<b style="font-size:.92rem">${esc(s.variant_label || '—')}${oos ? ' ✕' : ''}</b>`;
            const pr = `<span style="font-size:.78rem;${cur ? 'color:#dfeede;' : 'color:#2d6a2d;'}font-weight:700">${oos ? 'немає' : (Number(s.price).toFixed(2) + ' грн')}</span>`;
            return cur ? `<span style="${st}">${lbl}${pr}</span>` : `<a href="/p/${esc(s.slug)}" style="${st}">${lbl}${pr}</a>`;
          }).join('')
        + '</div></div>';
    }
  }

  const imgsAll = (await env.DB.prepare(
    `SELECT path FROM product_images WHERE pid=? ORDER BY sort, id`
  ).bind(p.pid).all()).results || [];
  let imgList = imgsAll.map(r => r.path).filter(Boolean);
  if ((imgList.length === 0 || p.image_ok !== 1) && p.group_id) {
    const sib = await env.DB.prepare(
      `SELECT i.path FROM product_images i JOIN product_content c ON c.pid=i.pid
        WHERE c.group_id=? AND c.image_ok=1 AND i.path<>'' ORDER BY i.sort, i.id LIMIT 1`
    ).bind(p.group_id).first();
    if (sib && sib.path) imgList = [sib.path];
  }
  const img = imgList[0] || '';
  // encodeURI НЕ кодує "( ) , '" (вважає їх "безпечними" за RFC 3986) — а саме ці символи
  // трапляються в назвах файлів фото (напр. "Краспедія Соларіс 0,1г (GL Seeds).webp"),
  // через що Google Search Console відхиляв image-URL як недійсні. Кодуємо кожен сегмент шляху окремо.
  const toAbs = pth => {
    if (!pth) return pth;
    if (pth.startsWith('http')) return pth;
    const clean = pth.replace(/^\/+/, '');
    const encoded = clean.split('/').map(seg => encodeURIComponent(seg)).join('/');
    return origin + '/' + encoded;
  };
  const imgAbs = img ? toAbs(img) : (origin + '/android-chrome-512x512.png');

  const weight = isWeight(p);
  const inStock = p.in_stock !== 0;
  const price = (typeof p.price === 'number') ? p.price.toFixed(2) : '';
  const today = new Date().toISOString().slice(0, 10);
  const onSale = p.sale_price != null && p.sale_price > 0 && p.sale_price < (p.price || Infinity) && (!p.sale_until || p.sale_until >= today);
  const effPrice = onSale ? p.sale_price : p.price;
  const fmtD = d => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ''); return m ? m[3] + '.' + m[2] + '.' + m[1] : ''; };
  const priceHtml = onSale
    ? `<span style="color:#999;text-decoration:line-through;font-size:1rem;font-weight:400;">${Number(p.price).toFixed(2)} грн</span> <span style="color:#c0392b;">${Number(p.sale_price).toFixed(2)} грн</span>${weight ? ' <small>/кг</small>' : ''} <span style="background:#ff7a00;color:#fff;border-radius:8px;padding:2px 9px;font-size:.72rem;font-weight:800;vertical-align:middle;white-space:nowrap;">🏷️ Акція${p.sale_until ? (' до ' + fmtD(p.sale_until)) : ''}</span>`
    : `${price} грн${weight ? ' <small>/кг</small>' : ''}`;
  const title = buildTitle(p.meta_title || displayName, p.meta_title ? '' : ' — ' + s_name + ', ' + s_city);
  const desc = (p.meta_desc || mdToPlain(p.annotation) || (displayName + '. Купити в інтернет-магазині ' + s_name + ', ' + s_city + '.')).slice(0, 300);
  const canonical = origin + '/p/' + canonicalSlug;
  const selfUrl = origin + '/p/' + p.slug;
  let catKey = '';
  try {
    const ck = await env.DB.prepare(`SELECT key FROM categories WHERE db_name=? LIMIT 1`).bind(p.category).first();
    if (ck && ck.key) catKey = ck.key;
  } catch (e) {}
  const catUrl = catKey ? ('/category?cat=' + catKey) : '/';

  const ldImages = imgList.map(toAbs).filter(u => u && u.startsWith('http'));
  const ldDesc = (mdToPlain(p.annotation) || p.meta_desc || (displayName + '. Купити в інтернет-магазині ' + s_name + ', ' + s_city + '.')).slice(0, 500);

  const rawMpn = (p.sku && String(p.sku).trim()) ? String(p.sku).trim() : slug;
  const safeMpn = rawMpn ? rawMpn.slice(0, 70) : undefined;
  const hasBrand = !!(p.brand && String(p.brand).trim());
  // Google вимагає brand+mpn (або gtin) для "глобального ідентифікатора" товару.
  // Коли бренду немає (розфасовка/вагові товари без виробника на етикетці) — офіційний
  // спосіб Google прибрати попередження "Немає глобального ідентифікатора":
  // additionalProperty identifier_exists=false замість вигаданого бренду.
  const identifierAdditionalProperty = hasBrand
    ? undefined
    : [{ '@type': 'PropertyValue', name: 'identifier_exists', value: 'no' }];

  const offer = {
    '@type': 'Offer', price: effPrice, priceCurrency: 'UAH', url: canonical,
    priceValidUntil: (onSale && p.sale_until) ? p.sale_until : undefined,
    availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'
  };
  // Повернення та доставка — лише для товарів у наявності (для OutOfStock GSC дає помилку)
  if (inStock) {
    offer.hasMerchantReturnPolicy = {
      '@type': 'MerchantReturnPolicy',
      applicableCountry: 'UA',
      returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
      merchantReturnDays: seoReturnDays,
      returnMethod: 'https://schema.org/ReturnByMail',
      returnFees: 'https://schema.org/FreeReturn'
    };
    offer.shippingDetails = {
      '@type': 'OfferShippingDetails',
      shippingRate: { '@type': 'MonetaryAmount', value: seoShipCost, currency: 'UAH' },
      shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'UA' },
      deliveryTime: {
        '@type': 'ShippingDeliveryTime',
        handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
        transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' }
      }
    };
  }

  const jsonld = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: displayName,
    sku: (p.sku && String(p.sku).trim()) ? String(p.sku).trim() : undefined,
    mpn: safeMpn,
    // Порожній/NULL category в D1 інакше потрапляв у JSON-LD як null → GSC "Недійсне значення в полі category".
    category: hierCategory(p.category),
    brand: hasBrand ? { '@type': 'Brand', name: p.brand } : undefined,
    additionalProperty: identifierAdditionalProperty,
    image: ldImages.length ? ldImages : undefined,
    description: ldDesc,
    offers: offer
  };

  let reviews = [];
  try { reviews = (await env.DB.prepare(`SELECT name,rating,text,img,created_at FROM reviews WHERE pid=? AND approved=1 ORDER BY id DESC LIMIT 30`).bind(p.pid).all()).results || []; } catch(e){}
  // Тільки відгуки з валідною оцінкою 1-5 йдуть у структуровані дані — reviewRating.ratingValue=0/null
  // Google трактує як недійсне значення (не просто попередження).
  const ratedReviews = reviews.filter(r => Number(r.rating) >= 1 && Number(r.rating) <= 5);
  const revCount = ratedReviews.length;
  const revAvg = revCount ? (ratedReviews.reduce((a,r)=>a+Number(r.rating),0)/revCount) : 0;
  if (revCount){
    jsonld.aggregateRating = { '@type':'AggregateRating', ratingValue: Math.round(revAvg*10)/10, reviewCount: revCount };
    jsonld.review = ratedReviews.slice(0,5).map(r=>({ '@type':'Review', author:{ '@type':'Person', name:r.name||'Покупець' }, reviewRating:{ '@type':'Rating', ratingValue:Number(r.rating), bestRating:5 }, reviewBody:(r.text||'').slice(0,500) }));
  }
  let related = [];
  try {
    // Для насіння першими показуємо ту саму культуру (перше слово назви: «Базилік», «Томат»…),
    // решту місць добираємо з тієї ж категорії. Для інших категорій порядок не змінюється (pattern '' нічого не матчить).
    const isSeed = /НАСІННЯ/i.test(String(p.category || ''));
    const firstWord = String(displayName || '').trim().split(/\s+/)[0].replace(/[%_]/g, '');
    const cultureLike = (isSeed && firstWord.length >= 3) ? (firstWord + ' %') : '';
    // ВАЖЛИВО (D1 rows read): ORDER BY, що починається з CASE/LIKE-виразу, не може використати індекс —
    // SQLite читав і сортував УСЮ категорію на кожен запит (≈1800 рядків × 5000 викликів = 9M/добу).
    // Тому ORDER BY лишаємо строго по індексу idx_products_cat_stock_pid (category, in_stock DESC, pid).
    // УВАГА: окремий запит із `LIKE` у WHERE для насіння теж сканував усю категорію (≈1000 рядків на виклик,
    // 733 виклики за ніч ≈ 760k рядків), а вікно перших N кандидатів без LIKE губило культуру (для томата
    // показувались айстри). Тому для насіння — кешований пул категорії (relPool) і відбір у JS.
    const relSql = (extraWhere, limit) =>
      `WITH picked AS (
         SELECT pr.pid AS pid, COALESCE(NULLIF(c.display_name,''),pr.name) AS name, c.slug, pr.price, pr.in_stock
           FROM products pr JOIN product_content c ON c.pid=pr.pid
          WHERE pr.category=? AND c.visible=1 AND pr.pid<>? AND (?='' OR c.group_id IS NULL OR c.group_id<>?)${extraWhere}
          ORDER BY pr.in_stock DESC, pr.pid LIMIT ${limit}
       )
       SELECT picked.*, (SELECT path FROM product_images i WHERE i.pid=picked.pid ORDER BY sort LIMIT 1) AS img
         FROM picked`;
    const baseBind = [p.category, p.pid, p.group_id||'', p.group_id||''];
    if (cultureLike) {
      const pool = await relPool(env, p.category);
      const gid = p.group_id || '';
      const cul = firstWord.toLowerCase() + ' ';
      const same = [], other = [];
      for (const r of pool) {
        if (r[0] === p.pid || (gid && r[5] === gid)) continue;   // не цей товар і не та сама група фасовок
        if (String(r[1] || '').toLowerCase().startsWith(cul)) { same.push(r); if (same.length >= 8) break; }
        else if (other.length < 8) other.push(r);
      }
      related = same.concat(other).slice(0, 8).map(r => ({ pid: r[0], name: r[1], slug: r[2], price: r[3], in_stock: r[4], img: null }));
      if (related.length) {
        const ph = related.map(() => '?').join(',');
        const imgs = (await env.DB.prepare(`SELECT pid, path FROM product_images WHERE pid IN (${ph}) ORDER BY pid, sort, id`)
          .bind(...related.map(r => r.pid)).all()).results || [];
        const first = {};
        for (const im of imgs) if (!(im.pid in first)) first[im.pid] = im.path;
        for (const r of related) r.img = first[r.pid] || null;
      }
    } else {
      related = (await env.DB.prepare(relSql('', 8)).bind(...baseBind).all()).results || [];
    }
  } catch(e){}

  let analogs = [];
  const aing = (p.active_ingredient || '').trim();
  if (aing) {
    try {
      analogs = (await env.DB.prepare(
        `SELECT pr.pid AS pid, COALESCE(NULLIF(c.display_name,''),pr.name) AS name, c.slug, pr.price, pr.in_stock,
                (SELECT path FROM product_images i WHERE i.pid=pr.pid ORDER BY sort LIMIT 1) AS img
           FROM products pr JOIN product_content c ON c.pid=pr.pid
          WHERE c.active_ingredient=? AND c.visible=1 AND pr.pid<>? AND (?='' OR c.group_id IS NULL OR c.group_id<>?)
          ORDER BY pr.price LIMIT 12`
      ).bind(aing, p.pid, p.group_id||'', p.group_id||'').all()).results || [];
    } catch(e){}
  }

  const toSrc = pth => pth.startsWith('http') ? pth : '/' + pth.replace(/^\//, '');
  const mainSrc = img ? toSrc(img) : '';
  const thumbs = imgList.length > 1
    ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        ${imgList.map((pth, i) => `<img src="${esc(toSrc(pth))}" alt="${esc(displayName)} — фото ${i + 1}" loading="lazy" onclick="var m=document.getElementById('pmain');m.src=this.src;m.style.display='';m.nextElementSibling.style.display='none';this.parentElement.querySelectorAll('img').forEach(function(t){t.style.borderColor='#ddd'});this.style.borderColor='var(--green)'" style="width:68px;height:68px;object-fit:contain;background:#f6f6f6;border:2px solid ${i === 0 ? 'var(--green)' : '#ddd'};border-radius:8px;cursor:pointer">`).join('')}
      </div>`
    : '';
  const imgHtml = mainSrc
    ? `<img id="pmain" src="${esc(mainSrc)}" alt="${esc(displayName)}" style="width:100%;max-height:min(360px,45vh);object-fit:contain;border-radius:12px;background:#f6f6f6;" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
       <div style="display:none;aspect-ratio:4/3;background:#eef5ee;align-items:center;justify-content:center;font-size:3rem;border-radius:12px;">🧪</div>
       ${thumbs}`
    : `<div style="aspect-ratio:4/3;background:#eef5ee;display:flex;align-items:center;justify-content:center;font-size:3rem;border-radius:12px;">🧪</div>`;

  const divisible = p.divisible && Number(p.divisible) === 1;
  const divisor = divisible && p.divisor ? Number(p.divisor) : null;

  const divStep = divisor || 1;
  const divBlock = divisible && divisor ? `
    <div style="display:flex;align-items:center;gap:8px;margin:8px 0 14px;flex-wrap:wrap;">
      <span style="color:#555;font-size:.95rem;">Кількість (кратно ${divStep}):</span>
      <div style="display:flex;align-items:center;border:2px solid var(--green);border-radius:8px;overflow:hidden;">
        <button type="button" onclick="pqtyChange(-1)" style="width:36px;height:38px;background:#f0f7f0;border:none;font-size:1.3rem;cursor:pointer;font-weight:bold;color:var(--green)">&#8722;</button>
        <input id="pqty" type="number" value="${divStep}" step="${divStep}" min="${divStep}" style="width:70px;padding:6px 4px;border:none;border-left:1px solid #cde8cd;border-right:1px solid #cde8cd;font-weight:bold;text-align:center;font-size:1rem;">
        <button type="button" onclick="pqtyChange(1)" style="width:36px;height:38px;background:#f0f7f0;border:none;font-size:1.3rem;cursor:pointer;font-weight:bold;color:var(--green)">+</button>
      </div>
    </div>` : '';

  const addBlock = !inStock
    ? `<div class="oos-badge" style="max-width:320px;">Немає в наявності</div>`
    : (weight
      ? `<div style="display:flex;align-items:center;gap:8px;margin:8px 0 14px;">
           <span>Кількість:</span>
           <input id="pqty" type="number" value="1" step="0.5" min="0.5" style="width:90px;padding:8px;border:2px solid var(--green);border-radius:8px;font-weight:bold;text-align:center;"> кг
         </div>
         <button class="btn" id="addbtn" onclick="addToCart()" style="max-width:320px;">🛒 Додати в кошик</button>`
      : `${divBlock}<button class="btn" id="addbtn" onclick="addToCart()" style="max-width:320px;">🛒 Додати в кошик</button>`);

  const stars = n => { var f = Math.round(n); return '★★★★★'.slice(0, f) + '☆☆☆☆☆'.slice(0, 5 - f); };
  const rq = new URL(request.url).searchParams.get('r');
  const thanks = (rq === 'thanks');
  const robot = (rq === 'robot');
  const reviewsHtml = `<section style="margin-top:34px;max-width:760px">
    <h2 style="font-size:1.2rem">Відгуки${revCount ? ` <span style="color:#f5a623">${stars(revAvg)}</span> ${revAvg.toFixed(1)} · ${revCount}` : ''}</h2>
    ${thanks ? '<div style="background:#eef6ee;border:1px solid #cfe3c0;border-radius:8px;padding:10px;margin:10px 0;color:var(--green)">✅ Дякуємо! Відгук зʼявиться після перевірки.</div>' : ''}
    ${robot ? '<div style="background:#fdecea;border:1px solid #f5b7b1;border-radius:8px;padding:10px;margin:10px 0;color:#922">⚠️ Не вдалося підтвердити, що ви не робот. Спробуйте ще раз.</div>' : ''}
    ${revCount ? reviews.map(r => `<div style="border-top:1px solid #eee;padding:10px 0"><div style="font-weight:700">${esc(r.name || 'Покупець')} <span style="color:#f5a623">${stars(r.rating)}</span> <span style="color:#aaa;font-size:.8rem">${esc(r.created_at || '')}</span></div><div style="color:#444;margin-top:3px;white-space:pre-wrap">${esc(r.text)}</div></div>`).join('') : ''}
    <a href="#leave-review" style="display:flex;align-items:center;gap:10px;margin:14px 0 4px;background:linear-gradient(135deg,#fff8e6,#fffdf7);border:1px solid #f0d98a;border-radius:10px;padding:12px 14px;text-decoration:none;color:#7a5b00">
      <span style="font-size:1.6rem">⭐</span>
      <span><b>${revCount ? 'Купували цей товар?' : 'Будьте першим!'}</b> Поділіться враженням — це 20 секунд і допоможе іншим садівникам. <b style="color:var(--green)">✍️ Написати відгук →</b></span>
    </a>
    <form id="leave-review" method="POST" action="/api/review" style="margin-top:8px;background:#fafcf8;border:1px solid #e3e9e0;border-radius:10px;padding:14px;scroll-margin-top:80px">
      <input type="hidden" name="pid" value="${p.pid}"><input type="hidden" name="slug" value="${esc(p.slug)}">
      <div style="font-weight:700;margin-bottom:8px">Залишити відгук</div>
      <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <input name="name" placeholder="Ваше імʼя" maxlength="80" style="padding:8px;border:1px solid #ccc;border-radius:6px">
        <label>Оцінка: <select name="rating" style="padding:8px;border:1px solid #ccc;border-radius:6px"><option value="5">★★★★★</option><option value="4">★★★★☆</option><option value="3">★★★☆☆</option><option value="2">★★☆☆☆</option><option value="1">★☆☆☆☆</option></select></label>
      </div>
      <textarea name="text" required placeholder="Ваш відгук про товар" maxlength="2000" rows="3" style="width:100%;margin-top:8px;padding:8px;border:1px solid #ccc;border-radius:6px;box-sizing:border-box"></textarea>
      ${s_tskey ? `<div class="cf-turnstile" data-sitekey="${esc(s_tskey)}" style="margin-top:8px"></div>` : ''}
      <button type="submit" style="margin-top:8px;background:var(--green);color:#fff;border:0;padding:9px 16px;border-radius:8px;font-weight:700;cursor:pointer">Надіслати відгук</button>
    </form>${s_tskey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  </section>`;
  const relCard = (r, fallbackIco) => {
    const ri = r.img ? toSrc(r.img) : '';
    const oos = r.in_stock === 0;
    const addBtn = oos
      ? `<div class="rc-oos">Немає в наявності</div>`
      : `<button type="button" class="rc-add" data-n="${esc(r.name)}" data-p="${Number(r.price) || 0}" data-pid="${r.pid != null ? r.pid : ''}" onclick="addRel(this)">🛒 У кошик</button>`;
    return `<div class="rel-card" data-n="${esc(r.name)}">
      <span class="rel-badge"></span>
      <a href="/p/${esc(r.slug)}">
        <div class="rc-img">${ri ? `<img src="${esc(ri)}" alt="${esc(r.name)}" loading="lazy">` : fallbackIco}</div>
        <div class="rc-name">${esc(r.name)}</div>
        <div class="rc-price">${r.price != null ? Number(r.price).toFixed(2) + ' грн' : ''}</div>
      </a>${addBtn}</div>`;
  };
  const analogsHtml = analogs.length ? `<section style="margin-top:34px"><h2 style="font-size:1.2rem">Аналоги <span style="font-weight:400;color:#777;font-size:.9rem">(${aing.indexOf(' + ') >= 0 ? 'діючі речовини' : 'діюча речовина'}: ${esc(aing)})</span></h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-top:10px">
    ${analogs.map(r => relCard(r, '🧪')).join('')}
    </div></section>` : '';
  const relatedHtml = related.length ? `<section style="margin-top:34px"><h2 style="font-size:1.2rem">Схожі товари</h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-top:10px">
    ${related.map(r => relCard(r, '🛒')).join('')}
    </div></section>` : '';

  const bcItems = [{ '@type': 'ListItem', position: 1, name: 'Каталог', item: origin + '/' }];
  if (p.category) bcItems.push({ '@type': 'ListItem', position: 2, name: p.category, item: origin + catUrl });
  bcItems.push({ '@type': 'ListItem', position: bcItems.length + 1, name: displayName, item: canonical });
  const breadcrumbLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: bcItems };

  const shTg = 'https://t.me/share/url?url=' + encodeURIComponent(selfUrl) + '&text=' + encodeURIComponent(displayName);
  const shVb = 'viber://forward?text=' + encodeURIComponent(displayName + ' — ' + selfUrl);
  const shFb = 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(selfUrl);
  const shareBlock = `<div style="position:relative;display:inline-block;margin:0 0 12px">
    <button type="button" id="share-btn" onclick="shareProduct(event)" aria-haspopup="true" style="display:inline-flex;align-items:center;gap:6px;background:#fff;border:1.5px solid #cfe3cf;color:var(--green);font-weight:700;font-size:.85rem;padding:6px 14px;border-radius:18px;cursor:pointer">↗ Поділитися</button>
    <div id="share-menu" style="display:none;position:absolute;z-index:30;left:0;top:112%;background:#fff;border:1px solid #cfe3cf;border-radius:10px;box-shadow:0 6px 18px rgba(0,0,0,.14);padding:6px;min-width:200px">
      <a href="${shTg}" target="_blank" rel="noopener" style="display:block;padding:8px 10px;color:#0088cc;text-decoration:none;border-radius:6px">✈️ Telegram</a>
      <a href="${shVb}" style="display:block;padding:8px 10px;color:#7360f2;text-decoration:none;border-radius:6px">📲 Viber</a>
      <a href="${shFb}" target="_blank" rel="noopener" style="display:block;padding:8px 10px;color:#1877f2;text-decoration:none;border-radius:6px">f&nbsp; Facebook</a>
      <a href="#" id="share-copy" onclick="shareCopy(event)" style="display:block;padding:8px 10px;color:#444;text-decoration:none;border-radius:6px">🔗 Копіювати посилання</a>
    </div>
  </div>`;

  const html = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="product">
<meta property="og:title" content="${esc(displayName)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(imgAbs)}">
<meta property="og:url" content="${esc(canonical)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(displayName)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(imgAbs)}">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#2d6a2d">
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css?v=20261228b">
<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd).replace(/</g, '\\u003c')}</script>
<style>
/* ── Сторінка товару ───────────────────────────────── */
.p-layout   { display:grid; grid-template-columns:1fr; gap:28px; align-items:start; margin-top:16px; }
@media(min-width:600px){ .p-layout { grid-template-columns:minmax(260px,2fr) 3fr; } }

.p-gallery img { width:100%; max-height:360px; object-fit:contain; border-radius:14px; background:#f6f6f6; display:block; }
.p-gallery .no-img { aspect-ratio:4/3; background:#eef5ee; display:flex; align-items:center; justify-content:center; font-size:3rem; border-radius:14px; }
.p-thumbs  { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
.p-thumbs img { width:64px; height:64px; object-fit:contain; background:#f6f6f6; border:2px solid #ddd; border-radius:8px; cursor:pointer; transition:border-color .15s; }
.p-thumbs img.active { border-color:var(--green); }
#pmain { cursor:zoom-in; }
/* Лайтбокс: збільшення фото по кліку */
.lb { position:fixed; inset:0; z-index:10000; background:rgba(0,0,0,.88); display:flex; align-items:center; justify-content:center; touch-action:pinch-zoom; overflow:hidden; }
.lb[hidden] { display:none; }
.lb-img { max-width:94vw; max-height:88vh; object-fit:contain; border-radius:6px; background:#fff; cursor:zoom-in; transition:transform .2s; user-select:none; -webkit-user-drag:none; }
.lb-img.zoomed { transform:scale(2.2); cursor:zoom-out; }
.lb button { position:absolute; border:0; background:rgba(255,255,255,.18); color:#fff; font-size:1.7rem; width:46px; height:46px; border-radius:50%; cursor:pointer; line-height:1; padding:0; }
.lb button:hover, .lb button:focus-visible { background:rgba(255,255,255,.34); }
.lb-close { top:14px; right:14px; }
.lb-prev { left:14px; top:50%; transform:translateY(-50%); }
.lb-next { right:14px; top:50%; transform:translateY(-50%); }
.lb-count { position:absolute; bottom:14px; left:50%; transform:translateX(-50%); color:#fff; font-size:.9rem; }

.p-info    { display:flex; flex-direction:column; gap:0; }
.p-brand   { text-transform:uppercase; color:#aaa; font-size:.75rem; letter-spacing:.08em; margin-bottom:4px; }
.p-title   { font-size:1.45rem; font-weight:800; color:var(--text); line-height:1.25; margin:0 0 10px; }
.p-price   { font-size:1.7rem; font-weight:800; color:var(--green); margin:0 0 6px; line-height:1.2; }
.p-price .old { font-size:1rem; font-weight:400; color:#aaa; text-decoration:line-through; margin-right:6px; }
.p-price .sale-val { color:#c0392b; }
.sale-badge { display:inline-block; background:#ff7a00; color:#fff; border-radius:8px; padding:2px 10px; font-size:.7rem; font-weight:800; vertical-align:middle; white-space:nowrap; margin-left:6px; }
.p-stock   { display:inline-flex; align-items:center; gap:5px; font-size:.82rem; font-weight:700; padding:4px 12px; border-radius:20px; margin-bottom:12px; }
.p-stock.in  { background:#d4edda; color:#155724; }
.p-stock.out { background:#f8d7da; color:#721c24; }

.p-add-row { display:flex; flex-direction:column; gap:8px; margin-bottom:14px; }
.p-qty     { display:flex; align-items:center; gap:0; border:2px solid var(--green); border-radius:10px; overflow:hidden; width:fit-content; }
.p-qty button { width:38px; height:40px; background:#f0f7f0; border:none; font-size:1.25rem; cursor:pointer; color:var(--green); font-weight:700; }
.p-qty input  { width:72px; height:40px; border:none; border-left:1px solid #cde8cd; border-right:1px solid #cde8cd; text-align:center; font-weight:700; font-size:1rem; font-family:inherit; }
.p-qty-label  { font-size:.88rem; color:#555; }

.p-cta     { display:flex; flex-direction:column; gap:10px; }
.p-cta .btn { width:100%; max-width:320px; font-size:1rem; padding:13px 0; text-align:center; border-radius:10px; }
.p-after   { display:none; flex-wrap:wrap; gap:10px; align-items:center; margin-top:4px; }
.p-after .btn { max-width:220px; font-size:.9rem; padding:10px 0; text-decoration:none; text-align:center; }
.p-after .go  { color:var(--green); font-weight:700; text-decoration:none; font-size:.9rem; }

.p-delivery { background:#f1f7ee; border:1px solid #d4e8d4; border-radius:12px; padding:13px 15px; margin-top:16px; font-size:.86rem; line-height:1.85; color:#2c3e2c; }
.p-delivery b { color:#1a3e1a; }
.p-delivery a { color:var(--green); font-weight:700; text-decoration:none; }

/* ── Поділитися ── */
.share-wrap { position:relative; display:inline-block; margin-bottom:12px; }
.share-btn  { display:inline-flex; align-items:center; gap:5px; background:#fff; border:1.5px solid #cfe3cf; color:var(--green); font-weight:700; font-size:.82rem; padding:5px 13px; border-radius:18px; cursor:pointer; }
.share-menu { display:none; position:absolute; z-index:30; left:0; top:110%; background:#fff; border:1px solid #d4e8d4; border-radius:10px; box-shadow:0 6px 20px rgba(0,0,0,.13); padding:5px; min-width:200px; }
.share-menu a { display:block; padding:8px 10px; text-decoration:none; border-radius:6px; font-size:.88rem; }

/* ── Секції опису ── */
.p-section  { margin-top:28px; max-width:760px; }
.p-section h2 { font-size:1.05rem; font-weight:800; color:var(--text); border-bottom:2px solid #e6f0e6; padding-bottom:6px; margin:0 0 12px; }

.p-desc     { font-size:.96rem; line-height:1.75; color:#333; }
.p-desc h1,.p-desc h2,.p-desc h3 { font-size:1rem; font-weight:700; margin:10px 0 4px; color:#1a3e1a; }
.p-desc ul  { padding-left:1.3em; margin:6px 0; }
.p-desc li  { margin-bottom:3px; }
.p-desc p   { margin:0 0 8px; }
.p-ai       { display:inline-flex; align-items:center; gap:8px; background:#eef5ee; border:1px solid #cde8cd; border-radius:8px; padding:7px 13px; font-size:.88rem; color:#1a3e1a; }
.p-ai strong { color:var(--green); }

.p-dosage   { background:#fff9e6; border:1px solid #f0e0b0; border-radius:12px; padding:14px 16px; font-size:.92rem; line-height:1.65; color:#5a4a1a; }
.p-dosage .dose-text { margin-bottom:8px; }
.p-dose-calc { display:none; align-items:center; gap:8px; flex-wrap:wrap; margin-top:8px; font-size:.9rem; }
.p-dose-calc input { width:64px; padding:5px 6px; border:1.5px solid #d4b96a; border-radius:6px; text-align:center; font-weight:700; font-size:.92rem; font-family:inherit; }
.p-dose-calc .result { font-weight:700; color:var(--green); font-size:1.05rem; }

/* ── Варіанти фасовок ── */
.p-variants      { display:flex; flex-wrap:wrap; gap:8px; margin:4px 0 14px; }
.p-variants a,
.p-variants > span { display:inline-flex; flex-direction:column; align-items:center; padding:7px 14px; border-radius:9px; border:2px solid #ccc; text-decoration:none; line-height:1.25; }
.p-variants > span { border-color:#2d6a2d; background:#2d6a2d; color:#fff; }
.p-variants a    { color:#222; }
.p-variants a:hover { border-color:#2d6a2d; }
.p-variants .v-price { font-size:.75rem; font-weight:700; color:#2d6a2d; margin-top:2px; }
.p-variants > span .v-price { color:#dfeede; }
.p-variants .oos { opacity:.5; }

/* ── Картки аналогів/супутніх ── */
.rel-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(148px,1fr)); gap:12px; margin-top:12px; }
.rel-card { position:relative; border:1px solid #eee; border-radius:10px; padding:10px; transition:box-shadow .15s; }
.rel-card:hover { box-shadow:0 2px 12px rgba(0,0,0,.1); }
.rel-card a   { text-decoration:none; color:var(--text); display:block; }
.rel-card .rc-img { aspect-ratio:1; background:#f6f6f6; border-radius:8px; overflow:hidden; display:flex; align-items:center; justify-content:center; font-size:1.6rem; }
.rel-card .rc-img img { width:100%; height:100%; object-fit:contain; }
.rel-card .rc-name  { font-size:.82rem; margin-top:6px; line-height:1.3; }
.rel-card .rc-price { font-weight:700; color:var(--green); font-size:.88rem; margin-top:3px; }
.rel-card .rc-add   { width:100%; margin-top:8px; background:var(--green); color:#fff; border:0; padding:7px; border-radius:7px; font-weight:700; font-size:.8rem; cursor:pointer; }
.rel-card .rc-oos   { text-align:center; font-size:.77rem; color:#aaa; margin-top:7px; }
.rel-badge { display:none; position:absolute; top:6px; left:6px; background:#ff7a00; color:#fff; border:2px solid #fff; border-radius:12px; padding:2px 8px; font-size:.78rem; font-weight:800; box-shadow:0 2px 6px rgba(0,0,0,.25); z-index:2; pointer-events:none; }

/* ── Відгуки ── */
.p-review-card { border-top:1px solid #eee; padding:12px 0; }
.p-review-card .rc-author { font-weight:700; font-size:.92rem; }
.p-review-card .rc-stars  { color:#f5a623; margin:0 4px; }
.p-review-card .rc-date   { color:#aaa; font-size:.78rem; }
.p-review-card .rc-text   { margin-top:6px; font-size:.9rem; line-height:1.6; color:#444; white-space:pre-wrap; }
.p-review-card .rc-photo  { display:block; margin-top:8px; max-width:180px; max-height:180px; border-radius:8px; object-fit:cover; border:1px solid #eee; }
.p-review-form .rf-photo-label { display:block; margin-top:10px; font-size:.85rem; color:#666; }
.p-review-form .rf-photo-label input[type=file] { display:block; margin-top:5px; font-size:.85rem; }
.p-review-cta  { display:flex; align-items:center; gap:12px; background:linear-gradient(135deg,#fff8e6,#fffdf7); border:1px solid #f0d98a; border-radius:10px; padding:12px 14px; text-decoration:none; color:#7a5b00; margin:14px 0 6px; }
.p-review-cta .ico { font-size:1.5rem; flex-shrink:0; }
.p-review-form { background:#fafcf8; border:1px solid #e3e9e0; border-radius:12px; padding:16px; scroll-margin-top:80px; }
.p-review-form .rf-title { font-weight:700; margin-bottom:10px; }
.p-review-form .rf-row   { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
.p-review-form input[type=text],
.p-review-form select     { padding:9px 11px; border:1.5px solid #ccc; border-radius:8px; font-family:inherit; font-size:.9rem; }
.p-review-form textarea   { width:100%; padding:9px 11px; border:1.5px solid #ccc; border-radius:8px; font-family:inherit; font-size:.9rem; box-sizing:border-box; resize:vertical; }
.p-review-form .rf-submit { margin-top:10px; background:var(--green); color:#fff; border:0; padding:10px 20px; border-radius:8px; font-weight:700; font-size:.95rem; cursor:pointer; }
</style>
</head>
<body>
<a href="#main" class="skip-link">Перейти до вмісту</a>
<header><nav>
  <a href="/" class="logo">АГРОНОМ</a>
  <a href="/protection_schemes" class="nav-link">🌿 Порадник</a>
  <a href="/account.html" class="nav-link" id="nav-account-link">👤 Кабінет</a>
  <div class="nav-right">
    <a href="tel:+380634625206" data-site-phone class="nav-phone">м. Володимир<br><strong>063 462 52 06</strong></a>
    <a href="tel:+380634625206" data-site-call class="nav-call" aria-label="Подзвонити в магазин">☎ Подзвонити</a>
  </div>
</nav></header>

<main id="main" class="container" style="max-width:920px;">

  <!-- Хлібні крихти -->
  <nav class="breadcrumb" aria-label="Навігація" style="font-size:.83rem;color:#666;margin:12px 0 0;background:#fff;padding:4px 0;">
    <a href="/" style="color:#2d6a2d;text-decoration:none;">Каталог</a> ›
    <a href="${esc(catUrl)}" style="color:#2d6a2d;text-decoration:none;">${esc(p.category || '')}</a> ›
    <span style="color:#666;">${esc(displayName)}</span>
  </nav>

  <!-- Основний грід: фото | інфо -->
  <div class="p-layout">

    <!-- Галерея -->
    <div class="p-gallery">
      ${mainSrc
        ? `<img id="pmain" src="${esc(mainSrc)}" alt="${esc(displayName)}" onerror="this.style.display='none';document.getElementById('pmain-fb').style.display='flex';">
           <div id="pmain-fb" class="no-img" style="display:none;">🧪</div>
           ${imgList.length > 1 ? `<div class="p-thumbs">${imgList.map((pth, i) => `<img src="${esc(toSrc(pth))}" alt="${esc(displayName)} — фото ${i+1}" loading="lazy" class="${i===0?'active':''}" onclick="setThumb(this,'${esc(toSrc(pth))}')">`).join('')}</div>` : ''}`
        : `<div class="no-img">🧪</div>`}
    </div>

    <!-- Права колонка -->
    <div class="p-info">
      ${p.brand ? `<div class="p-brand">${esc(p.brand)}</div>` : ''}
      <h1 class="p-title">${esc(displayName)}</h1>

      <!-- Ціна -->
      <div class="p-price">
        ${onSale
          ? `<span class="old">${Number(p.price).toFixed(2)} грн</span><span class="sale-val">${Number(p.sale_price).toFixed(2)} грн</span>${weight ? ' <small>/кг</small>' : ''}<span class="sale-badge">🏷️ Акція${p.sale_until ? ' до ' + fmtD(p.sale_until) : ''}</span>`
          : `${price} грн${weight ? ' <small>/кг</small>' : ''}`}
      </div>

      <!-- Фасовки -->
      ${variantSelector ? `<div class="p-variants">${variantSelector}</div>` : ''}

      <!-- Наявність -->
      <div class="p-stock ${inStock ? 'in' : 'out'}">
        ${inStock ? '✅ В наявності' : '❌ Немає в наявності'}
      </div>

      <!-- Кнопка «Додати» / лічильник кількості -->
      <div class="p-add-row">
        ${!inStock ? ''
          : weight
            ? `<div class="p-qty-label">Кількість (кг):</div>
               <div class="p-qty">
                 <button type="button" onclick="pqtyChange(-1)">&#8722;</button>
                 <input id="pqty" type="number" value="1" step="0.5" min="0.5" inputmode="decimal">
                 <button type="button" onclick="pqtyChange(1)">+</button>
               </div>`
            : (divisible && divisor
                ? `<div class="p-qty-label">Кількість (кратно ${divisor}):</div>
                   <div class="p-qty">
                     <button type="button" onclick="pqtyChange(-1)">&#8722;</button>
                     <input id="pqty" type="number" value="${divisor}" step="${divisor}" min="${divisor}">
                     <button type="button" onclick="pqtyChange(1)">+</button>
                   </div>`
                : '')}
        <div class="p-cta">
          ${inStock
            ? `<button class="btn" id="addbtn" onclick="addToCart()">🛒 Додати в кошик</button>`
            : `<div class="oos-badge">Немає в наявності</div>`}
          <div class="p-after" id="after-add">
            <a href="/#order" class="btn" style="text-decoration:none;">✅ Оформити замовлення</a>
            <a href="/#cart" class="go">🛒 До кошика →</a>
          </div>
        </div>
      </div>

      <!-- Поділитися -->
      <div class="share-wrap">
        <button type="button" class="share-btn" id="share-btn" onclick="shareProduct(event)" aria-haspopup="true">↗ Поділитися</button>
        <div class="share-menu" id="share-menu">
          <a href="${shTg}" target="_blank" rel="noopener" style="color:#0088cc;">✈️ Telegram</a>
          <a href="${shVb}" style="color:#7360f2;">📲 Viber</a>
          <a href="${shFb}" target="_blank" rel="noopener" style="color:#1877f2;">f&nbsp; Facebook</a>
          <a href="#" id="share-copy" onclick="shareCopy(event)" style="color:#444;">🔗 Копіювати посилання</a>
        </div>
      </div>

      <!-- Доставка / контакти -->
      <div class="p-delivery">
        <div>🚚 <b>Доставка:</b> Нова Пошта, Укрпошта</div>
        ${s_addr ? `<div>🏪 <b>Самовивіз:</b> ${esc(s_addr)}</div>` : ''}
        <div>💳 <b>Оплата:</b> готівка або на картку</div>
        <div>📞 <b>Консультація:</b>
          <a href="tel:+380634625206" data-site-call>${esc(s_phone)}</a>${s_viber ? ` · <a href="viber://chat?number=%2B${esc(s_viber)}" style="color:#7360f2;">📲 Viber</a>` : ''} — питайте перед замовленням</div>
      </div>
    </div>
  </div><!-- /p-layout -->

  <!-- Діюча речовина -->
  ${aing ? `<div class="p-section">
    <h2>🔬 Склад</h2>
    <div class="p-ai">
      <span>${aing.indexOf(' + ') >= 0 ? 'Діючі речовини' : 'Діюча речовина'}:</span>
      <strong>${esc(aing)}</strong>
    </div>
  </div>` : ''}

  <!-- Анотація / опис -->
  ${p.annotation ? `<div class="p-section">
    <h2>📋 Опис</h2>
    <div class="p-desc" id="p-annotation">${mdToHtml(p.annotation)}</div>
  </div>` : ''}

  <!-- Дозування + калькулятор -->
  ${p.dosage ? `<div class="p-section">
    <h2>💧 Дозування</h2>
    <div class="p-dosage">
      <div class="dose-text">${esc(p.dosage)}</div>
      <div class="p-dose-calc" id="dose-calc">
        🧮 На <input id="dose-vol" type="number" min="0" step="1" value="10" inputmode="decimal"> л води —
        <span class="result"><span id="dose-out">—</span> <span id="dose-unit"></span></span>
      </div>
    </div>
  </div>` : ''}

  <!-- Посилання назад -->
  <div style="margin-top:28px;">
    <a href="${esc(catUrl)}" style="color:var(--green);font-size:.9rem;">← Усі товари категорії «${esc(p.category || '')}»</a>
  </div>

  <!-- Аналоги -->
  ${analogs.length ? `<div class="p-section" style="max-width:none;">
    <h2>🔄 Аналоги <span style="font-weight:400;color:#888;font-size:.88rem;">(${aing.indexOf(' + ') >= 0 ? 'діючі речовини' : 'діюча речовина'}: ${esc(aing)})</span></h2>
    <div class="rel-grid">${analogs.map(r => relCard(r, '🧪')).join('')}</div>
  </div>` : ''}

  <!-- Відгуки -->
  <div class="p-section" style="max-width:760px;">
    <h2>⭐ Відгуки${revCount ? ` <span style="color:#f5a623;">${'★'.repeat(Math.round(revAvg))}${'☆'.repeat(5-Math.round(revAvg))}</span> ${revAvg.toFixed(1)} · ${revCount}` : ''}</h2>

    ${thanks ? '<div style="background:#eef6ee;border:1px solid #cfe3c0;border-radius:8px;padding:10px;margin-bottom:10px;color:var(--green);">✅ Дякуємо! Відгук з\'явиться після перевірки.</div>' : ''}
    ${robot  ? '<div style="background:#fdecea;border:1px solid #f5b7b1;border-radius:8px;padding:10px;margin-bottom:10px;color:#922;">⚠️ Не вдалося підтвердити, що ви не робот. Спробуйте ще раз.</div>' : ''}

    ${revCount ? reviews.map(r => `<div class="p-review-card">
      <div>
        <span class="rc-author">${esc(r.name || 'Покупець')}</span>
        <span class="rc-stars">${'★'.repeat(Math.min(5, Math.max(1, Math.round(Number(r.rating)) || 5)))}${'☆'.repeat(5 - Math.min(5, Math.max(1, Math.round(Number(r.rating)) || 5)))}</span>
        <span class="rc-date">${esc(r.created_at || '')}</span>
      </div>
      <div class="rc-text">${esc(r.text)}</div>
      ${r.img ? `<a href="/thumb/${esc(r.img)}" target="_blank" rel="noopener"><img src="/thumb/${esc(r.img)}" alt="Фото від покупця" class="rc-photo" loading="lazy"></a>` : ''}
    </div>`).join('') : ''}

    <a href="#leave-review" class="p-review-cta">
      <span class="ico">⭐</span>
      <span><b>${revCount ? 'Купували цей товар?' : 'Будьте першим!'}</b> Поділіться враженням — це 20 секунд і допоможе іншим.
      <b style="color:var(--green);">✍️ Написати відгук →</b></span>
    </a>

    <form id="leave-review" class="p-review-form" method="POST" action="/api/review" enctype="multipart/form-data" onsubmit="return shrinkReviewPhoto(this,event)">
      <input type="hidden" name="pid" value="${p.pid}">
      <input type="hidden" name="slug" value="${esc(p.slug)}">
      <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;" aria-hidden="true">
      <div class="rf-title">Залишити відгук</div>
      <div class="rf-row">
        <input type="text" name="name" placeholder="Ваше ім'я" maxlength="80">
        <label style="display:flex;align-items:center;gap:6px;font-size:.9rem;">Оцінка:
          <select name="rating">
            <option value="5">★★★★★</option>
            <option value="4">★★★★☆</option>
            <option value="3">★★★☆☆</option>
            <option value="2">★★☆☆☆</option>
            <option value="1">★☆☆☆☆</option>
          </select>
        </label>
      </div>
      <textarea name="text" required placeholder="Ваш відгук про товар" maxlength="2000" rows="4"></textarea>
      <label class="rf-photo-label">📷 Додати фото (необов'язково)
        <input type="file" name="photo" accept="image/*">
      </label>
      ${s_tskey ? `<div class="cf-turnstile" data-sitekey="${esc(s_tskey)}" style="margin-top:10px;"></div>` : ''}
      <button type="submit" class="rf-submit">Надіслати відгук</button>
    </form>
    ${s_tskey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
    <script>
    // Автостиснення фото відгуку в браузері перед відправкою (макс 900px, webp q75) — щоб трафік/сховище були мінімальними,
    // але фото лишалось достатнім для перегляду. Той самий підхід, що й для товарних фото в адмінці.
    async function shrinkReviewPhoto(form, ev){
      var inp = form.querySelector('input[name=photo]');
      var file = inp && inp.files && inp.files[0];
      if(!file || !/^image\\//.test(file.type)) return true;   // нема фото / не зображення → звичайний сабміт
      ev.preventDefault();
      var btn = form.querySelector('button[type=submit]'); var oldText = btn.textContent; btn.disabled=true; btn.textContent='⏳ Стиснення фото…';
      try {
        var bmp = await createImageBitmap(file);
        var MAX = 900, scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
        var w = Math.round(bmp.width*scale), h = Math.round(bmp.height*scale);
        var cv = document.createElement('canvas'); cv.width=w; cv.height=h;
        cv.getContext('2d').drawImage(bmp,0,0,w,h);
        var blob = await new Promise(function(res){ cv.toBlob(res,'image/webp',0.75); });
        var fd = new FormData(form);
        if (blob && blob.size < file.size) fd.set('photo', blob, 'review.webp');  // менше за оригінал → шлемо стиснене
        var r = await fetch(form.action, {method:'POST', body:fd, redirect:'follow'});
        location.href = r.url || location.href;
      } catch(e){ btn.disabled=false; btn.textContent=oldText; form.onsubmit=null; form.submit(); }  // fallback — звичайний сабміт оригіналу
      return false;
    }
    </script>
  </div>

  <!-- Схожі товари -->
  ${related.length ? `<div class="p-section" style="max-width:none;">
    <h2>🛒 Схожі товари</h2>
    <div class="rel-grid">${related.map(r => relCard(r, '🛒')).join('')}</div>
  </div>` : ''}

</main>

<nav class="bottom-nav" aria-label="Швидка навігація">
  <a href="/" class="bn-item"><span class="bn-ico">📦</span><span class="bn-lbl">Каталог</span></a>
  <a href="/" class="bn-item"><span class="bn-ico">🔍</span><span class="bn-lbl">Пошук</span></a>
  <a href="/#cart" class="bn-item"><span class="bn-ico">🛒</span><span class="bn-lbl">Кошик</span></a>
  <a href="/account.html" class="bn-item"><span class="bn-ico">👤</span><span class="bn-lbl">Кабінет</span></a>
  <a href="/contacts" class="bn-item"><span class="bn-ico">☎️</span><span class="bn-lbl">Контакти</span></a>
</nav>
<div id="site-footer"></div>

<script>
// ── Мініатюри галереї ──
function setThumb(el, src){
  var m=document.getElementById('pmain'); if(m){ m.src=src; m.style.display=''; }
  var fb=document.getElementById('pmain-fb'); if(fb) fb.style.display='none';
  document.querySelectorAll('.p-thumbs img').forEach(function(t){ t.classList.remove('active'); });
  el.classList.add('active');
}

// ── Збільшення фото по кліку (лайтбокс) ──
(function(){
  var main=document.getElementById('pmain'); if(!main) return;
  var lb=null, im, cnt, prev, next, list=[], idx=0, opener=null;
  function srcs(){
    var t=document.querySelectorAll('.p-thumbs img'), a=[];
    for(var i=0;i<t.length;i++) a.push(t[i].src);
    return a.length?a:[main.src];
  }
  function origin(x,y){
    var ox=Math.max(0,Math.min(100,(x-im.offsetLeft)/im.offsetWidth*100));
    var oy=Math.max(0,Math.min(100,(y-im.offsetTop)/im.offsetHeight*100));
    im.style.transformOrigin=ox+'% '+oy+'%';
  }
  function show(){
    im.classList.remove('zoomed'); im.style.transformOrigin='';
    im.src=list[idx]; im.alt=main.alt||'';
    cnt.textContent=list.length>1?(idx+1)+' / '+list.length:'';
    prev.style.display=next.style.display=list.length>1?'':'none';
  }
  function go(d){ idx=(idx+d+list.length)%list.length; show(); }
  function close(){ lb.hidden=true; document.body.style.overflow=''; if(opener&&opener.focus) opener.focus(); }
  function build(){
    lb=document.createElement('div'); lb.className='lb'; lb.hidden=true;
    lb.setAttribute('role','dialog'); lb.setAttribute('aria-modal','true'); lb.setAttribute('aria-label','Збільшене фото');
    lb.innerHTML='<button type="button" class="lb-close" aria-label="Закрити">×</button><button type="button" class="lb-prev" aria-label="Попереднє фото">‹</button><img class="lb-img" alt=""><button type="button" class="lb-next" aria-label="Наступне фото">›</button><div class="lb-count"></div>';
    document.body.appendChild(lb);
    im=lb.querySelector('.lb-img'); cnt=lb.querySelector('.lb-count'); prev=lb.querySelector('.lb-prev'); next=lb.querySelector('.lb-next');
    lb.querySelector('.lb-close').onclick=close;
    prev.onclick=function(e){ e.stopPropagation(); go(-1); };
    next.onclick=function(e){ e.stopPropagation(); go(1); };
    lb.onclick=function(e){ if(e.target===lb) close(); };
    im.onclick=function(e){ e.stopPropagation(); if(im.classList.toggle('zoomed')) origin(e.clientX,e.clientY); };
    im.onmousemove=function(e){ if(im.classList.contains('zoomed')) origin(e.clientX,e.clientY); };
    var x0=null;
    lb.addEventListener('touchstart',function(e){ x0=(e.touches.length===1&&!im.classList.contains('zoomed'))?e.touches[0].clientX:null; },{passive:true});
    lb.addEventListener('touchend',function(e){ if(x0===null) return; var dx=e.changedTouches[0].clientX-x0; x0=null; if(Math.abs(dx)>50&&list.length>1) go(dx<0?1:-1); },{passive:true});
  }
  function open(){
    if(!lb) build();
    list=srcs(); idx=Math.max(0,list.indexOf(main.src)); opener=document.activeElement;
    show(); lb.hidden=false; document.body.style.overflow='hidden';
    lb.querySelector('.lb-close').focus();
  }
  document.addEventListener('keydown',function(e){
    if(!lb||lb.hidden) return;
    if(e.key==='Escape') close();
    else if(e.key==='ArrowLeft'&&list.length>1) go(-1);
    else if(e.key==='ArrowRight'&&list.length>1) go(1);
  });
  main.setAttribute('role','button'); main.setAttribute('tabindex','0'); main.setAttribute('title','Натисніть, щоб збільшити');
  main.addEventListener('click',open);
  main.addEventListener('keydown',function(e){ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } });
})();

// ── Поділитися ──
function shareProduct(e){ e.preventDefault();
  if(navigator.share){ navigator.share({title:document.title, url:location.href}).catch(function(){}); return; }
  var m=document.getElementById('share-menu'); if(m) m.style.display=(m.style.display==='block')?'none':'block';
}
function shareCopy(e){ e.preventDefault();
  try{ navigator.clipboard.writeText(location.href); }catch(_){
    try{ var t=document.createElement('textarea'); t.value=location.href; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }catch(__){} }
  var el=document.getElementById('share-copy'); if(el){ var o=el.textContent; el.textContent='✓ Скопійовано'; setTimeout(function(){el.textContent=o;},1500); }
}
document.addEventListener('click', function(e){
  var m=document.getElementById('share-menu');
  if(m && m.style.display==='block' && !e.target.closest('#share-btn') && !e.target.closest('#share-menu')) m.style.display='none';
});

// ── Дані товару ──
window.__P = ${JSON.stringify({ n: displayName, p: Number(effPrice) || 0, w: !!weight, pid: Number(p.pid) || null, div: divisible ? divisor : null }).replace(/</g, '\\u003c')};
var DC = ${JSON.stringify(doseCalc).replace(/</g, '\\u003c')};

// ── Калькулятор дозування ──
(function(){
  if(!DC) return;
  var box=document.getElementById('dose-calc'); if(!box) return;
  var inp=document.getElementById('dose-vol'), out=document.getElementById('dose-out'), u=document.getElementById('dose-unit');
  if(u) u.textContent=DC.unit;
  function calc(){ var v=parseFloat(String(inp.value).replace(',','.'))||0; out.textContent=v?Math.round(DC.amount*v/DC.per*100)/100:'—'; }
  if(inp&&out){ inp.addEventListener('input',calc); calc(); box.style.display='flex'; }
})();

// ── Лічильник кількості ──
function pqtyChange(dir){
  var step=window.__P.div||( window.__P.w ? 0.5 : 1 );
  var i=document.getElementById('pqty'); if(!i) return;
  var v=Math.round((parseFloat(i.value)||step)*1000)/1000;
  v=Math.round((v+dir*step)*1000)/1000;
  if(v<step) v=step;
  i.value=v;
}

// ── Додати в кошик ──
function addToCart(){
  var KEY='agronom_cart', cart; try{cart=JSON.parse(localStorage.getItem(KEY))||[]}catch(e){cart=[]}
  var name=window.__P.n, price=window.__P.p, q=1;
  if(window.__P.w){
    var i=document.getElementById('pqty'); q=parseFloat(i&&i.value)||1; if(q<=0)q=1; name=name+' (кг)';
  } else if(window.__P.div){
    var i=document.getElementById('pqty'); q=parseFloat(i&&i.value)||window.__P.div; if(q<=0)q=window.__P.div;
  }
  var it=cart.find(function(x){return x.n===name;});
  if(it){ it.q=(window.__P.w||window.__P.div)?Math.round((it.q+q)*1000)/1000:it.q+1; }
  else   { cart.push({n:name,p:price,q:q,pid:window.__P.pid,div:window.__P.div||null}); }
  localStorage.setItem(KEY,JSON.stringify(cart));
  var b=document.getElementById('addbtn'); if(b){ b.textContent='✓ Додано!'; b.style.background='#1a3a1a'; }
  var aa=document.getElementById('after-add'); if(aa) aa.style.display='flex';
}

// ── Картки аналогів/супутніх ──
function addRel(btn){
  var KEY='agronom_cart', cart; try{cart=JSON.parse(localStorage.getItem(KEY))||[]}catch(e){cart=[]}
  var name=btn.getAttribute('data-n'), price=parseFloat(btn.getAttribute('data-p'))||0;
  var pid=btn.getAttribute('data-pid'); pid=pid?parseInt(pid,10):null;
  var it=cart.find(function(x){return x.n===name;});
  if(it){ it.q+=1; } else { cart.push({n:name,p:price,q:1,pid:pid}); }
  localStorage.setItem(KEY,JSON.stringify(cart));
  btn.textContent='✓ Додано'; btn.style.background='#1a3a1a';
  var aa=document.getElementById('after-add'); if(aa) aa.style.display='flex';
  markRelInCart();
}
function markRelInCart(){
  var cart; try{cart=JSON.parse(localStorage.getItem('agronom_cart'))||[]}catch(e){cart=[]}
  document.querySelectorAll('.rel-card').forEach(function(card){
    var n=card.getAttribute('data-n');
    var it=cart.find(function(x){return x.n===n;});
    var badge=card.querySelector('.rel-badge');
    if(it){
      if(badge){ badge.textContent='🛒 '+(it.q%1===0?it.q:it.q.toFixed(2))+' у кошику'; badge.style.display='block'; }
      card.style.boxShadow='0 0 0 2px #ff7a00';
    } else {
      if(badge) badge.style.display='none';
      card.style.boxShadow='none';
    }
  });
}
markRelInCart();
</script>
<script src="/site-config"></script>
<script src="/footer.js"></script>
<script>
(function(){
  fetch('/api/auth/me').then(function(r){ return r.json(); }).then(function(d){
    if(d.ok && d.customer){
      var el = document.getElementById('nav-account-link');
      if(el) el.textContent = '👤 ' + ((d.customer.name||'Кабінет').split(' ')[0]);
    }
  }).catch(function(){});
})();
</script>
</body>
</html>`;

  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300, s-maxage=600' }
  });
}
