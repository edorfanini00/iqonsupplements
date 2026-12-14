"use client";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useStore } from "../store-shell";
import { ProductRail } from "../product-rail";
import { JournalPreview, SkincareCampaign } from "../editorial";
import { CampaignHero } from "../campaign-hero";
import { customerReviews, type CustomerReview } from "@/lib/reviews";
import { approvedSkincareResults } from "@/lib/skincare-results";
import { skincareAvailability } from "@/lib/skincare-copy";
import { SkincareDiscovery, SkincareReviews, SkinResults } from "./skincare-sections";
import "./skincare.css";
export function SkincareHome({designPreview=false,reviews}:{designPreview?:boolean;reviews?:CustomerReview[]}){
 const {products,mode}=useStore();const skin=products.filter(p=>p.category==="skincare");
 const sourceReviews=reviews??customerReviews;
 return <main id="main" className="skincare-home"><CampaignHero skincare skincareState={skincareAvailability(skin,mode)} featured={skin.find(p=>p.type==="Serum")||skin[0]}/><div className="skincare-step-rail"><Link href="/products/enzyme-gel-cleanser">Cleanse</Link><Link href="/products/hydra-c-ferulic-serum">Treat</Link><Link href="/products/copper-peptide-restore-cream">Moisturize</Link></div>
 <section className="skincare-home-products section-pad commerce-featured" id="routine"><div className="section-heading"><div><p className="eyebrow">THE SKINCARE COLLECTION</p><h2>The everyday skincare ritual.</h2></div><Link href="/collections/skincare" className="button button-outline">Explore skincare<ArrowRight size={18}/></Link></div><ProductRail products={skin} label="skincare products"/><Link href="/collections/skincare" className="button button-outline mobile-collection-action">Explore skincare<ArrowRight size={18}/></Link></section>
 <SkincareCampaign/>
 <SkinResults results={approvedSkincareResults} products={skin} showIllustrations/>
 <SkincareReviews reviews={sourceReviews.filter(r=>skin.some(p=>p.id===r.productId))} products={skin} designPreview={designPreview}/>
 <SkincareDiscovery/>
 <JournalPreview skincare/>
 </main>;
}
