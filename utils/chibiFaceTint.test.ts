import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import highlights from '../apps/room3d/chibi/faceHighlights.json';
import {cleanFace,highlightStyles} from '../apps/room3d/chibi/faceAppearance';
const {PNG}=createRequire(createRequire(import.meta.url).resolve('qrcode'))('pngjs');
const rgba=(file:string|Buffer)=>PNG.sync.read(typeof file==='string'?readFileSync(file):file) as {width:number,height:number,data:Buffer};
describe('white highlight masks',()=>{
 it('publishes six distinct pure-white masks with traceable sources and original coordinates',async()=>{
  expect(Object.keys(highlights.assets)).toHaveLength(6);
  const hashes=new Set<string>();
  for(const id of highlightStyles){
   expect(cleanFace({highlight:id}).highlight).toBe(id);
   const asset=highlights.assets[`highlight-${id}` as keyof typeof highlights.assets];
   const bytes=readFileSync(`public/${asset.src}`);
   expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256);
   expect(createHash('sha256').update(readFileSync(`public/${asset.source}`)).digest('hex')).toBe(asset.sourceSha256);
   const {data,width,height}=rgba(bytes),iris=rgba(`public/room3d/face/iris-${asset.sourceStyle}-open.png`).data;
   expect([width,height]).toEqual([472,472]);
   const sides=[0,0];
   for(let i=0;i<data.length;i+=4)if(data[i+3]){
    expect([...data.subarray(i,i+3)]).toEqual([255,255,255]);
    expect(iris[i+3]).toBeGreaterThan(239);
    sides[(i/4)%472<236?0:1]++;
   }
   expect(Math.min(...sides)).toBeGreaterThan(8);hashes.add(asset.sha256);
  }
  expect(hashes.size).toBe(6);
 });
});
