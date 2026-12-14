// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,expect,it} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {newSkincareProducts,newSkincareImage} from '../../lib/new-skincare';
import {products} from '../../lib/catalog';
import {SkincareProductStory} from '../../app/skincare-product-story';
import {ProductGallery} from '../../app/product-gallery';

afterEach(cleanup);
describe('new-only media integration',()=>{
 for(const product of newSkincareProducts){
  it(`${product.id} renders its accepted packshot, texture imagery without unsolicited disclaimers and all comparison sizes`,()=>{
   const {container}=render(React.createElement(React.Fragment,null,
    React.createElement(ProductGallery,{product}),
    React.createElement(SkincareProductStory,{product,comparison:newSkincareProducts})));
   expect(container.querySelector('.visual-pack img')?.getAttribute('src')).toBe(product.image);
   expect(container.querySelector('.product-preview-note')).toBeNull();
   expect(container.querySelector('.visual-pack img')?.getAttribute('alt')).toBe(`IQON ${product.name} packaging, ${product.size}`);
   expect(container.querySelector('.skin-benefits-photo img')?.getAttribute('src')).toBe(newSkincareImage(product.id,'texture'));
   expect(container.querySelector('.skin-benefits-photo figcaption')).toBeNull();
   expect(container.querySelector('.skin-photo-label')?.textContent).toBe('TEXTURE STUDY');
   expect(Array.from(container.querySelectorAll('.skin-compare-product p span')).map(el=>el.textContent)).toEqual(newSkincareProducts.map(p=>p.size));
   expect(container.querySelector('.skin-application-photo img')?.getAttribute('src')).toBe(newSkincareImage(product.id,'editorial'));
   expect(container.querySelector('.visual-editorial img')?.getAttribute('src')).toBe(newSkincareImage(product.id,'editorial'));
   for(const selector of ['.visual-editorial img','.skin-application-photo img']){
    const image=container.querySelector(selector)!;
    expect(image.getAttribute('src')).toBe(`/images/skincare/new-products-only/${product.id}/editorial.webp`);
    expect(image.getAttribute('alt')).toBe(`IQON ${product.name} packaging beside an empty glass cylinder on a light grey surface`);
   }
   expect(container.innerHTML).not.toMatch(/image pending|editorial\.svg|illustrat|not verification|not a supplier photograph|not the finished formula|CGI visualization|AI-generated packaging/i);
  });
 }
 it('renders no unsolicited gallery preview disclaimers for supplements or skincare',()=>{
  for(const product of products){
   const {container}=render(React.createElement(ProductGallery,{product}));
   expect(container.querySelector('.product-preview-note')).toBeNull();
   expect(container.innerHTML).not.toMatch(/illustrat|not verification|not a supplier photograph|CGI visualization|AI-generated packaging/i);
   cleanup();
  }
 });
});
