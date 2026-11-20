import {describe,expect,it} from 'vitest';
import {arrayToBase64,base64ToArray,importProjectPackage} from '../src/transfer/project-package';
describe('Pacote de transferência Ondas',()=>{
 it('preserva bytes de áudio sem alteração',()=>{const source=new Uint8Array([0,1,2,127,128,254,255]);expect([...base64ToArray(arrayToBase64(source.buffer))]).toEqual([...source])});
 it('rejeita formatos desconhecidos antes de alterar armazenamento',async()=>{const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)} as Storage;await expect(importProjectPackage({format:'outro',version:1,storage:{}},storage)).rejects.toThrow('formato não suportado');expect(values.size).toBe(0)});
});
