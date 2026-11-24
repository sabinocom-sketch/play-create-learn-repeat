import { createPool } from "./connection.mjs";
import { catalogSeed, inactiveCatalogSkus } from "./catalog.mjs";

const pool = createPool();
const client = await pool.connect();
try {
  await client.query("begin");
  for (const entry of catalogSeed) {
    const [productId, productCode, namePt, nameEn, type] = entry.product;
    const productResult = await client.query(`insert into products (id, code, name_pt, name_en, type) values ($1,$2,$3,$4,$5)
      on conflict (code) do update set name_pt=excluded.name_pt,name_en=excluded.name_en,type=excluded.type,updated_at=now()
      returning id`, [productId, productCode, namePt, nameEn, type]);
    const persistedProductId = productResult.rows[0].id;
    const [editionId, editionCode, locale, title] = entry.edition;
    const [skuId, skuCode, lessonCode, priceMinor] = entry.sku;
    const publishable = skuCode !== "ONDAS-BASE" && !inactiveCatalogSkus.includes(skuCode);
    const editionResult = await client.query(`insert into product_editions (id,product_id,edition_code,locale,title,publishable) values ($1,$2,$3,$4,$5,$6)
      on conflict (product_id,edition_code) do update set locale=excluded.locale,title=excluded.title,publishable=excluded.publishable,active=true,updated_at=now()
      returning id`, [editionId, persistedProductId, editionCode, locale, title, publishable]);
    const persistedEditionId = editionResult.rows[0].id;
    await client.query(`insert into skus (id,product_edition_id,code,lesson_code,price_minor,currency) values ($1,$2,$3,$4,$5,'EUR')
      on conflict (code) do update set product_edition_id=excluded.product_edition_id,lesson_code=excluded.lesson_code,price_minor=excluded.price_minor,currency=excluded.currency,active=true,updated_at=now()`, [skuId, persistedEditionId, skuCode, lessonCode, priceMinor]);
  }
  await client.query(`update skus set active=false,updated_at=now() where code=any($1::text[])`, [inactiveCatalogSkus]);
  await client.query(`update product_editions e set active=false,publishable=false,updated_at=now()
    from skus s where s.product_edition_id=e.id and s.code=any($1::text[])`, [inactiveCatalogSkus]);
  await client.query("commit");
  console.log("Catalog seed applied successfully (5 stored SKUs, 4 active; Portuguese PDF editions publishable).");
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  client.release();
  await pool.end();
}
