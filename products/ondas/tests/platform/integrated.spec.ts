import {createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {test,expect} from '../fixtures';
import {encodeWav} from '../../src/audio/recorder';

const baseURL=process.env.PLATFORM_BASE_URL ?? 'http://localhost:3100';
const secret='phase-c-test-secret-only-2026-00000000000000000000000000000000';
const token='phase-c-active-token';
const licenseId='10000000-0000-4000-8000-000000000003';
const databaseURL=process.env.DATABASE_URL!;
const pool=new pg.Pool({connectionString:databaseURL,max:2});

test.describe.configure({mode:'serial'});
test.afterAll(async()=>{await pool.end()});
test.beforeEach(async({context})=>{
  await pool.query("update session set expires_at=now()+interval '1 hour' where token=$1",[token]);
  await pool.query("update licenses set status='active',revoked_at=null where id=$1",[licenseId]);
  await pool.query("update product_editions set publishable=true where edition_code='ONDAS-BASE'");
  const signature=createHmac('sha256',secret).update(token).digest('base64');
  const development=baseURL.includes(':5173');
  await context.addCookies([{name:development?'better-auth.session_token':'__Secure-better-auth.session_token',value:`${token}.${signature}`,domain:'localhost',path:'/',httpOnly:true,secure:!development,sameSite:'Lax'}]);
});

test('biblioteca e Ondas integrado executam o percurso funcional completo',async({page},testInfo)=>{
  test.setTimeout(baseURL.includes(':5173')?600_000:240_000);
  await page.goto('/library',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'Ondas'})).toBeVisible({timeout:60_000});
  await page.getByRole('link',{name:'Abrir'}).click();
  await expect(page).toHaveURL('/create/ondas');
  const studio=page.frameLocator('iframe[title="Ondas — Estúdio de composição musical"]');
  await studio.getByRole('button',{name:'Ativar áudio'}).click();
  await expect(studio.locator('.key')).toHaveCount(49);

  const key=studio.locator('[data-note="60"]');
  await key.dispatchEvent('pointerdown',{pointerId:1,pointerType:'mouse',button:0});
  await expect(key).toHaveClass(/pressed/);
  await key.dispatchEvent('pointerup',{pointerId:1,pointerType:'mouse',button:0});
  await expect(key).not.toHaveClass(/pressed/);

  await studio.getByRole('button',{name:'Compor',exact:true}).click();
  await studio.getByRole('button',{name:'Adicionar nota',exact:true}).click();
  await expect(studio.locator('[data-roll-note]')).toHaveCount(1);
  const stop=studio.getByRole('button',{name:'Parar composição'});
  if(await stop.count())await stop.click();

  await studio.getByRole('button',{name:'Bateria',exact:true}).click();
  await studio.getByLabel('Ritmo de bateria',{exact:true}).selectOption('house');
  await expect(studio.locator('.drum-step[aria-pressed=true]')).not.toHaveCount(0);
  const drumPlay=studio.getByRole('button',{name:/Reproduzir bateria \+ piano/});
  await drumPlay.click();
  await expect(studio.getByRole('button',{name:/Parar bateria \+ piano/})).toBeVisible();
  await studio.getByRole('button',{name:/Parar bateria \+ piano/}).click();

  await studio.getByRole('button',{name:'Arranjador',exact:true}).click();
  const wav=makeWav();
  const audioImport=studio.getByLabel('Importar pista áudio');
  await expect(audioImport).toBeEnabled({timeout:60_000});
  const fixtureDuration=await studio.locator('body').evaluate(async(_,base64)=>{
    const bytes=Uint8Array.from(atob(base64),character=>character.charCodeAt(0));
    const context=new AudioContext();
    try{return(await context.decodeAudioData(bytes.buffer)).duration}finally{await context.close()}
  },wav.toString('base64'));
  expect(fixtureDuration).toBeGreaterThan(0);
  const fileChooserPromise=page.waitForEvent('filechooser');
  await audioImport.click();
  const fileChooser=await fileChooserPromise;
  await fileChooser.setFiles({name:'fase-c.wav',mimeType:'audio/wav',buffer:wav});
  const multitrack=studio.getByRole('region',{name:'Estúdio multipistas'});
  const importedTrack=multitrack.locator('.audio-track');
  const importStatus=multitrack.locator('p[role="status"]');
  await expect(importedTrack.or(importStatus.filter({hasText:'Não foi possível importar'}))).toBeVisible({timeout:60_000});
  console.log(`[wav-import] ${await importStatus.textContent()}`);
  await expect(importedTrack).toHaveCount(1);

  await expect(studio.getByRole('region',{name:'Estúdio multipistas'})).toBeVisible();
  await studio.getByRole('button',{name:'Mixer',exact:true}).click();
  const mixer=studio.getByRole('region',{name:'Estúdio multipistas'});
  await mixer.getByLabel('Volume da pista 1').fill('0.5');
  await mixer.getByLabel('Panorama da pista 1').fill('0.75');
  await expect(mixer.getByText('50%')).toBeVisible();
  await expect(mixer.getByText('75% D')).toBeVisible();
  await mixer.getByLabel('Normalizar pico').check();
  await mixer.getByRole('button',{name:'Preparar mistura WAV'}).click();
  const mix=mixer.getByRole('link',{name:'Descarregar mistura'});
  await expect(mix).toBeVisible({timeout:60_000});
  const mixDownload=page.waitForEvent('download');
  await mix.click();
  const mixSaved=await mixDownload;
  const mixPath=testInfo.outputPath('mistura.wav');
  await mixSaved.saveAs(mixPath);
  const bytes=await readFile(mixPath),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let peak=0;
  for(let i=44;i<view.byteLength;i+=2)peak=Math.max(peak,Math.abs(view.getInt16(i,true)));
  const audio={magic:bytes.subarray(0,4).toString('ascii'),peak};
  expect(audio.magic).toBe('RIFF');expect(audio.peak).toBeGreaterThan(10);

  await studio.getByRole('button',{name:'Exportar',exact:true}).click();
  const packageDownload=page.waitForEvent('download');
  await studio.getByRole('button',{name:'Exportar pacote .ondas'}).click();
  const saved=await packageDownload;
  const packagePath=testInfo.outputPath('projeto-ondas.ondas');
  await saved.saveAs(packagePath);
  expect(saved.suggestedFilename()).toBe('projeto-ondas.ondas');
  await studio.getByLabel('Pacote de projeto Ondas').setInputFiles(packagePath);
  await expect(studio.getByRole('status').filter({hasText:'Projeto importado'})).toContainText('Projeto importado');

  const reloaded=page.frameLocator('iframe[title="Ondas — Estúdio de composição musical"]');
  await expect(reloaded.getByRole('region',{name:'Estúdio multipistas'}).locator('.audio-track')).toHaveCount(1,{timeout:60_000});
  await reloaded.getByRole('button',{name:'Compor',exact:true}).click();
  await expect(reloaded.locator('[data-roll-note]')).toHaveCount(1);

  await reloaded.getByRole('button',{name:'Tocar',exact:true}).click();
  await reloaded.getByRole('button',{name:'Piano em ecrã inteiro',exact:true}).click();
  await expect.poll(()=>page.frames().find(frame=>frame!==page.mainFrame())?.evaluate(()=>Boolean(document.fullscreenElement))).toBe(true);
  await page.keyboard.press('Escape');
  await testInfo.attach('integrated-evidence.json',{body:JSON.stringify({keys:49,wavPeak:audio.peak,package:saved.suggestedFilename(),persistence:true}),contentType:'application/json'});
});

