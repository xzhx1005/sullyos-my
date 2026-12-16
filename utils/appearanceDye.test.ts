import {expect,it} from 'vitest';
import {tintAppearancePixels} from '../apps/room3d/chibi/appearanceColors';
it('switches back to a uniform color without a stale gradient',()=>{
 const pixels=new Uint8ClampedArray(Array.from({length:11},()=>[128,128,128,255]).flat());
 tintAppearancePixels(pixels,1,11,'#cc8855');expect([...pixels.slice(0,4)]).toEqual([...pixels.slice(-4)]);
});
