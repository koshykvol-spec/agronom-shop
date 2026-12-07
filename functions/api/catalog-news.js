// /api/catalog-news — «Новинки каталогу» на головній.
// Товари, створені імпортом 1С (/admin/import) за останні NEWS_DAYS днів: products.added_at, див. db/migrate_added_at.sql.
// Показуємо лише видимі, в наявності й З ФОТО (картка без фото на головній виглядає зламаною).
// Фасовки одного group_id — одна картка (як у каталозі).
// Якщо підходящих товарів більше за NEWS_LIMIT, показуємо випадкові NEWS_LIMIT із них. Вибір детермінований за часовим слотом
// (ROTATE_HOURS): усі відвідувачі протягом слоту бачать однаковий набір (кеш працює), а на початку наступного слоту набір змінюється.
// Захист D1 (квота row reads): запит іде по частковому індексу idx_products_added і читає десятки рядків;
// відповідь кешується в Cache API на 10 хв. Будь-яка помилка (зокрема міграцію ще не застосовано) → [], блок на головній просто ховається.

const NEWS_DAYS = 45;     // скільки днів товар вважається новинкою
const NEWS_LIMIT = 12;    // скільки карток віддаємо
const ROTATE_HOURS = 6;   // як часто міняється випадковий набір (години)
const POOL_LIMIT = 300;   // скільки свіжих товарів беремо в пул вибору (з запасом на відсів: без фото / не в наявності / дублі фасовок)
const TTL = 600;

// детермінований генератор (mulberry32): однакове зерно → однакова послідовність
function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const emptyJson = () => new Response('[]', {
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const cache = caches.default;
  const key = new Request(url.origin + url.pathname);

  const hit = await cache.match(key);
  if (hit) {
    const r = new Response(hit.body, hit);
    r.headers.set('X-Cache', 'HIT');
    return r;
  }

  let out;
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const since = nowSec - NEWS_DAYS * 86400;
    const today = new Date().toISOString().slice(0, 10);
    const r = await context.env.DB.prepare(
      `SELECT p.pid AS pid, COALESCE(NULLIF(c.display_name,''), p.name) AS n, p.price AS pr,
              p.category AS cat, p.in_stock AS ins, p.added_at AS at,
              c.slug AS slug, c.sale_price AS sp, c.sale_until AS su, c.group_id AS gid,
              (SELECT path FROM product_images i WHERE i.pid=p.pid ORDER BY sort LIMIT 1) AS img
         FROM products p JOIN product_content c ON c.pid=p.pid
        WHERE p.added_at IS NOT NULL AND p.added_at >= ? AND c.visible=1
        ORDER BY p.added_at DESC, p.pid
        LIMIT ?`
    ).bind(since, POOL_LIMIT).all();

    const pool = [];
    const seenGroups = new Set();
    for (const x of (r.results || [])) {
      if (x.ins === 0 || !x.img || !x.slug) continue;
      if (x.gid) { if (seenGroups.has(x.gid)) continue; seenGroups.add(x.gid); }
      const sale = (x.sp != null && x.sp > 0 && x.sp < x.pr && (!x.su || x.su >= today)) ? x.sp : undefined;
      const o = { pid: x.pid, n: x.n, p: x.pr, c: x.cat, img: x.img, slug: x.slug, at: x.at };
      if (sale != null) o.sale = sale;
      pool.push(o);
    }

    // більше за ліміт → випадкові NEWS_LIMIT (Фішер–Єйтс із зерном = номер часового слоту); менше → найновіші як є
    if (pool.length > NEWS_LIMIT) {
      const rnd = rng(Math.floor(nowSec / (ROTATE_HOURS * 3600)));
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
    }
    out = pool.slice(0, NEWS_LIMIT);
  } catch (e) {
    return emptyJson();
  }

  const res = new Response(JSON.stringify(out), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=' + TTL
    }
  });
  context.waitUntil(cache.put(key, res.clone()));
  res.headers.set('X-Cache', 'MISS');
  return res;
}
