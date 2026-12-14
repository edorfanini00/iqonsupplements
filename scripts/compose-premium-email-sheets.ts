/** Compose inspection sheets from actual rendered screenshots and source photos. */
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const out = resolve(process.argv[2]);
const all = JSON.parse(await readFile(`${out}/assets/provenance.json`, 'utf8')).sources as {name:string;originalWidth:number;originalHeight:number}[];
const selected=['creatine-context.jpg','nmn-context.jpg','retinol-context.jpg','serum-context.jpg','colostrum-context.jpg','creatine-monohydrate.jpg','hydra-c-ferulic-serum.jpg','nmn.jpg','retinol-rx.jpg'];
const cards: sharp.OverlayOptions[]=[];
for(const [i,name] of selected.entries()) {
 const item=all.find(a=>a.name===name)!;
 cards.push({input:await sharp(`${out}/assets/${name}`).resize(300,240,{fit:'contain',background:'#eff1ef'}).png().toBuffer(),left:16+(i%3)*320,top:16+Math.floor(i/3)*300});
 cards.push({input:Buffer.from(`<svg width="300" height="44"><rect width="300" height="44" fill="#fff"/><text x="8" y="18" font-family="Arial" font-size="13">${name}</text><text x="8" y="37" font-family="Arial" font-size="12" fill="#626b6c">Source ${item.originalWidth} × ${item.originalHeight} px</text></svg>`),left:16+(i%3)*320,top:260+Math.floor(i/3)*300});
}
await sharp({create:{width:976,height:916,channels:3,background:'#fff'}}).composite(cards).png().toFile(`${out}/selected-assets-contact-sheet.png`);
const families=[['review-request-single','Reviews'],['usage-skincare','Product guidance'],['reminder','Optional reorder']];
const pieces: sharp.OverlayOptions[]=[];
for(const [i,[slug,label]] of families.entries()) {
 pieces.push({input:Buffer.from(`<svg width="390" height="66"><rect width="390" height="66" fill="#edf0ef"/><text x="0" y="25" font-family="Arial" font-size="20" fill="#242928">${label}</text><text x="0" y="49" font-family="Arial" font-size="13" fill="#626b6c">390 px · first 844 px · light preview</text></svg>`),left:28+i*418,top:24});
 pieces.push({input:await readFile(`${out}/screenshots/${slug}-mobile-390-light-first-fold-844.png`),left:28+i*418,top:96});
}
await sharp({create:{width:1282,height:968,channels:3,background:'#edf0ef'}}).composite(pieces).png().toFile(`${out}/three-family-comparison.png`);
const slugs=['review-request','review-request-single','review-reminder','usage','reminder','usage-skincare','usage-colostrum','review-skincare'];
for(const mode of ['light','simulated-dark']) {
 const tiles: sharp.OverlayOptions[]=[];
 for(const [i,slug] of slugs.entries()) {
  tiles.push({input:await sharp(`${out}/screenshots/${slug}-mobile-390-${mode}-first-fold-844.png`).resize(260).png().toBuffer(),left:12+(i%4)*284,top:40+Math.floor(i/4)*610});
  tiles.push({input:Buffer.from(`<svg width="260" height="26"><text x="0" y="18" font-family="Arial" font-size="13">${slug}</text></svg>`),left:12+(i%4)*284,top:8+Math.floor(i/4)*610});
 }
 await sharp({create:{width:1136,height:1220,channels:3,background:'#e6e9e7'}}).composite(tiles).png().toFile(`${out}/all-variants-${mode}-inspection.png`);
}
console.log('Composed selected asset sheet, three family comparison, and all variant light/dark inspection sheets');
