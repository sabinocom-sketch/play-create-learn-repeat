import {test,expect} from '../fixtures';
test('build integrado inicia áudio sem registar uma nova PWA',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('/');await expect(page.locator('.key')).toHaveCount(49);
 await page.getByRole('button',{name:'Ativar áudio'}).click();await expect(page.getByText('Áudio ativo',{exact:true})).toBeVisible();
 await page.reload();await expect(page.locator('.key')).toHaveCount(49);
 expect(await page.evaluate(async()=>(await navigator.serviceWorker.getRegistrations()).length)).toBe(0);expect(errors).toEqual([]);
});
