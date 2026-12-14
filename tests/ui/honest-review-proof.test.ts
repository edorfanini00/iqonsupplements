// @vitest-environment jsdom
import React from 'react';
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CustomerReviews,ProductReviewLink} from '../../app/customer-reviews';
import {CommunityReviews} from '../../app/community-reviews';
import {products} from '../../lib/catalog';
import {SHIPPING_NOTE} from '../../lib/commerce-policy';
import {supplementDetails} from '../../lib/supplement-details';
import type {CustomerReview} from '../../lib/reviews';

afterEach(cleanup);
const review:CustomerReview={id:'synthetic-published-review',productId:'creatine-monohydrate',author:'Test buyer',rating:2,title:'Packaging could improve',text:'The outer box was difficult to open.',date:'2026-12-01',verifiedPurchase:true};

it.each([...products.map(product=>product.id),'unknown-product',undefined])('shows only sourced proof with empty reviews for %s',productId=>{
 const {container}=render(React.createElement(CustomerReviews,{productId,reviews:[]}));
 expect(screen.getByRole('heading',{name:'Confidence in the details.'})).toBeTruthy();
 expect(screen.getByText(SHIPPING_NOTE)).toBeTruthy();
 expect(screen.getByRole('link',{name:'Shipping policy'}).getAttribute('href')).toBe('/policies/shipping-policy');
 expect(screen.getByRole('link',{name:'Read the refund policy'}).getAttribute('href')).toBe('/policies/refund-policy');
 expect(screen.getByRole('link',{name:'Visit help'}).getAttribute('href')).toBe('/help');
 expect(screen.getByRole('link',{name:'info@iqonhealth.com'}).getAttribute('href')).toBe('mailto:info@iqonhealth.com');
 expect(container.textContent).toContain('We publish verified buyer reviews as they arrive, whether positive or critical. We do not offer incentives for reviews.');
 expect(container.querySelector('.review-stars,.review-summary,.review-average,.review-count,.review-grid,img,svg,video')).toBeNull();
 expect(container.textContent).not.toMatch(/[—–]| - |[★☆]|\d+\+? reviews?|out of 5|after launch|collection launches|no customer reviews|Sample rating|Design sample|Verified purchase|ISO|FDA|cGMP|clinically|cure|treat|prevent/i);
 const country=productId?supplementDetails[productId]?.country:undefined;
 if(country)expect(screen.getByText(`Country of manufacture: ${country}.`)).toBeTruthy();
 else expect(container.textContent).not.toContain('Country of manufacture');
 if(productId)expect(renderToStaticMarkup(React.createElement(ProductReviewLink,{productId,reviews:[]}))).toBe('');
});

it('replaces proof with the genuine published card, including critical reviews',()=>{
 const props={productId:review.productId,reviews:[] as CustomerReview[]};
 const {container,rerender}=render(React.createElement(CustomerReviews,props));
 expect(container.querySelector('.review-proof')).not.toBeNull();
 rerender(React.createElement(CustomerReviews,{...props,reviews:[review]}));
 expect(container.querySelector('.review-proof')).toBeNull();
 expect(container.querySelectorAll('.review-grid article')).toHaveLength(1);
 expect(screen.getByText(review.title)).toBeTruthy();
 expect(screen.getByText(review.text)).toBeTruthy();
 expect(screen.getByText(review.author)).toBeTruthy();
 expect(screen.getByText('Verified purchase')).toBeTruthy();
 expect(screen.getByText('1 review')).toBeTruthy();
 expect(screen.getAllByRole('img',{name:'2.0 out of 5 stars'})).toHaveLength(2);
 expect(container.querySelector('time')?.getAttribute('datetime')).toBe(review.date);
});

it('keeps proof when only another product or collection has reviews',()=>{
 for(const props of [{productId:'hyaluronic-serum'},{category:'skincare' as const}]){
  const html=renderToStaticMarkup(React.createElement(CustomerReviews,{...props,reviews:[review]}));
  expect(html).toContain('Confidence in the details.');
  expect(html).not.toContain(review.title);
  expect(html).not.toContain('review-stars');
 }
});

it.each(['supplements','skincare'] as const)('keeps the %s homepage community empty when there are no published reviews',category=>{
 expect(renderToStaticMarkup(React.createElement(CommunityReviews,{category,reviews:[],products}))).toBe('');
});

it('preserves explicitly requested design previews and gives genuine reviews precedence',()=>{
 const props={productId:review.productId,designPreview:true};
 const sample=renderToStaticMarkup(React.createElement(CustomerReviews,{...props,reviews:[]}));
 expect(sample).toContain('Sample rating: 4.9 out of 5 stars');
 expect(sample).toContain('400+ reviews');
 expect(sample).not.toContain('review-proof');
 const published=renderToStaticMarkup(React.createElement(CustomerReviews,{...props,reviews:[review]}));
 expect(published).toContain(review.title);
 expect(published).not.toMatch(/Sample rating|400\+ reviews|review-proof/);
});
