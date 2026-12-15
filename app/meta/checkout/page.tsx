import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { money } from "@/lib/catalog";
import type { MetaCartError } from "@/lib/meta-commerce";
import { metaLanding } from "@/lib/meta-commerce.server";
import { MetaContinueForm } from "./continue-form";

export const dynamic="force-dynamic";
// Never indexed; "same-origin" keeps the lines and code out of any cross-site referrer while preserving the
// Origin header that the same-origin form post requires (a "no-referrer" policy would send Origin: null).
export const metadata:Metadata={title:"Your Instagram selection | IQON",robots:{index:false,follow:false},referrer:"same-origin"};

const MESSAGES:Record<MetaCartError,string>={
  invalid:"This shopping link isn’t complete. Please return to Instagram and try again, or explore the collection here.",
  duplicate:"This shopping link lists a product more than once. Please return to Instagram and try again.",
  quantity:"Each product can be ordered in quantities from 1 to 20. Please return to Instagram and update your cart.",
  coupon:"This discount code can’t be used. Please return to Instagram and try again without it.",
  unknown:"One or more products in this link aren’t available on our website.",
  unavailable:"One or more products in this selection aren’t available to order right now.",
  stock:"We don’t have enough of one of these products right now. Please choose a smaller quantity.",
  code:"This discount code doesn’t apply to your selection.",
  provider:"Checkout is temporarily unavailable. Please try again in a moment.",
  closed:"Orders are not open on this website right now.",
  session:"Your checkout session expired. Please open the link from Instagram again.",
};

type Props={searchParams:Promise<Record<string,string|string[]|undefined>>};
export default async function MetaCheckoutPage({searchParams}:Props){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(await searchParams))for(const item of Array.isArray(value)?value:value===undefined?[]:[value])params.append(key,item);
  const state=await metaLanding(params);
  if(state.kind==="error")return <main id="main">
    <div className="checkout-heading section-pad"><h1>Your selection.</h1></div>
    <div className="section-pad checkout-empty"><div className="commerce-message" role="alert"><p>{MESSAGES[state.error]}</p></div>
      {state.retry&&state.error==="provider"&&<p><Link href={state.retry} className="under-link">Try again <ArrowRight size={17}/></Link></p>}
      <Link href="/collections/skincare" className="button button-dark">Explore skincare <ArrowRight size={17}/></Link></div>
  </main>;
  const codeRefused=state.notice==="code"&&!!state.coupon;
  return <main id="main">
    <div className="checkout-heading section-pad"><h1>Your selection.</h1><p>Your Instagram cart, ready for secure checkout.</p></div>
    {state.notice&&<div className="commerce-message section-pad" role="alert"><p>{MESSAGES[state.notice]}</p></div>}
    <div className="checkout-layout section-pad">
      <div className="checkout-lines">{state.lines.map(line=><article className="cart-line" key={line.handle}>
        <Link href={`/products/${line.handle}`}><img src={line.image} alt={line.name}/></Link>
        <div className="cart-line-info"><Link href={`/products/${line.handle}`}><h3>{line.name}</h3></Link><p>{line.size}</p><small>One time purchase · Quantity {line.quantity}</small>
          <div className="cart-line-bottom"><span>{money(line.unitPrice,state.currency)} each</span><strong className="bag-price">{money(line.lineTotal,state.currency)}</strong></div></div>
      </article>)}</div>
      <aside className="checkout-summary"><h2>Order summary</h2><dl>
        <div><dt>Products ({state.lines.reduce((sum,line)=>sum+line.quantity,0)})</dt><dd>{money(state.subtotal,state.currency)}</dd></div>
        {state.coupon&&!codeRefused&&<div><dt>Discount code</dt><dd>{state.coupon}</dd></div>}
        <div><dt>Shipping</dt><dd>Calculated at checkout</dd></div>
        <div><dt>Tax</dt><dd>Calculated at checkout</dd></div>
        <div><dt>Subtotal</dt><dd>{money(state.subtotal,state.currency)}</dd></div>
      </dl>
      <p><LockKeyhole size={14}/> Payment is completed securely with Shopify. This selection is separate from your IQON bag.</p>
      {codeRefused
        ?<MetaContinueForm products={state.products} className="button button-dark full-width">Continue without the code<ArrowRight size={17}/></MetaContinueForm>
        :<MetaContinueForm products={state.products} coupon={state.coupon} className="button button-dark full-width">Continue to secure checkout<ArrowRight size={17}/></MetaContinueForm>}
      <Link href="/collections/skincare" className="under-link">Continue shopping <ArrowRight size={17}/></Link>
      </aside></div>
  </main>;
}
