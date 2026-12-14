"use client";
import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useStore } from "./store-shell";
import { collectionBuyerPaths, FORMAT_GUIDE, LABEL_GUIDE } from "@/lib/buyer-paths";
import type { Category } from "@/lib/catalog";
import "./collection-guide.css";

export function CollectionGuide({department}:{department:Category}) {
  const {products, mode} = useStore();
  const paths = collectionBuyerPaths(department, products, mode);
  const skin = department === "skincare";
  if (!paths.length) return null;
  return <section id={`buyer-paths-${department}`} className="collection-guide focused-guide section-pad" aria-labelledby={`buyer-heading-${department}`}>
    <div className="collection-guide-heading">
      <div><p className="eyebrow">A PLACE TO START</p><h2 id={`buyer-heading-${department}`}>{skin ? "Choose a step with care." : "Find your starting point."}</h2></div>
      <p>{skin ? "Explore roles, ingredients and cautions. This is a guide to individual choices, not a complete routine." : "Start with what you came for. Compare alternatives and choose only what fits."}</p>
    </div>
    <nav className="buyer-path-nav" aria-label={skin ? "Skincare guide topics" : "Supplement guide topics"}>
      {paths.map(path => <a key={path.id} href={`#buyer-path-${path.id}`}>{path.title}</a>)}
      <a href="#main">Back to the full catalog</a>
    </nav>
    {skin && <p className="buyer-path-caution">Retinol Rx, Copper Peptide Restore Cream, Exfoliating Pads and Enzyme Gel Cleanser are not a generic routine. Their retinol or exfoliating ingredients need consideration together. Peptide Anti Wrinkle Day Cream also contains a vitamin A ester. Introduce new steps one at a time and follow each product label.</p>}
    <div className="buyer-path-list">
      {paths.map(path => <article id={`buyer-path-${path.id}`} key={path.id} className="buyer-path" aria-labelledby={`path-heading-${path.id}`}>
        <div className="buyer-path-heading"><h3 id={`path-heading-${path.id}`}>{path.title}</h3><p>{path.description}</p>{path.choice && <p className="buyer-path-choice">{path.choice}</p>}</div>
        <ul className="buyer-path-products">{path.products.map(({product, note, status}) => <li key={product.id}>
          <Link href={`/products/${product.id}`} className="buyer-path-product">
            <img src={product.image} alt="" loading="lazy" width={120} height={150}/>
            <span><span className="buyer-path-name">{product.name.replace(/[-‒–—―]/g, " ")}</span><span className="buyer-path-note">{note}</span><small>{status}</small><span className="buyer-path-action">View product details<ArrowUpRight size={15} aria-hidden="true"/></span></span>
          </Link>
        </li>)}</ul>
      </article>)}
    </div>
    <div className="buyer-path-education">{skin
      ? <p>Use each product page for the full ingredient list, directions and cautions. No additional product is necessary to complete this guide.</p>
      : <><p>Serving sizes, pack details and directions stay on each product page.</p><Link href={`/journal/${FORMAT_GUIDE}`}>Compare supplement formats<ArrowUpRight size={15}/></Link><Link href={`/journal/${LABEL_GUIDE}`}>How to read a supplement label<ArrowUpRight size={15}/></Link></>}
    </div>
  </section>;
}


export function CollectionGuideNavigation({category}:{category:Category|"all"}) {
  const {products, mode} = useStore();
  const departments = (["supplements", "skincare"] as const).filter(department =>
    (category === "all" || category === department) && collectionBuyerPaths(department, products, mode).length > 0);
  if (!departments.length) return null;
  return <nav className="catalog-buyer-paths" aria-label="Help choosing a product">{departments.map(department =>
    <a key={department} href={`#buyer-paths-${department}`}>{department === "skincare" ? "Explore skincare roles" : "Find a supplement starting point"}<ArrowRight size={16}/></a>
  )}</nav>;
}