test('heartbeat redireciona o estúdio aberto após revogação',async({page},testInfo)=>{
  test.setTimeout(140_000);
  await page.goto('/create/ondas',{waitUntil:'domcontentloaded'});
  const studio=page.frameLocator('iframe[title="Ondas — Estúdio de composição musical"]');
  await studio.getByRole('button',{name:'Ativar áudio'}).click();
  const key=studio.locator('[data-note="60"]');
  await key.dispatchEvent('pointerdown',{pointerId:2,pointerType:'mouse',button:0});
  await expect(key).toHaveClass(/pressed/);
  await key.dispatchEvent('pointerup',{pointerId:2,pointerType:'mouse',button:0});
  const started=Date.now();
  await pool.query("update licenses set status='revoked',revoked_at=now() where id=$1",[licenseId]);
  await expect(page).toHaveURL(/\/library\?access=revoked$/,{timeout:75_000});
  const elapsedMs=Date.now()-started;
  console.log(`[heartbeat] revocation redirect after ${elapsedMs} ms`);
  const reopened=await page.context().newPage();
  await reopened.goto('/create/ondas',{waitUntil:'domcontentloaded'});
  await expect(reopened).toHaveURL('/library?access=denied');
  await reopened.close();
  await testInfo.attach('revocation-heartbeat.json',{body:JSON.stringify({elapsedMs,redirect:'/library?access=revoked',reopen:'/library?access=denied'}),contentType:'application/json'});
});

function makeWav(){
  const rate=44_100,frames=rate/4,samples=new Float32Array(frames*2);
  for(let i=0;i<frames;i++)samples[i*2]=samples[i*2+1]=.2*Math.sin(i/rate*Math.PI*2*440);
  return Buffer.from(encodeWav([samples],rate));
}
