import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import { CustomerReviews } from "../customer-reviews";
import { getPublishedReviews } from "@/lib/reviews/public";
// Keep the root layout's noindex until the owner lifts indexing on /reviews.
export const metadata:Metadata={title:"Customer reviews | IQON",description:"Customer perspectives on the IQON supplement and skincare collections."};
export default async function ReviewsPage({searchParams}:{searchParams:Promise<{collection?:string}>}){
 const {collection}=await searchParams;
 const category=collection==='skincare'||collection==='supplements'?collection:undefined;
 const reviews=await getPublishedReviews({category});
 return <main id="main"><header className="content-heading section-pad"><p className="eyebrow">THE IQON COMMUNITY</p><h1>Your experience{" "}<br/>has a place here.</h1><p>{category?`Customer perspectives on the IQON ${category} collection.`:'Customer perspectives on the IQON supplement and skincare collections.'}</p></header><CustomerReviews category={category} reviews={reviews}/><section className="reviews-care section-pad"><h2>Questions before you choose?</h2><Link className="under-link" href="/help">Visit questions & care<ArrowUpRight size={17}/></Link></section></main>;
}
