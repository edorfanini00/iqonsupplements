import { ArrowUpRight, Star } from "lucide-react";
import { customerReviews, type CustomerReview } from "@/lib/reviews";
import { products, type Category } from "@/lib/catalog";
import { previewReviewSummaries } from "@/lib/review-design-preview";
import { SHIPPING_NOTE } from "@/lib/commerce-policy";
import { supplementDetails } from "@/lib/supplement-details";
import { STORE_POLICIES } from "@/lib/store-policies";
import "./customer-reviews.css";

function RatingStars({rating,sample=false}:{rating?:number;sample?:boolean}) {
 const value=Math.max(0,Math.min(5,rating??0));
 return <span className="review-stars" role="img" aria-label={rating===undefined?"No customer ratings yet":`${sample?"Sample rating: ":""}${value.toFixed(1)} out of 5 stars`}>
  {[1,2,3,4,5].map(n=><span className="review-star" key={n} aria-hidden="true"><Star size={16}/><span style={{width:`${Math.max(0,Math.min(1,value-n+1))*100}%`}}><Star size={16} fill="currentColor"/></span></span>)}
 </span>;
}

function reviewSummary(reviews:CustomerReview[],productId?:string,designPreview=false) {
 const sample=designPreview&&reviews.length===0&&productId?previewReviewSummaries[productId]:undefined;
 const average=reviews.length?reviews.reduce((sum,review)=>sum+review.rating,0)/reviews.length:sample?.rating;
 const count=reviews.length||sample?.count||0;
 return {average,isSample:!!sample,countLabel:`${count}${sample?"+":""} ${count===1?"review":"reviews"}`};
}

export function ProductReviewLink({productId,designPreview=false,reviews:providedReviews}:{productId:string;designPreview?:boolean;reviews?:CustomerReview[]}) {
 const source=providedReviews??customerReviews;
 const reviews=source.filter(review=>review.productId===productId);
 const {average,isSample,countLabel}=reviewSummary(reviews,productId,designPreview);
 if(average===undefined)return null;
 return <a href="#reviews" className="product-review-link">
  <RatingStars rating={average} sample={isSample}/>
  <span>{average===undefined?"Customer reviews":`${average.toFixed(1)} / 5 · ${countLabel}`}</span>
  <ArrowUpRight size={13} aria-hidden="true"/>
 </a>;
}

export function CustomerReviews({productId,category,designPreview=false,reviews:providedReviews}:{productId?:string;productName?:string;category?:Category;designPreview?:boolean;reviews?:CustomerReview[]}) {
 const source=providedReviews??customerReviews;
 const reviews=source.filter(r=>(!productId||r.productId===productId)&&(!category||products.some(p=>p.id===r.productId&&p.category===category)));
 const {average,isSample,countLabel}=reviewSummary(reviews,productId,designPreview);
 const isEmpty=reviews.length===0&&!isSample;
 const country=productId?supplementDetails[productId]?.country:undefined;
 return <section className="customer-reviews section-pad" id="reviews" aria-labelledby="reviews-heading">
  <div className="section-heading">
   <div><p className="eyebrow">{isEmpty?"THE IQON DETAILS":"THE IQON COMMUNITY"}</p><h2 id="reviews-heading">{isEmpty?"Confidence in the details.":"Customer reviews."}</h2></div>
   {average!==undefined&&<div className="review-summary">
    <RatingStars rating={average} sample={isSample}/>
    <span className="review-count">{countLabel}</span>
   </div>}
  </div>
  {average!==undefined&&<p className="review-average">{average.toFixed(1)} / 5{!isSample&&<span>From {reviews.length} customer {reviews.length===1?"review":"reviews"}</span>}</p>}
  {reviews.length>0?<div className="review-grid">{reviews.map(review=><article key={review.id}>
   <RatingStars rating={review.rating}/>{review.title?<h3>{review.title}</h3>:null}<p>{review.text}</p>
   <footer><span>{review.author}{review.verifiedPurchase&&<small>Verified purchase</small>}</span><time dateTime={review.date}>{new Date(review.date).toLocaleDateString("en-US",{month:"short",year:"numeric",timeZone:"UTC"})}</time></footer>
  </article>)}</div>:isSample?<p className="review-preview-note">Customer reviews will appear here after the collection launches.</p>:<div className="review-proof">
   <div className="review-proof-details">
    <div><h3>Shipping, clearly.</h3><p>{SHIPPING_NOTE}</p><a href={STORE_POLICIES.shipping.href}>Shipping policy</a></div>
    <div><h3>Questions & care.</h3><p>Contact <a href="mailto:info@iqonhealth.com">info@iqonhealth.com</a> for help with your order.</p><div className="review-proof-links"><a href="/help">Visit help</a><a href={STORE_POLICIES.refund.href}>Read the refund policy</a></div></div>
    {country&&<div><h3>Product origin.</h3><p>Country of manufacture: {country}.</p></div>}
   </div>
   <div className="review-proof-policy"><h3>Real experiences, shared honestly.</h3><p>We publish verified buyer reviews as they arrive, whether positive or critical. We do not offer incentives for reviews.</p></div>
  </div>}
 </section>;
}
