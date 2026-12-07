-- «Новинки каталогу» на головній: дата появи товару в базі.
-- added_at — unix-час (секунди). Ставиться ЛИШЕ імпортом 1С (/admin/import) для щойно створених товарів.
-- Наявні товари лишаються з NULL, тому в «Новинки» потраплять тільки справді нові позиції.
--
-- Застосувати ОДИН раз (повторний запуск дасть "duplicate column name"):
--   npx wrangler d1 execute agronom-db --remote --file=db/migrate_added_at.sql
ALTER TABLE products ADD COLUMN added_at INTEGER;

-- Частковий індекс: у ньому лише нові товари (десятки рядків), а не весь каталог.
-- Запит /api/catalog-news читає по ньому кілька десятків рядків замість SCAN products.
CREATE INDEX IF NOT EXISTS idx_products_added ON products(added_at DESC) WHERE added_at IS NOT NULL;
