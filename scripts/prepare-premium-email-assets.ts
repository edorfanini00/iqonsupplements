/** Local-only format conversion. No upload or provider access. */
import sharp from 'sharp';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { products } from '../lib/catalog';
const out = 'public/images/email/premium-lifecycle';
await mkdir(out, { recursive: true });
const sources = [
  ...products.map(p => ({ name: `${p.id}.jpg`, source: `public${p.image}`, role: 'packaging' })),
  { name: 'creatine-context.jpg', source: 'public/images/product-editorial/creatine-monohydrate.webp', role: 'creatine beside water and powder' },
  { name: 'nmn-context.jpg', source: 'public/images/product-editorial/nmn.webp', role: 'NMN beside water and a capsule' },
  { name: 'nmn-hand.jpg', source: 'public/images/supplements/17_hero_nmn_hand.webp', role: 'NMN held in a hand' },
  { name: 'retinol-context.jpg', source: 'public/images/pdp-stories-v5/retinol-rx-use.webp', role: 'skincare application context' },
  { name: 'serum-context.jpg', source: 'public/images/pdp-stories-v5/hydra-c-ferulic-serum-use.webp', role: 'skincare application context' },
  { name: 'colostrum-context.jpg', source: 'public/images/editorial/iqon-ritual-hero-v34.webp', role: 'approved colostrum hands stirring hero' },
];
const records = [];
for (const item of sources) {
  const bytes = await readFile(item.source), meta = await sharp(bytes).metadata();
  const output = await sharp(bytes).resize({ width: 1200, height: 1500, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  await writeFile(`${out}/${item.name}`, output);
  records.push({ ...item, originalWidth: meta.width, originalHeight: meta.height, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: output.length });
}
// Trim transparent/white canvas from the genuine artwork without changing its pixels.
const { data, info } = await sharp('public/images/brand/iqon-logo.png').ensureAlpha().raw().toBuffer({resolveWithObject:true});
let left=info.width, top=info.height, right=0, bottom=0;
for(let y=0;y<info.height;y++) for(let x=0;x<info.width;x++) {
  const i=(y*info.width+x)*4;
  if(data[i+3]>128 && data[i]<120 && data[i+1]<120 && data[i+2]<120) {left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
}
left=Math.max(0,left-3);top=Math.max(0,top-3);right=Math.min(info.width-1,right+3);bottom=Math.min(info.height-1,bottom+3);
await sharp('public/images/brand/iqon-logo.png').extract({left,top,width:right-left+1,height:bottom-top+1}).flatten({background:'#ffffff'}).png().toFile(`${out}/logo.png`);
await writeFile(`${out}/provenance.json`, JSON.stringify({ status: 'LOCAL DRAFT. New JPEG URLs require approved hosting before any send.', transformation: 'Format conversion and downscale only; logo whitespace trimmed; no generated pixels or altered labels.', sources: records }, null, 2)+'\n');
console.log(`${records.length} photographs converted locally`);
