// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProductPage } from "../../app/shop-pages";
import { products, productPrice, money } from "../../lib/catalog";
import { BUNDLE_ELIGIBLE_HANDLES, SKINCARE_BUNDLE_ELIGIBLE_HANDLES, bundleEstimate, tierUnitPrice } from "../../lib/bundle-offer";
import launchIdentity from "../../lib/skincare-launch-identity.json";
import { dailyProductPrice } from "../../app/product-essentials";

const store=vi.hoisted(()=>({add:vi.fn(),products:[] as unknown[],mode:"live",busy:false,ready:true}));
const quantity=vi.hoisted(()=>({set:undefined as undefined|((n:number)=>void)}));
vi.mock("../../app/store-shell",()=>({useStore:()=>store,CartConnectionNotice:()=>null,
  Quantity:({value,setValue}:{value:number;setValue:(n:number)=>void})=>{quantity.set=setValue;return React.createElement("output",{"aria-label":"Quantity"},value);}}));
vi.mock("../../app/product-gallery",()=>({ProductGallery:()=>React.createElement("div",{className:"product-visual-gallery"})}));
vi.mock("../../app/product-story",()=>({ProductStory:()=>null}));
vi.mock("../../app/product-navigation",()=>({ProductSwitcher:()=>null}));
vi.mock("../../app/product-rail",()=>({ProductRail:()=>null}));
vi.mock("../../app/customer-reviews",()=>({CustomerReviews:()=>null,ProductReviewLink:()=>null}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
const variant={id:"gid://shopify/ProductVariant/1",title:"Default Title",price:48.97,currency:"USD",available:true};
const creatine={...products.find(p=>p.id==="creatine-monohydrate")!,available:true,price:48.97,currency:"USD",variants:[variant]};
const addButtons=()=>screen.getAllByRole("button",{name:/Add to bag/});

for (const id of ["hair-skin-nails-gummies", "keto-5"]) it(`${id}: single-container facts stay explicit with default Buy 2 and quantity changes`, async () => {
  const product = {...products.find(p => p.id === id)!, available: true, price: variant.price, currency: "USD", variants: [variant]};
  const {container} = render(React.createElement(ProductPage, {product}));
  const facts = container.querySelector(".supplement-buying-facts")!;
  const initial = facts.textContent;
  expect(screen.getByRole("radio", {name: /^Buy 2/}).getAttribute("aria-checked")).toBe("true");
  expect(initial).toContain("Contents per container");
  expect(initial).toContain("Supply per container: 30 days at directed daily use.");
  expect(initial).not.toMatch(/Serving size|Servings per container|per serving/);
  for (const [name, quantity] of [[/^Buy 1/, "1"], [/^Buy 3\+/, "3"], [/^Buy 2/, "2"]] as const) {
    const option = screen.getByRole("radio", {name});
    fireEvent.click(option);
    await waitFor(() => expect(option.getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByLabelText("Quantity").textContent).toBe(quantity);
    expect(facts.textContent).toBe(initial);
  }
  expect(store.add).not.toHaveBeenCalled();
});

it("offers no subscription: one time is the only purchase, and the bag never receives a selling plan",()=>{
  const {container}=render(React.createElement(ProductPage,{product:creatine}));
  expect(container.textContent).not.toMatch(/subscri|Subscribe|skip or cancel|every month|renews/i);
  expect(container.querySelector(".subscription-details,.subscription-option")).toBeNull();
  expect(screen.queryByRole("button",{name:/Add subscription/})).toBeNull();
  fireEvent.click(addButtons()[0]);
  expect(store.add).toHaveBeenCalledWith(creatine.id,2,variant.id);
  expect(store.add.mock.calls[0]).toHaveLength(3);
});

it("opens with Buy 2 preselected and visibly marked; 1 unit stays one tap away and 3+ stays available",async()=>{
  const {container}=render(React.createElement(ProductPage,{product:creatine}));
  expect(container.querySelector(".bundle-heading")?.textContent).toContain("Buy 2, save 10% · Buy 3+, save 25%");
  const group=screen.getByRole("radiogroup",{name:"Bundle quantity"});
  const [one,two,three]=["Buy 1","Buy 2","Buy 3+"].map(name=>screen.getByRole("radio",{name:new RegExp(`^${name.replace("+","\\+")}`)}));
  expect(group.contains(one)&&group.contains(three)).toBe(true);
  expect(one.getAttribute("aria-checked")).toBe("false");
  expect(two.getAttribute("aria-checked")).toBe("true");
  expect(two.closest("label")?.classList.contains("selected")).toBe(true);
  expect(two.closest("label")?.querySelector(".bundle-option-badge")?.textContent).toBe("Save 10%");
  expect(one.closest("label")?.querySelector(".bundle-option-badge")).toBeNull();
  expect(three.closest("label")?.querySelector(".bundle-option-badge")).toBeNull();
  expect(one.closest("label")?.textContent).toContain("$48.97");
  expect(two.closest("label")?.textContent).toContain("$44.08");
  expect(two.closest("label")?.textContent).toContain("$88.16 total");
  expect(three.closest("label")?.textContent).toContain("$36.73");
  expect(three.closest("label")?.textContent).toContain("$110.19 for 3");
  expect(screen.getByLabelText("Quantity").textContent).toBe("2");
  expect(addButtons()[0].textContent).toContain("$88.16");
  expect(addButtons()[0].querySelector("s")?.textContent).toBe("$97.94");
  expect(container.querySelector(".product-title-row")?.textContent).toContain("$48.97");
  expect(container.querySelector(".bundle-terms")?.textContent).toMatch(/Mix and match any eligible IQON supplements/);
  expect(container.querySelector(".bundle-terms")?.textContent).not.toContain("Gut Health is not");
  fireEvent.click(one);
  await waitFor(()=>expect(one.getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByLabelText("Quantity").textContent).toBe("1");
  expect(addButtons()[0].textContent).toContain("$48.97");
  expect(addButtons()[0].querySelector("s")).toBeNull();
  fireEvent.click(addButtons()[0]);
  expect(store.add).toHaveBeenLastCalledWith(creatine.id,1,variant.id);
  fireEvent.click(three);
  await waitFor(()=>expect(three.getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByLabelText("Quantity").textContent).toBe("3");
  expect(addButtons()[0].textContent).toContain("$110.19");
  expect(addButtons()[0].querySelector("s")?.textContent).toBe("$146.91");
  fireEvent.click(addButtons()[0]);
  expect(store.add).toHaveBeenLastCalledWith(creatine.id,3,variant.id);
  fireEvent.click(two);
  await waitFor(()=>expect(addButtons()[0].textContent).toContain("$88.16"));
  expect(container.querySelector(".product-title-row")?.textContent).toContain("$48.97");
});

it("keeps the 3+ tier selected when the stepper goes past three and returns to one",async()=>{
  render(React.createElement(ProductPage,{product:creatine}));
  React.act(()=>quantity.set!(5));
  await waitFor(()=>expect(screen.getByRole("radio",{name:/^Buy 3\+/}).getAttribute("aria-checked")).toBe("true"));
  expect(addButtons()[0].textContent).toContain("$183.65");
  React.act(()=>quantity.set!(1));
  await waitFor(()=>expect(screen.getByRole("radio",{name:/^Buy 1/}).getAttribute("aria-checked")).toBe("true"));
  expect(addButtons()[0].textContent).toContain("$48.97");
  expect(addButtons()[0].querySelector("s")).toBeNull();
});

it("includes Gut Health in the approved bundle tiers",()=>{
  const gut={...products.find(p=>p.id==="gut-health")!,available:true,price:29.99,currency:"USD",variants:[{...variant,price:29.99}]};
  const {container}=render(React.createElement(ProductPage,{product:gut}));
  expect(screen.getByRole("radiogroup",{name:"Bundle quantity"})).toBeTruthy();
  fireEvent.click(screen.getByRole("radio",{name:/^Buy 3/}));
  expect(addButtons()[0].textContent).toContain("$67.50");
  expect(addButtons()[0].querySelector("s")?.textContent).toBe("$89.97");
  expect(container.textContent).not.toContain("not part of the bundle offer");
});

it("a subscription only product cannot be added",()=>{
  render(React.createElement(ProductPage,{product:{...creatine,requiresSellingPlan:true}}));
  expect(screen.getAllByRole("button",{name:/Currently unavailable/})[0].hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("radiogroup",{name:"Bundle quantity"})).toBeNull();
});

it("keeps all eight skincare pages browseable with no purchase controls, even if live availability is stale",()=>{
  const skincare=products.filter(p=>p.category==="skincare");expect(skincare).toHaveLength(8);
  for(const p of skincare){
    const product={...p,available:true,pricePending:false,variants:creatine.variants};
    const {container}=render(React.createElement(ProductPage,{product}));
    // Live store, unqualified active handle (Review B N3): neutral wording, never "coming soon" or "yet".
    expect(screen.getByRole("button",{name:"Not available to order"}).hasAttribute("disabled")).toBe(true);
    expect(container.querySelector(".launch-status")?.textContent).toBe("Unavailable right now");
    expect(container.querySelector(".product-title-row span")?.textContent).toBe("Unavailable right now");
    expect(container.querySelector(".product-launch-note")?.textContent).not.toMatch(/coming soon|on its way|\byet\b/i);
    expect(productPrice(product,"live")).toBe("Unavailable right now");
    expect(screen.queryByRole("button",{name:/Add to bag/})).toBeNull();
    expect(screen.queryByRole("radiogroup",{name:"Bundle quantity"})).toBeNull();
    expect(container.querySelector(".sticky-purchase")).toBeNull();
    expect(productPrice(product)).toBe("Coming soon");
    expect(dailyProductPrice(product)).toBeNull();
    cleanup();
  }
});

it("variants: switching options keeps one time pricing from the selected variant",()=>{
  const product={...creatine,variants:[{...variant,title:"Small"},{...variant,id:"gid://shopify/ProductVariant/2",title:"Large",price:60}]};
  render(React.createElement(ProductPage,{product}));
  fireEvent.change(screen.getByRole("combobox",{name:"Select option"}),{target:{value:product.variants[1].id}});
  expect(screen.getByRole("radio",{name:/^Buy 2/}).closest("label")?.textContent).toContain("$54");
  expect(screen.getByRole("radio",{name:/^Buy 2/}).closest("label")?.textContent).toContain("$108 total");
  fireEvent.click(addButtons()[0]);
  expect(store.add).toHaveBeenLastCalledWith(product.id,2,product.variants[1].id);
});

for(const handle of BUNDLE_ELIGIBLE_HANDLES)it(`${handle}: gallery-first layout and all approved bundle choices`,()=>{
 const product={...products.find(p=>p.id===handle)!,available:true,variants:[variant]};
 const {container}=render(React.createElement(ProductPage,{product}));
 const overview=container.querySelector(".purchase-first #overview")!;
 expect([...overview.children].map(el=>el.className)).toEqual([
  "product-visual-gallery",
  "purchase-panel purchase-panel-summary",
  "purchase-panel purchase-panel-info",
  "purchase-panel purchase-panel-buy",
  "purchase-panel purchase-panel-details",
 ]);
 // The gallery precedes every purchase control in the rendered DOM, so keyboard order matches.
 const gallery=overview.querySelector(".product-visual-gallery")!;
 const controls=overview.querySelectorAll(".bundle-choices [role=radio],.add-to-bag-row button,.product-variant-picker select");
 expect(controls.length).toBeGreaterThan(0);
 for(const control of controls)expect(gallery.compareDocumentPosition(control)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(screen.getAllByRole("radio")).toHaveLength(3);
 expect(screen.getByRole("radio",{name:/^Buy 2/}).getAttribute("aria-checked")).toBe("true");
 fireEvent.click(addButtons()[0]);
 expect(store.add).toHaveBeenLastCalledWith(handle,2,variant.id);
});
it("orders the phone page gallery, name and price, product purpose, purchase controls, then details",()=>{
 const {container}=render(React.createElement(ProductPage,{product:creatine}));
 const overview=container.querySelector(".purchase-first #overview")!;
 const gallery=overview.querySelector(".product-visual-gallery")!;
 const summary=overview.querySelector(".purchase-panel-summary")!;
 const buy=overview.querySelector(".purchase-panel-buy")!;
 const info=overview.querySelector(".purchase-panel-info")!;
 const details=overview.querySelector(".purchase-panel-details")!;
 expect(summary.textContent).toContain("Creatine Monohydrate");
 expect(summary.textContent).toContain("$48.97");
 expect(buy.querySelector(".bundle-choices")).toBeTruthy();
 expect(buy.querySelector(".add-to-bag-row")).toBeTruthy();
 expect(buy.querySelector(".purchase-assurance")).toBeTruthy();
 expect(info.querySelector(".product-summary-description")).toBeTruthy();
 expect(info.querySelector(".product-highlights")).toBeTruthy();
 expect(info.querySelector(".product-essentials")).toBeTruthy();
 expect(details.querySelector(".product-accordion")).toBeTruthy();
 const sequence=[gallery,summary,info,buy,details];
 for(let i=1;i<sequence.length;i++)expect(sequence[i-1].compareDocumentPosition(sequence[i])&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 // Existing purpose text precedes the offer in DOM/reading order.
 expect(info.querySelector(".product-summary-description")!.compareDocumentPosition(buy)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it("does not offer quantity choices for sold-out products or variants",()=>{
 for(const product of [{...creatine,available:false},{...creatine,variants:[{...variant,available:false}]}]){
  render(React.createElement(ProductPage,{product}));
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.getAllByRole("button",{name:/Currently unavailable/})[0].hasAttribute("disabled")).toBe(true);
  cleanup();
 }
});
it("keeps unapproved future products at full price while providing quantity choices",()=>{
 const product={...creatine,id:"daily-travel-kit",name:"Daily Travel Kit"};
 const {container}=render(React.createElement(ProductPage,{product}));
 expect(screen.getByRole("radiogroup",{name:"Purchase quantity"})).toBeTruthy();
 expect(container.querySelector(".bundle-heading")?.textContent).toBe("Choose quantity");
 fireEvent.click(screen.getByRole("radio",{name:/^Buy 3/}));
 expect(addButtons()[0].textContent).toContain("$146.91");
 expect(addButtons()[0].querySelector("s")).toBeNull();
 expect(container.textContent).toContain("Each quantity is charged at the regular price.");
});

// Owner decision 10 Nov 2026: qualified skincare shows its own bundle (Buy 2 save 10%, Buy 3+ save 15%).
const skincareVariant={id:"gid://shopify/ProductVariant/52052015710503",title:"Default Title",price:99,currency:"USD",available:true};
const retinol={...products.find(p=>p.id==="retinol-rx")!,available:true,pricePending:false,launchQualified:true,price:99,currency:"USD",variants:[skincareVariant],requiresSellingPlan:false};
it("keeps existing purpose before offers across all eight audited pages and unavailable states",()=>{
 for(const id of ["retinol-rx","hydra-c-ferulic-serum","firming-peptide-eye-gel","copper-peptide-restore-cream","colostrum-powder","peptide-anti-wrinkle-day-cream","hydrolyzed-collagen-peptides","creatine-monohydrate"]){
  for(const available of [true,false]){
   const product={...products.find(p=>p.id===id)!,launchQualified:true,pricePending:false,available,variants:[{...variant,available}]};
   const {container}=render(React.createElement(ProductPage,{product}));
   const overview=container.querySelector('#overview')!;
   const purpose=overview.querySelector('.product-summary-description')!;
   const control=overview.querySelector('.product-purchase-choices,.add-to-bag-row,.product-launch-note')!;
   expect(purpose).toBeTruthy();expect(control).toBeTruthy();
   expect(overview.querySelectorAll('.product-summary-description')).toHaveLength(1);
   expect(purpose.compareDocumentPosition(control)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
   cleanup();
  }
 }
});
it("preserves coming-soon purpose order and the generic product's empty info panel",()=>{
 store.mode="preview";
 try{
  const {container}=render(React.createElement(ProductPage,{product:products.find(p=>p.id==="retinol-rx")!}));
  const purpose=container.querySelector('.product-summary-description')!;
  expect(purpose.compareDocumentPosition(container.querySelector('.product-launch-note')!)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole('button',{name:'Not available to order yet'}).hasAttribute('disabled')).toBe(true);
 }finally{cleanup();store.mode="live";}
 const {container}=render(React.createElement(ProductPage,{product:{...creatine,id:"daily-travel-kit"}}));
 expect(container.querySelector('.purchase-panel-info')?.textContent).toBe('');
 expect(container.querySelector('.product-summary-description')).toBeNull();
 expect(screen.getByRole('radiogroup',{name:'Purchase quantity'})).toBeTruthy();
});
it("a qualified skincare product shows the independent skincare bundle at the approved whole-dollar price",async()=>{
 const {container}=render(React.createElement(ProductPage,{product:retinol}));
 expect(container.querySelector(".product-title-row")?.textContent).toMatch(/\$99$/);
 expect(container.querySelector(".bundle-heading strong")?.textContent).toBe("Bundle and save");
 expect(container.querySelector(".bundle-heading span")?.textContent).toBe("Buy 2, save 10% · Buy 3+, save 15%");
 expect(screen.getByRole("radiogroup",{name:"Bundle quantity"})).toBeTruthy();
 const [one,two,three]=["Buy 1","Buy 2","Buy 3+"].map(name=>screen.getByRole("radio",{name:new RegExp(`^${name.replace("+","\\+")}`)}));
 expect(two.getAttribute("aria-checked")).toBe("true");
 expect(two.closest("label")?.querySelector(".bundle-option-badge")?.textContent).toBe("Save 10%");
 expect(one.closest("label")?.textContent).toContain("One time purchase");
 expect(two.closest("label")?.textContent).toContain("Save 10% on each · $178.20 total");
 expect(two.closest("label")?.textContent).toContain("$89.10");
 expect(three.closest("label")?.textContent).toContain("Save 15% on each · $252.45 for 3");
 expect(three.closest("label")?.textContent).toContain("$84.15");
 expect(addButtons()[0].textContent).toContain("$178.20");
 expect(addButtons()[0].querySelector("s")?.textContent).toBe("$198");
 const terms=container.querySelector(".bundle-terms")?.textContent||"";
 expect(terms).toMatch(/^Mix and match any IQON skincare: every skincare item in your bag counts toward the bundle\./);
 expect(terms).not.toMatch(/supplements:|25%|not part of the bundle offer/);
 expect(container.textContent).not.toMatch(/save 25%|98\.34/);
 fireEvent.click(three);
 await waitFor(()=>expect(three.getAttribute("aria-checked")).toBe("true"));
 expect(addButtons()[0].textContent).toContain("$252.45");
 expect(addButtons()[0].querySelector("s")?.textContent).toBe("$297");
 fireEvent.click(addButtons()[0]);
 expect(store.add).toHaveBeenLastCalledWith("retinol-rx",3,skincareVariant.id);
 fireEvent.click(two);
 await waitFor(()=>expect(addButtons()[0].textContent).toContain("$178.20"));
 React.act(()=>quantity.set!(6));
 await waitFor(()=>expect(three.getAttribute("aria-checked")).toBe("true"));
 expect(addButtons()[0].textContent).toContain("$504.90");
});
it("the eye gel uses its approved $77 price in the skincare tiers",()=>{
 const eye={...products.find(p=>p.id==="firming-peptide-eye-gel")!,available:true,pricePending:false,launchQualified:true,price:77,currency:"USD",variants:[{...skincareVariant,id:"gid://shopify/ProductVariant/52052016955687",price:77}],requiresSellingPlan:false};
 const {container}=render(React.createElement(ProductPage,{product:eye}));
 expect(container.querySelector(".product-title-row")?.textContent).toMatch(/\$77$/);
 expect(screen.getByRole("radio",{name:/^Buy 2/}).closest("label")?.textContent).toContain("$69.30");
 expect(screen.getByRole("radio",{name:/^Buy 3\+/}).closest("label")?.textContent).toContain("$65.45");
});
it("unapproved skincare, legacy skincare and a coming-soon skincare page never show bundle savings",()=>{
 // An unapproved skincare handle, a supplement handle presented as skincare and a skincare handle
 // presented as a supplement never receive bundle savings (held skincare has no purchase controls at all).
 for(const product of [{...retinol,id:"unapproved-test-skincare",name:"Unapproved Test Skincare"},{...retinol,id:"creatine-monohydrate"},{...creatine,id:"retinol-rx",category:"supplements" as const,price:99,variants:[skincareVariant]}]){
  const r=render(React.createElement(ProductPage,{product}));
  expect(r.container.textContent).not.toMatch(/Bundle and save|save 10%|save 15%|save 25%/);
  const heading=r.container.querySelector(".bundle-heading");
  if(heading){
   expect(heading.textContent).toBe("Choose quantity");
   fireEvent.click(screen.getByRole("radio",{name:/^Buy 3/}));
   expect(addButtons()[0].textContent).toContain("$297");
   expect(addButtons()[0].querySelector("s")).toBeNull();
  }
  cleanup();
 }
 const held=products.find(p=>p.id==="retinol-rx")!;
 const r=render(React.createElement(ProductPage,{product:held}));
 expect(r.container.querySelector(".bundle-choices")).toBeNull();
 expect(r.container.textContent).not.toMatch(/Bundle and save|save 15%/);
});

it("preview store keeps the original skincare launch wording byte-identical",()=>{
  const skincare=products.filter(p=>p.category==="skincare");
  store.mode="preview";
  try{
    for(const p of skincare){
      const {container}=render(React.createElement(ProductPage,{product:p}));
      expect(screen.getByRole("button",{name:"Not available to order yet"}).hasAttribute("disabled")).toBe(true);
      expect(container.querySelector(".launch-status")?.textContent).toBe("Coming soon");
      expect(container.querySelector(".product-title-row span")?.textContent).toBe("Coming soon");
      expect(productPrice(p,"preview")).toBe("Coming soon");
      cleanup();
    }
  }finally{store.mode="live";}
});

it("all 11 supplements and 8 skincare pages open with 2 units preselected, honest Save 10% badge, exact totals, and 1-tap Buy 1 / Buy 3+",()=>{
  const cases=[
    ...BUNDLE_ELIGIBLE_HANDLES.map(id=>{
      const base=products.find(p=>p.id===id)!;
      return {family:"supplements" as const,topPercent:25,product:{...base,available:true,variants:[{...variant,id:`gid://shopify/ProductVariant/supp-${id}`,price:base.price}]}};
    }),
    ...SKINCARE_BUNDLE_ELIGIBLE_HANDLES.map(id=>{
      const base=products.find(p=>p.id===id)!;
      const entry=launchIdentity.products.find(p=>p.handle===id)!;
      const price=Number(entry.approvedPriceUsd);
      return {family:"skincare" as const,topPercent:15,product:{...base,available:true,pricePending:false,launchQualified:true,price,currency:"USD",requiresSellingPlan:false,variants:[{id:entry.variantId!,title:"Default Title",price,currency:"USD",available:true}]}};
    }),
  ];
  expect(cases).toHaveLength(19);
  for(const {family,topPercent,product} of cases){
    const {container}=render(React.createElement(ProductPage,{product}));
    const [one,two,three]=["Buy 1","Buy 2","Buy 3+"].map(name=>screen.getByRole("radio",{name:new RegExp(`^${name.replace("+","\\+")}`)}));
    const twoEst=bundleEstimate(product.price,2,family);
    const threeEst=bundleEstimate(product.price,3,family);
    expect(two.getAttribute("aria-checked")).toBe("true");
    expect(one.getAttribute("aria-checked")).toBe("false");
    expect(three.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByLabelText("Quantity").textContent).toBe("2");
    const badges=container.querySelectorAll(".bundle-option-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe("Save 10%");
    expect(two.closest("label")?.contains(badges[0])).toBe(true);
    expect(container.querySelector(".bundle-choices")?.textContent).not.toMatch(/Most chosen|Most popular|Best seller/i);
    expect(two.closest("label")?.textContent).toContain(money(tierUnitPrice(product.price,10),"USD"));
    expect(two.closest("label")?.textContent).toContain(`${money(twoEst.total,"USD")} total`);
    for(const btn of addButtons()){
      expect(btn.textContent).toContain(money(twoEst.total,"USD"));
      expect(btn.querySelector("s")?.textContent).toBe(money(twoEst.gross,"USD"));
    }
    fireEvent.click(addButtons()[0]);
    expect(store.add).toHaveBeenLastCalledWith(product.id,2,product.variants![0].id);
    // 1 unit stays one tap away
    fireEvent.click(one);
    expect(one.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Quantity").textContent).toBe("1");
    expect(addButtons()[0].textContent).toContain(money(product.price,"USD"));
    expect(addButtons()[0].querySelector("s")).toBeNull();
    fireEvent.click(addButtons()[0]);
    expect(store.add).toHaveBeenLastCalledWith(product.id,1,product.variants![0].id);
    // 3+ stays available
    fireEvent.click(three);
    expect(three.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Quantity").textContent).toBe("3");
    expect(three.closest("label")?.textContent).toContain(money(tierUnitPrice(product.price,topPercent),"USD"));
    expect(addButtons()[0].textContent).toContain(money(threeEst.total,"USD"));
    fireEvent.click(addButtons()[0]);
    expect(store.add).toHaveBeenLastCalledWith(product.id,3,product.variants![0].id);
    cleanup();
  }
});
