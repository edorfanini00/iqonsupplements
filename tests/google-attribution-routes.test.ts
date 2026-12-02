import test from "node:test";
import assert from "node:assert/strict";
import {isAttributionProductPath,safeAttributionUrl} from "../lib/google-attribution";

const site="https://www.iqondaily.com";
const allowed=(path:string)=>safeAttributionUrl(new URL(path,site));
const click="SYNTHETIC_OFFLINE_ONLY_0123456789";
// Current supplements, the invoice-eight skincare range and a future handle not yet in any catalog.
const HANDLES=["creatine-monohydrate","hydrolyzed-collagen-peptides","colostrum-powder","gut-health","retinol-rx","hydra-c-ferulic-serum",
  "firming-peptide-eye-gel","copper-peptide-restore-cream","exfoliating-pads","enzyme-gel-cleanser","future-product-2027","a","9-to-5"];

test("every Shopify-handle-shaped product page is an attribution landing surface",()=>{
  for(const handle of HANDLES){
    assert.equal(isAttributionProductPath(`/products/${handle}`),true,handle);
    assert.equal(allowed(`/products/${handle}`),true,handle);
    assert.equal(allowed(`/products/${handle}?gclid=${click}`),true,handle);
    assert.equal(allowed(`/products/${handle}?gbraid=${click}&gad_source=1&gad_campaignid=123456`),true,handle);
    assert.equal(allowed(`/products/${handle}?wbraid=${click}#reviews`),true,handle);
  }
  assert.equal(allowed(`/products/${"a".repeat(128)}`),true,"128-character handle");
});

test("non-product, nested and malformed product paths stay deny-by-default",()=>{
  for(const path of ["/cart","/account","/account/orders","/account/login","/pages/about","/pages/contact","/search","/search?q=retinol",
    "/products","/products/","/products/x/y","/products/retinol-rx/","/products/retinol-rx/reviews","/products/Retinol-RX","/products/-retinol",
    "/products/retinol_rx","/products/retinol%2Frx","/products/retinol%20rx","/products/caf%C3%A9",`/products/${"a".repeat(129)}`,
    "/products/retinol-rx.json","/products//retinol-rx","//products/retinol-rx","/en/products/retinol-rx","/policies/privacy-policy",
    "/help","/journal","/skincare","/affiliates","/api/checkout","/collections","/collections/retinol","/collections/skincare/extra"]){
    assert.equal(allowed(path),false,path);
    assert.equal(allowed(path+(path.includes("?")?"&":"?")+`gclid=${click}`),false,path+" with gclid");
  }
});

test("browse paths include /collections/skincare and stay parameter-free",()=>{
  for(const path of ["/","/collections/all","/collections/supplements","/collections/skincare","/checkout"]){
    assert.equal(allowed(path),true,path);
    // Click IDs are only accepted on product landing pages; browse paths never accept parameters.
    assert.equal(allowed(`${path}?gclid=${click}`),false,path);
    assert.equal(allowed(`${path}?sort=price`),false,path);
  }
});

test("URL parameter and hash safety rules are unchanged on newly eligible products",()=>{
  for(const handle of ["retinol-rx","exfoliating-pads","copper-peptide-restore-cream","creatine-monohydrate"]){
    const base=`/products/${handle}`;
    for(const unsafe of ["?email=SENSITIVE","?utm_source=newsletter","?gclid=bad%40email",`?gclid=${click}&gclid=${click}`,"?gad_source=abcd",
      "?gad_campaignid=1x","?variant=1",`?gclid=${"a".repeat(201)}`,"#SENSITIVE_HASH","#shopifyReshowConsentBanner"])
      assert.equal(allowed(base+unsafe),false,base+unsafe);
    for(const hash of ["#main","#overview","#product-benefits","#product-formula","#product-routine","#ingredient-science","#compare","#product-questions","#reviews"])
      assert.equal(allowed(base+hash),true,base+hash);
  }
});
