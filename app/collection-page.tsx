"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight, Search, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ProductCard, useStore } from "./store-shell";
import { CollectionGuide, CollectionGuideNavigation } from "./collection-guide";
import { HumanStory } from "./editorial";
import { formatHref, formatSlug, formatLabel } from "@/lib/departments";
import { isComingSoon, isOrderable } from "@/lib/commerce-policy";
import { FORMAT_GUIDE, LABEL_GUIDE, orderableFormats } from "@/lib/buyer-paths";
import type { Category } from "@/lib/catalog";
import { withComingSoonSkincareCards } from "@/lib/new-skincare";
import { allProductsSubtitle, skincareAvailability, skincareCollectionSubtitle, skincareDepartmentLabel } from "@/lib/skincare-copy";

export function CollectionPage({category,initialFormat="all",initialSort="featured"}:{category:Category|"all";initialFormat?:string;initialSort?:string}) {
 const {products,mode}=useStore();const router=useRouter();const [query,setQuery]=useState("");const skin=category==="skincare";
 const base=(skin?withComingSoonSkincareCards(products):products).filter(p=>category==="all"||p.category===category);const filter=base.find(p=>formatSlug(p.type)===initialFormat)?.type||"all";
 const sort=["featured","low","high","name"].includes(initialSort)?initialSort:"featured";
 const visible=base.filter(p=>(filter==="all"||p.type===filter)&&`${p.name} ${p.descriptor}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>sort==="name"?a.name.localeCompare(b.name):sort==="low"||sort==="high"?(a.pricePending!==b.pricePending?Number(!!a.pricePending)-Number(!!b.pricePending):sort==="low"?a.price-b.price:b.price-a.price):Number(a.number)-Number(b.number));
 // Derived from the current catalog, never a fixed count: what can be ordered now, and what is a preview.
 // Skincare wording follows the same per-product orderability, so a later hold restores the preview copy.
 const skinState=skincareAvailability(base,mode);const skinPreview=base.some(p=>p.category==="skincare"&&isComingSoon(p));const supplementsOrderable=base.some(p=>p.category==="supplements"&&isOrderable(p,mode));const formats=category==="supplements"?orderableFormats(base,mode):[];
 const href=(order=sort,keepFilter=true)=>{const params=new URLSearchParams();if(keepFilter&&filter!=="all")params.set("format",formatSlug(filter));if(order!=="featured")params.set("sort",order);return `/collections/${category}${params.size?`?${params}`:""}`;};
 return <main id="main" className="collection-store direct-catalog">
  <header className="catalog-heading section-pad"><p className="eyebrow">THE IQON COLLECTION</p><h1>{category==="all"?"All IQON products.":skin?"Skincare.":"All supplements."}</h1><p>{skin?skincareCollectionSubtitle(skinState):category==="all"?allProductsSubtitle(skinState,supplementsOrderable,skinPreview):"Find your everyday essentials."}</p></header>
  <section className="catalog-shopping section-pad" aria-label="Shop products"><div className="catalog-toolbar"><label className="catalog-search"><Search size={20}/><input type="search" aria-label="Find a product" placeholder="Find a product" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button aria-label="Clear product search" onClick={()=>setQuery("")}><X size={18}/></button>}</label><div className="catalog-count" aria-live="polite">{visible.length} products</div><Select value={sort} onValueChange={v=>router.push(href(v),{scroll:false})}><SelectTrigger aria-label="Sort products"><SelectValue>{({featured:"Featured",name:"Name: A to Z",low:"Price: low to high",high:"Price: high to low"} as Record<string,string>)[sort]}</SelectValue></SelectTrigger><SelectContent><SelectItem value="featured">Featured</SelectItem><SelectItem value="name">Name: A to Z</SelectItem>{base.some(p=>!isComingSoon(p)&&!p.pricePending)&&<><SelectItem value="low">Price: low to high</SelectItem><SelectItem value="high">Price: high to low</SelectItem></>}</SelectContent></Select></div>
  {filter!=="all"&&<Link className="active-format legacy-filter" href={href(sort,false)}>Showing {formatLabel(filter)} · Show all products<X size={16}/></Link>}
  {category==="all"&&<nav className="catalog-departments" aria-label="Product collections"><Link href="/collections/supplements">Supplements<ArrowRight size={16}/></Link><Link href="/collections/skincare">{skincareDepartmentLabel(skinState,skinPreview)}<ArrowRight size={16}/></Link></nav>}
  {category==="supplements"&&<div className="catalog-selection">{formats.length>1&&<nav className="catalog-formats" aria-label="Shop by format"><span>Shop by format</span>{formats.map(f=><Link key={f} href={filter===f?href(sort,false):formatHref("supplements",f)} aria-current={filter===f?"true":undefined}>{formatLabel(f)}</Link>)}</nav>}<p className="catalog-guides"><span>Choosing between formats? <Link href={`/journal/${FORMAT_GUIDE}`}>Find a format that fits<ArrowUpRight size={14}/></Link></span> <span>Comparing formulas? <Link href={`/journal/${LABEL_GUIDE}`}>Read the label with confidence<ArrowUpRight size={14}/></Link></span></p></div>}
  <CollectionGuideNavigation category={category}/>
  <div className="product-grid direct-catalog-grid">{visible.map(p=><ProductCard key={p.id} product={p}/>)}</div>
  {!visible.length&&<div className="catalog-empty"><h2>{mode==="unavailable"?"We’ll be back shortly.":query?"No products found.":"More to come."}</h2><p>{mode==="unavailable"?"Please try again shortly.":query?"Try another product name or clear your search.":"This collection is coming soon."}</p>{query&&<button className="button button-dark" onClick={()=>setQuery("")}>Show all products</button>}</div>}
  </section>{category!=="skincare"&&<CollectionGuide department="supplements"/>}{category!=="supplements"&&<CollectionGuide department="skincare"/>}<HumanStory skincare={skin} compact/>
 </main>;
}
