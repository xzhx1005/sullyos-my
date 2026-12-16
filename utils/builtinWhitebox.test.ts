import {describe,it,expect} from 'vitest';
import {BUILTIN_WHITEBOX_PRESETS} from './builtinWhitebox';
import {decorationPatches} from './chatDecoration';
import {portableCssImages} from './cssImageAssets';

// Export may re-encode embedded art (base64 ↔ percent-encoded, blobref round trip); compare decoded bytes and CSS.
const normalizeImages=(css:string)=>css
 .replace(/data:image\/([\w.+-]+);base64,([^"\n]*)/g,(_,type,body)=>'img:'+type+':'+Buffer.from(body,'base64').toString('base64'))
 .replace(/data:image\/([\w.+-]+),([^"\n]*)/g,(_,type,body)=>'img:'+type+':'+Buffer.from(decodeURIComponent(body),'utf8').toString('base64'));

// 头像尺寸是每个内置白框自己的布局决定，不是对所有作品都成立的常量。
const AVATAR_SIZES:Record<string,'small'|'medium'|'large'>={
 'builtin-silver-halo':'small',
 'builtin-cake-rabbit':'medium',
};

describe('bundled whitebox outfits',()=>{
 it.each(BUILTIN_WHITEBOX_PRESETS)('$name is portable and applies a complete outfit without changing sounds',async item=>{
  const preset=item.read();
  const avatarSize=AVATAR_SIZES[item.id]??'medium';
  expect(preset.parts.layout?.chatAvatarSize).toBe(avatarSize);
  expect(preset.parts.css).toMatch(/data:image\/(?:svg\+xml|png|jpeg|webp)/);
  expect(preset.parts.css).not.toMatch(/url\(["']?https?:/);
  const patch=await decorationPatches(preset,['layout','bubbles','background','psyche','css'],'character',{id:'sample',chatSound:{src:'ding'}} as any,{} as any);
  expect(patch.character.chromeCustomCss).toContain('blobref:');expect(normalizeImages(await portableCssImages(patch.character.chromeCustomCss!))).toBe(normalizeImages(preset.parts.css!));
  expect(patch.character.chatAppearance?.chatAvatarSize).toBe(avatarSize);
  expect(patch.character.chatSound).toEqual({src:'ding'});
 });
 it('keeps builtins unchanged when a returned copy is edited',()=>{
  const item=BUILTIN_WHITEBOX_PRESETS[0];const p=item.read();p.parts.css='changed';
  expect(item.read().parts.css).not.toBe('changed');
 });
 it('applies 银晕 with a timestamp below every visible avatar',async()=>{
  const preset=BUILTIN_WHITEBOX_PRESETS.find(item=>item.id==='builtin-silver-halo')!.read();
  const patch=await decorationPatches(preset,['layout'],'character',{id:'sample'} as any,{} as any);
  expect(patch.character.chatAppearance).toMatchObject({chatAvatarMode:'every_message',chatTimestampPosition:'below_avatar',chatShowTimestamp:'always',chatHeaderDensity:'compact',chatBubbleFontSize:0,chatBubbleLineHeight:0});
 });
});
