"use client";
import { useState, type ReactNode } from "react";
import { nativeConsent } from "@/lib/shopify-consent";

/** The user-confirmed handoff. Consent is read from Shopify's native API at submit (denied until loaded,
 * and when JavaScript is unavailable), exactly as the storefront checkout carries it into checkout. */
export function MetaContinueForm({products,coupon,className,children}:{products:string;coupon?:string;className:string;children:ReactNode}) {
  const [sending,setSending]=useState(false);
  // The consent value lives in state, not only in the DOM: the setSending re-render that a trusted click flushes
  // (in the microtask before the browser collects the form data) re-applies this value, so it must already be the
  // one just read. A constant value="" (or defaultValue="", which React also re-applies to hidden inputs) posted none.
  const [consent,setConsent]=useState("");
  return <form method="post" action="/api/meta-checkout" onSubmit={event=>{
    if(sending){event.preventDefault();return;}
    const field=event.currentTarget.elements.namedItem("visitorConsent");
    const value=JSON.stringify(nativeConsent());
    if(field instanceof HTMLInputElement)field.value=value;
    setConsent(value);
    setSending(true);
  }}>
    <input type="hidden" name="products" value={products}/>
    {coupon&&<input type="hidden" name="coupon" value={coupon}/>}
    <input type="hidden" name="visitorConsent" value={consent}/>
    <button type="submit" className={className} disabled={sending} aria-busy={sending}>{sending?"Opening secure checkout…":children}</button>
  </form>;
}
