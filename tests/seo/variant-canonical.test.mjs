// Групи фасовок: canonical усіх варіантів = основний варіант (найменший pid); у sitemap — лише основний.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadFn, installCaches, makeDB, productDB, ctx, ORIGIN } from './helpers/runtime.mjs';
import { linkHrefs } from './helpers/html.mjs';

const BASE = {
  pid: 10, sku: 'S-1', name: 'Томат Тест 1 г', price: 20, category: 'НАСІННЯ ВАГОВЕ', brand: '', in_stock: 1, slug: 'tomat-test-1g',
  annotation: '**Томат Тест** — сорт.', keywords: '', meta_title: null, meta_desc: null, sale_price: null, sale_until: null, display_name: null,
  group_id: 'g1', variant_label: '1 г', image_ok: 1, active_ingredient: '', dosage: '', divisible: 0, divisor: null, visible: 1,
};
const CATS = [{ db_name: 'НАСІННЯ ВАГОВЕ', key: 'weight' }];
const SIBS = [
  { pid: 12, slug: 'tomat-test-10g', variant_label: '10 г', price: 120, in_stock: 1 },
  { pid: 10, slug: 'tomat-test-1g', variant_label: '1 г', price: 20, in_stock: 1 },
];

let onRequest; let cacheStore;
beforeEach(async () => { cacheStore = installCaches(); ({ onRequest } = await loadFn('functions/p/[slug].js')); });


describe('canonical у групі фасовок', () => {
  it('варіант (pid 12) вказує canonical на основний (pid 10)', async () => {
    cacheStore.clear();
    const p = { ...BASE, pid: 12, slug: 'tomat-test-10g', variant_label: '10 г', price: 120 };
    const inner = productDB({ products: [p], categories: CATS });
    const env = { DB: { prepare: sql => (sql.includes('c.group_id=? AND c.visible=1 ORDER BY pr.price') ? { bind: () => ({ all: async () => ({ results: SIBS }) }) } : inner.prepare(sql)) } };
    const res = await onRequest(ctx(`${ORIGIN}/p/${p.slug}`, { env, params: { slug: p.slug } }));
    assert.equal(res.status, 200);
    assert.deepEqual(linkHrefs(await res.text(), 'canonical'), [`${ORIGIN}/p/tomat-test-1g`]);
  });

  it('основний варіант: canonical на себе', async () => {
    cacheStore.clear();
    const inner = productDB({ products: [BASE], categories: CATS });
    const env = { DB: { prepare: sql => (sql.includes('c.group_id=? AND c.visible=1 ORDER BY pr.price') ? { bind: () => ({ all: async () => ({ results: SIBS }) }) } : inner.prepare(sql)) } };
    const res = await onRequest(ctx(`${ORIGIN}/p/${BASE.slug}`, { env, params: { slug: BASE.slug } }));
    assert.deepEqual(linkHrefs(await res.text(), 'canonical'), [`${ORIGIN}/p/tomat-test-1g`]);
  });

  it('одиночний товар (без group_id): canonical на себе', async () => {
    cacheStore.clear();
    const p = { ...BASE, group_id: null, variant_label: null };
    const env = { DB: productDB({ products: [p], categories: CATS }) };
    const res = await onRequest(ctx(`${ORIGIN}/p/${p.slug}`, { env, params: { slug: p.slug } }));
    assert.deepEqual(linkHrefs(await res.text(), 'canonical'), [`${ORIGIN}/p/${p.slug}`]);
  });
});

describe('sitemap-products: лише основні варіанти', () => {
  it('SQL виключає неосновні фасовки (UNION ALL + MIN(pid) по group_id)', async () => {
    installCaches();
    const { onRequest: sm } = await loadFn('functions/sitemap-products.xml.js');
    let seen = '';
    const env = { DB: { prepare: sql => { seen = sql; return { all: async () => ({ results: [{ slug: 'a' }, { slug: 'b' }] }) }; } } };
    const c = ctx(`${ORIGIN}/sitemap-products.xml`, { env });
    const res = await sm(c); await c.settled();
    assert.equal(res.status, 200);
    assert.match(seen, /MIN\(pid\)/);
    assert.match(seen, /GROUP BY group_id/);
    assert.match(seen, /FROM product_content WHERE visible=1 AND slug IS NOT NULL/);
  });
});
