import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import pg from 'pg';
import type {BrowserContext} from '@playwright/test';
import {test,expect} from '../fixtures';

const baseURL=process.env.PLATFORM_BASE_URL ?? 'http://localhost:3100';
const secret='phase-c-test-secret-only-2026-00000000000000000000000000000000';
const databaseURL=process.env.DATABASE_URL!;
const repositoryRoot=resolve(process.cwd(),'..','..');
if(!['localhost','127.0.0.1','::1','host.docker.internal'].includes(new URL(databaseURL).hostname))throw new Error('PDF Playwright tests require an isolated local PostgreSQL database.');
const pool=new pg.Pool({connectionString:databaseURL,max:2});
const run=randomUUID().slice(0,8);
const userId=`phase-c1-browser-${run}`,noLicenseUserId=`phase-c1-browser-empty-${run}`;
const token=`phase-c1-browser-${run}-token`,noLicenseToken=`phase-c1-browser-empty-${run}-token`;
const sessionIds=[randomUUID(),randomUUID()],orderId=randomUUID();
const itemIds=[randomUUID(),randomUUID(),randomUUID()],licenseIds=[randomUUID(),randomUUID(),randomUUID()];
const documents=[
  ['SUDOKU-200','Sudoku — 200 desafios','sudoku-200-desafios-pt.pdf'],
  ['MUSIC-L01-PT','Teoria Musical — Lição 1: O som e as suas propriedades','teoria-musical-licao-1-pt.pdf'],
  ['MUSIC-L02-PT','Teoria Musical — Lição 2: As notas musicais e as oitavas','teoria-musical-licao-2-pt.pdf'],
] as const;

test.describe.configure({mode:'serial'});
test.beforeAll(async()=>{
  const result=await pool.query('select id,code,price_minor from skus where code=any($1::text[])',[documents.map(([sku])=>sku)]);
  if(result.rowCount!==documents.length)throw new Error('The isolated catalog is missing a PDF SKU.');
  const skus=new Map(result.rows.map(row=>[row.code,row]));
  await pool.query(`insert into "user" (id,name,email,email_verified) values
    ($1,'Phase C1 Browser','phase-c1-browser-${run}@example.invalid',true),
    ($2,'Phase C1 Browser Empty','phase-c1-browser-empty-${run}@example.invalid',true)`,[userId,noLicenseUserId]);
  await pool.query(`insert into session (id,expires_at,token,user_id) values
    ($1,now()+interval '1 hour',$2,$3),($4,now()+interval '1 hour',$5,$6)`,[sessionIds[0],token,userId,sessionIds[1],noLicenseToken,noLicenseUserId]);
  await pool.query(`insert into orders (id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key)
    values ($1,$2,$3,'paid','EUR',400,400,'test',$4)`,[orderId,`PHASE-C1-BROWSER-${run}`,userId,`phase-c1-browser-${run}`]);
  for(let index=0;index<documents.length;index+=1){
    const [code,title]=documents[index],sku=skus.get(code)!;
    await pool.query(`insert into order_items (id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
      values ($1,$2,$3,1,$4,'EUR',$5,$6,'pt-PT')`,[itemIds[index],orderId,sku.id,sku.price_minor,code,title]);
    await pool.query(`insert into licenses (id,user_id,sku_id,order_item_id,status) values ($1,$2,$3,$4,'active')`,[licenseIds[index],userId,sku.id,itemIds[index]]);
  }
});
test.afterAll(async()=>{
  await pool.query('delete from licenses where id=any($1::uuid[])',[licenseIds]);
  await pool.query('delete from order_items where id=any($1::uuid[])',[itemIds]);
  await pool.query('delete from orders where id=$1',[orderId]);
  await pool.query('delete from session where id=any($1::text[])',[sessionIds]);
  await pool.query(`delete from "user" where id=any($1::text[])`,[[userId,noLicenseUserId]]);
  await pool.end();
});
test.beforeEach(async({context})=>{await setSessionCookie(context,token)});

test('catálogo e biblioteca apresentam as três edições portuguesas',async({page})=>{
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Sudoku'}).first()).toBeVisible();
  await expect(page.getByRole('heading',{name:'Teoria Musical — Lição 1'}).first()).toBeVisible();
  await expect(page.getByRole('heading',{name:'Teoria Musical — Lição 2'}).first()).toBeVisible();
  await expect(page.getByText('Idioma: Português Europeu')).toHaveCount(3);
  await expect(page.locator('img[alt^="Sudoku — capa"]')).toBeVisible();
  await expect(page.locator('img[alt^="Teoria Musical — Lição 1 — capa"]')).toBeVisible();
  await expect(page.locator('img[alt^="Teoria Musical — Lição 2 — capa"]')).toBeVisible();
  await page.goto('/library');
  for(const [,title] of documents)await expect(page.getByRole('heading',{name:title})).toBeVisible();
  await expect(page.getByText('MUSIC-L01-EN')).toHaveCount(0);
});

for(const [sku,title,filename] of documents){
  test(`${sku}: consulta, download e integridade`,async({page},testInfo)=>{
    const responsePromise=page.waitForResponse(response=>response.url().includes(`/api/protected/documents/${sku}`)&&response.status()===200);
    await page.goto(`/library/documents/${sku}`,{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:title})).toBeVisible();
    await expect(page.locator(`iframe[src="/api/protected/documents/${sku}"]`)).toBeVisible();
    await responsePromise;
    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('link',{name:'Descarregar PDF'}).click();
    const download=await downloadPromise;
    const saved=testInfo.outputPath(filename);await download.saveAs(saved);
    const [actual,source]=await Promise.all([readFile(saved),readFile(resolve(repositoryRoot,'products','documents','files',filename))]);
    expect(hash(actual)).toBe(hash(source));
    if(sku==='SUDOKU-200')expect(actual.includes(Buffer.from('/AcroForm'))).toBeTruthy();
    await page.getByRole('link',{name:'← Biblioteca'}).click();
    await expect(page).toHaveURL('/library');
    await testInfo.attach(`${sku}-pdf-evidence.json`,{body:JSON.stringify({sku,filename,bytes:actual.length,sha256:hash(actual),browserViewer:'Chromium headless validates iframe delivery; interactive field editing requires manual confirmation in a graphical PDF viewer.'}),contentType:'application/json'});
  });
}

test('uma conta sem licenças não acede a nenhum PDF',async({browser})=>{
  const context=await browser.newContext();await setSessionCookie(context,noLicenseToken);const page=await context.newPage();
  for(const [sku] of documents){await page.goto(`/library/documents/${sku}`);await expect(page).toHaveURL('/library?access=denied')}
  await context.close();
});

async function setSessionCookie(context:BrowserContext,value:string){
  const signature=createHmac('sha256',secret).update(value).digest('base64');
  await context.addCookies([{name:'__Secure-better-auth.session_token',value:`${value}.${signature}`,domain:'localhost',path:'/',httpOnly:true,secure:true,sameSite:'Lax'}]);
}
function hash(bytes:Buffer){return createHash('sha256').update(bytes).digest('hex')}
