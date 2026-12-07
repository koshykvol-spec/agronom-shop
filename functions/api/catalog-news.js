// /api/catalog-news — «Новинки каталогу» на головній.
// Товари, створені імпортом 1С (/admin/import) за останні NEWS_DAYS днів: products.added_at, див. db/migrate_added_at.sql.
// Показуємо лише видимі, в наявності й З ФОТО (картка без фото на головній виглядає зламаною).
// Фасовки одного group_id — одна картка (як у каталозі).
// Захист D1 (квота row reads): запит іде по частковому індексу idx_products_added і читає десятки рядків;
// відповідь кешується в Cache API на 10 хв. Будь-яка помилка (зокрема міграцію ще не застосовано) → [], блок на головній просто ховається.

const NEWS_DAYS = 45;     // скільки днів товар вважається новинкою
const NEWS_LIMIT = 12;    // скільки карток віддаємо
const FETCH_LIMIT = 60;   // запас на відсів (без фото / не в наявності / дублі фасовок)
const TTL = 600;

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
    ).bind(since, FETCH_LIMIT).all();

    out = [];
    const seenGroups = new Set();
    for (const x of (r.results || [])) {
      if (out.length >= NEWS_LIMIT) break;
      if (x.ins === 0 || !x.img || !x.slug) continue;
      if (x.gid) { if (seenGroups.has(x.gid)) continue; seenGroups.add(x.gid); }
      const sale = (x.sp != null && x.sp > 0 && x.sp < x.pr && (!x.su || x.su >= today)) ? x.sp : undefined;
      const o = { pid: x.pid, n: x.n, p: x.pr, c: x.cat, img: x.img, slug: x.slug, at: x.at };
      if (sale != null) o.sale = sale;
      out.push(o);
    }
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
