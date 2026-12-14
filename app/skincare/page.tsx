import type { Metadata } from "next";
import { SkincareHome } from "./skincare-home";
import { publicPageMetadata } from "@/lib/seo.server";
import { getPublishedReviews } from "@/lib/reviews/public";
export async function generateMetadata():Promise<Metadata>{return publicPageMetadata({path:"/skincare",title:"Skincare | IQON",description:"Explore the IQON skincare collection. Cleanser, serum and moisturizer, with a place for every step.",image:"/images/store/campaign-skincare.webp",requiresLiveCatalog:false,catalogCategory:"skincare"});}
export default async function SkincarePage(){
 // Keep clearly marked layout samples on development and Vercel draft previews only.
 const designPreview=process.env.VERCEL_ENV==="preview"||process.env.NODE_ENV==="development";
 const reviews=await getPublishedReviews({category:"skincare"});
 return <SkincareHome designPreview={designPreview} reviews={reviews}/>;
}
