// Sitemap для PDP (~2200 URL, основна вага).
// Раніше помилка D1 ковталась і віддавалась ПОРОЖНЯ карта зі статусом 200 —
// Google міг прочитати її як "0 сторінок". Тепер збій = запасна копія або 503,
// а порожня вибірка вважається збоєм і ніколи не потрапляє в кеш.
import { cached, escapeXml, urlset, xmlResponse } from './_sitemap-lib.js';

async function renderProducts(context) {
  const origin = new URL(context.request.url).origin;
  const db = context.env.DB;

  // Одиночні товари + лише ОСНОВНИЙ варіант кожної групи фасовок (найменший pid; на нього ж canonical
  // у /p/<slug>). Інші фасовки лишаються доступними, але не засмічують карту дублями.
  // lastmod = products.updated_at; для групи — найновіша дата серед усіх фасовок.
  const r = await db.prepare(
    `SELECT c.slug AS slug, p.updated_at AS lm
       FROM product_content c
       LEFT JOIN products p ON p.pid = c.pid
      WHERE c.visible=1 AND c.slug IS NOT NULL AND (c.group_id IS NULL OR c.group_id='')
     UNION ALL
     SELECT c.slug AS slug, g.lm AS lm
       FROM product_content c
       JOIN (SELECT MIN(pc.pid) AS pid, MAX(p.updated_at) AS lm
               FROM product_content pc LEFT JOIN products p ON p.pid = pc.pid
              WHERE pc.visible=1 AND pc.group_id IS NOT NULL AND pc.group_id<>''
              GROUP BY pc.group_id) g ON g.pid = c.pid
      WHERE c.slug IS NOT NULL`
  ).all();

  const entries = (r.results || [])
    .filter(x => x.slug)
    .map(x => {
      const d = /^\d{4}-\d{2}-\d{2}/.exec(x.lm || '');
      const lastmod = d ? `<lastmod>${d[0]}</lastmod>` : '';
      return `  <url><loc>${escapeXml(origin + '/p/' + x.slug)}</loc>${lastmod}</url>`;
    });

  if (entries.length === 0) throw new Error('empty product sitemap');
  return xmlResponse(urlset(entries));
}

export async function onRequest(context) {
  return cached(context, renderProducts);
}