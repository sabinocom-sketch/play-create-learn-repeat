import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the protected PDF manifest contains only the approved Portuguese catalog", async () => {
  const source = await readFile(new URL("../src/data/documents.ts", import.meta.url), "utf8");
  assert.match(source, /SUDOKU-200/);
  assert.match(source, /MUSIC-L01-PT/);
  assert.match(source, /MUSIC-L02-PT/);
  assert.doesNotMatch(source, /MUSIC-L\d+-EN/);
  assert.equal((source.match(/locale: "pt-PT",/g) ?? []).length, 3);
});

test("the generic PDF route enforces exact licenses and private delivery", async () => {
  const source = await readFile(new URL("../app/api/protected/documents/[sku]/route.ts", import.meta.url), "utf8");
  assert.match(source, /requireLicense\(document\.skuCode\)/);
  assert.match(source, /Authentication required/);
  assert.match(source, /Active license required/);
  assert.match(source, /Cache-Control.*private, no-store/);
  assert.match(source, /Content-Disposition/);
  assert.match(source, /Accept-Ranges/);
  assert.match(source, /status: range \? 206 : 200/);
});

test("the standalone build copies authored PDFs outside the public tree", async () => {
  const source = await readFile(new URL("../scripts/build-all.mjs", import.meta.url), "utf8");
  assert.match(source, /products\/documents\/files/);
  assert.match(source, /protected\/documents/);
  assert.doesNotMatch(source, /public\/.*documents/);
});

test("catalog seeding publishes only the approved PDF editions and keeps payments separate", async () => {
  const source = await readFile(new URL("../scripts/db/seed.mjs", import.meta.url), "utf8");
  const catalog = await readFile(new URL("../scripts/db/catalog.mjs", import.meta.url), "utf8");
  assert.match(source, /skuCode !== "ONDAS-BASE"/);
  assert.match(source, /!inactiveCatalogSkus\.includes\(skuCode\)/);
  assert.match(source, /publishable=excluded\.publishable/);
  assert.match(catalog, /inactiveCatalogSkus = \["MUSIC-L01-EN"\]/);
  assert.match(source, /active=false/);
});

test("the library opens licensed Ondas without weakening PDF publication checks", async () => {
  const source = await readFile(new URL("../app/library/page.tsx", import.meta.url), "utf8");
  assert.match(source, /item\.skuCode === "ONDAS-BASE" \|\| item\.publishable/);
  assert.match(source, /isLibraryContentAvailable\(item\) \? <Link/);
  assert.match(source, /if \(skuCode === "ONDAS-BASE"\) return "\/create\/ondas"/);
});

test("the library always provides a direct route back to the product catalogue", async () => {
  const library = await readFile(new URL("../app/library/page.tsx", import.meta.url), "utf8");
  const home = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(library, /href="\/\?view=products"/);
  assert.match(library, /exploreMore/);
  assert.match(home, /requestedView==="products"/);
  assert.match(home, /setView\("products"\)/);
});
