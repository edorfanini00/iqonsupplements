"use client";
import { useState, type ReactNode } from "react";
import { nativeConsent } from "@/lib/shopify-consent";

/** The user-confirmed handoff. Consent is read from Shopify's native API at submit (denied until loaded,
 * and when JavaScript is unavailable), exactly as the storefront checkout carries it into checkout. */
export function MetaContinueForm({products,coupon,className,children}:{products:string;coupon?:string;className:string;children:ReactNode}) {
  const [sending,setSending]=useState(false);
  return <form method="post" action="/api/meta-checkout" onSubmit={event=>{
    if(sending){event.preventDefault();return;}
    const field=event.currentTarget.elements.namedItem("visitorConsent");
    if(field instanceof HTMLInputElement)field.value=JSON.stringify(nativeConsent());
    setSending(true);
  }}>
    <input type="hidden" name="products" value={products}/>
    {coupon&&<input type="hidden" name="coupon" value={coupon}/>}
    <input type="hidden" name="visitorConsent" value=""/>
    <button type="submit" className={className} disabled={sending} aria-busy={sending}>{sending?"Opening secure checkout…":children}</button>
  </form>;
}
