import { test } from "node:test";
import assert from "node:assert/strict";
import { runReviewRequestsJob } from "../../lib/reviews/job";
import { MemoryStore } from "../orders/memory";
import { MemoryReviewDataStore, seedShippedOrder, paidLookup } from "./memory";
import { DAY_MS } from "../../lib/reviews/config";

const MARK = "SYNTHETIC_PRIVATE_MARKER";
const hostile = Object.assign(new Error(MARK + " https://private.test/path?token=" + MARK), { name: MARK, stack: MARK, cause: { token: MARK } });
export function fixture() {
  const now = Date.UTC(2026, 11, 15);
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(now - 30 * DAY_MS);
  seedShippedOrder(emailStore, {orderId:"99988001", email:"synthetic-private@customer.test", shippedAtMs:now - 20 * DAY_MS, titles:["NMN"]});
  return {now:()=>new Date(now), emailStore, reviewStore, env:{REVIEW_REQUESTS_ENABLED:"true", REVIEW_TOKEN_SECRET:"synthetic-private-test-signing-key-only"}, imageLookup:null, orderStatusLookup:paidLookup()};
}
for (const mode of ["lookup", "throw", "failure", "success"] as const) test(`privacy: ${mode} leaks neither injected fields nor identifiers`, async () => {
  const deps=fixture(); const logs: unknown[]=[]; const consoleLogs: unknown[]=[];
  const original=console.info; console.info=(...args)=>{consoleLogs.push(args);};
  try {
    const result=await runReviewRequestsJob({...deps, ...(mode === "lookup" ? {orderStatusLookup:async()=>{throw hostile;}}:{}),
      sender:{send:async()=>{if(mode==="throw")throw hostile;return mode==="failure"?{ok:false,retryable:true,uncertain:true,error:MARK}:{ok:true,id:MARK};}},
      log:e=>logs.push(e)});
    const failure=deps.emailStore.get("review_request","99988001")?.lastError;
    const output=JSON.stringify({logs,consoleLogs,result,failure});
    for(const marker of [MARK,"99988001","synthetic-private","customer.test"]) assert.equal(output.includes(marker),false,`must exclude ${marker}`);
    if(mode==="failure"||mode==="throw") {assert.equal(deps.emailStore.get("review_request","99988001")?.sendUncertain,true); assert.equal(failure,mode==="throw"?"send_exception":"sender_unknown_error");}
  } finally {console.info=original;}
});

import { reviewTelemetry, safeSenderError } from "../../lib/reviews/telemetry";
import { privateRouteBoundary, PRIVATE_HEADERS } from "../../lib/reviews/private-response";
import { reviewPage, unsubscribePage } from "../../lib/reviews/private-pages";
import { signReviewToken, signUnsubscribeToken } from "../../lib/reviews/token";
import { handleReviewSubmit } from "../../lib/reviews/submit";
import { handleUnsubscribePost } from "../../lib/reviews/unsubscribe";
import { reviewLanding } from "../../lib/reviews/private-document";

const secret="synthetic-private-test-signing-key-only";
function headers(response:Response) {for(const [key,value] of Object.entries(PRIVATE_HEADERS))assert.equal(response.headers.get(key),value);}
test("telemetry exact schema drops unknown keys, nested values, identifiers, numeric overflow and supplied run IDs",()=>{
  const logs:Record<string,unknown>[]=[]; const emit=reviewTelemetry(e=>logs.push(e));
  emit({event:"sent",kind:"review_request",attempt:2,runId:MARK,to:MARK,orderId:MARK,messageId:MARK,url:MARK,path:MARK,query:MARK,body:MARK,headers:{x:MARK},payload:{cause:hostile},error:MARK,reason:MARK,count:-1,durationMs:Infinity,scannedOrders:1e12});
  assert.deepEqual(Object.keys(logs[0]).sort(),["attempt","channel","event","runId"]);
  assert.match(String(logs[0].runId),/^[0-9a-f-]{36}$/);
  emit({event:MARK}); assert.equal(logs.length,1);
  assert.equal(safeSenderError("resend_invalid_idempotent_request"),"resend_invalid_idempotent_request");
  assert.equal(safeSenderError("x".repeat(160)+MARK),"sender_unknown_error");
  const other:unknown[]=[];reviewTelemetry(e=>other.push(e))({event:"sent"});assert.notEqual((other[0] as {runId:string}).runId,logs[0].runId);
});
for(const phase of ["before_claim","after_claim","after_commit"] as const)test(`route boundary: datastore failure ${phase} is private 503, fixed logs, no retry`,async()=>{
  const deps=fixture();let sends=0;
  if(phase==="before_claim")deps.reviewStore.listCandidateOrders=async()=>{throw {nested:hostile};};
  if(phase==="after_claim")deps.emailStore.markSent=async()=>{throw hostile;};
  if(phase==="after_commit") {const original=deps.emailStore.markSent.bind(deps.emailStore); deps.emailStore.markSent=async(...args)=>{await original(...args);throw hostile;};}
  const logs:unknown[]=[];const original=console.info;console.info=(...args)=>logs.push(args);
  try {
    const response=await privateRouteBoundary("review_job_failed",async()=>{const result=await runReviewRequestsJob({...deps,sender:{send:async()=>{sends++;return {ok:true,id:MARK};}}});return Response.json(result);});
    assert.equal(response.status,503);headers(response);const text=await response.text();assert.doesNotMatch(JSON.stringify({logs,text}),new RegExp(MARK));
    assert.equal(sends,phase==="before_claim"?0:1);
    assert.equal(deps.emailStore.get("review_request","99988001")?.status,phase==="before_claim"?undefined:phase==="after_commit"?"sent":"failed");
    if(phase==="after_claim")assert.equal(deps.emailStore.get("review_request","99988001")?.lastError,"review_persistence_failed");
  } finally {console.info=original;}
});
test("private HTML: invalid, expired, unavailable, success, escaping and product ordering",async()=>{
  const deps=fixture(), now=deps.now().getTime();
  const token=signReviewToken({orderId:"99988001",productIds:["nmn","creatine-monohydrate"],issuedAtMs:now},secret);
  let lookups=0; const store=()=>{lookups++;return deps.reviewStore;};
  for(const bad of [MARK,signUnsubscribeToken({orderId:"99988001",issuedAtMs:now},secret),signReviewToken({orderId:"99988001",productIds:["nmn"],issuedAtMs:now-121*DAY_MS},secret)]) {
    const r=await reviewPage(bad,new URLSearchParams(),{env:deps.env,store,now});headers(r);assert.doesNotMatch(await r.text(),new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")));
  }
  assert.equal(lookups,0);
  const missing=await reviewPage(token,new URLSearchParams(),{env:deps.env,store,now,productLookup:()=>undefined});headers(missing);assert.match(await missing.text(),/We could not find products/);assert.equal(lookups,0);
  const unavailable=await reviewPage(token,new URLSearchParams(),{env:deps.env,store:()=>null,now});assert.equal(unavailable.status,503);headers(unavailable);
  await deps.reviewStore.upsertReview({orderId:"99988001",productId:"nmn",rating:1,title:'</script><img src=x onerror=alert(1)>',body:'<script>private()</script>',displayName:'<b>Synthetic</b>',status:"pending",moderationFlags:[]});
  const r=await reviewPage(token,new URLSearchParams("product=creatine-monohydrate&rating=5"),{env:deps.env,store,now});const html=await r.text();headers(r);
  assert.ok(html.indexOf('value="creatine-monohydrate"')<html.indexOf('value="nmn"'));
  assert.match(html,/value="5"[^>]* checked/);assert.match(html,/&lt;script&gt;private\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(html,/__next|self\.__|Shopify|standard-actions|storefront-banner|<img src=x|<script>private/);
  assert.equal((html.match(new RegExp(token.replace(/\./g,"\\."),"g"))||[]).length,2,"only escaped hidden form inputs carry the token");
  assert.match(await reviewLanding().text(),/Open the link/);
  assert.match(await unsubscribePage(signUnsubscribeToken({orderId:"99988001",issuedAtMs:now},secret),{env:deps.env,now}).text(),/method="post" action="\/api\/reviews\/unsubscribe"/);
});
test("RFC8058: URL-encoded and multipart mailbox POSTs without Origin/cookies; purposes, expiry, methods and duplicates",async()=>{
  const deps=fixture(),now=deps.now().getTime();const token=signUnsubscribeToken({orderId:"99988001",issuedAtMs:now},secret);
  const args={env:deps.env,reviewStore:deps.reviewStore,now:()=>now};
  for(const method of ["GET","HEAD","OPTIONS"]) {const r=await handleUnsubscribePost(new Request(`https://private.test/api/reviews/unsubscribe?token=${token}`,{method}),args);assert.equal(r.status,405);headers(r);assert.equal(deps.reviewStore.suppressions.size,0);}
  for(const bad of [MARK,signReviewToken({orderId:"99988001",productIds:["nmn"],issuedAtMs:now},secret),signUnsubscribeToken({orderId:"99988001",issuedAtMs:now-731*DAY_MS},secret)]) {
    assert.equal((await handleUnsubscribePost(new Request(`https://private.test/api/reviews/unsubscribe?token=${bad}`,{method:"POST"}),args)).status,400);assert.equal(deps.reviewStore.suppressions.size,0);
  }
  const multipart=new FormData();multipart.set("List-Unsubscribe","One-Click");
  for(const body of [new URLSearchParams({"List-Unsubscribe":"One-Click"}),multipart]) {
    const r=await handleUnsubscribePost(new Request(`https://private.test/api/reviews/unsubscribe?token=${token}`,{method:"POST",body}),args);assert.equal(r.status,200);headers(r);
  }
  assert.equal(deps.reviewStore.suppressions.size,2,"order and address suppressions remain idempotent");
});
for(const endpoint of ["submit","unsubscribe"] as const)for(const after of [false,true])test(`${endpoint}: datastore throw ${after?"after":"before"} write never claims success`,async()=>{
  const deps=fixture(),now=deps.now().getTime();let writes=0;
  const logs:unknown[]=[];const original=console.info;console.info=(...args)=>logs.push(args);
  try {
    const token=endpoint==="submit"?signReviewToken({orderId:"99988001",productIds:["nmn"],issuedAtMs:now},secret):signUnsubscribeToken({orderId:"99988001",issuedAtMs:now},secret);
    if(endpoint==="submit") {const originalWrite=deps.reviewStore.upsertReview.bind(deps.reviewStore);deps.reviewStore.upsertReview=async input=>{if(after){writes++;await originalWrite(input);}throw hostile;};}
    else {const originalWrite=deps.reviewStore.suppressReviewEmails.bind(deps.reviewStore);deps.reviewStore.suppressReviewEmails=async input=>{if(after){writes++;await originalWrite(input);}throw {nested:hostile};};}
    const request=new Request(`https://private.test/api/reviews/${endpoint}`,{method:"POST",headers:{Origin:"https://private.test","content-type":"application/json"},body:JSON.stringify({token,productId:"nmn",rating:1,title:"",body:"Synthetic critical review.",displayName:"Synthetic"})});
    const response=await privateRouteBoundary(endpoint==="submit"?"review_submit_failed":"review_unsubscribe_failed",()=>endpoint==="submit"?handleReviewSubmit(request,{env:deps.env,reviewStore:deps.reviewStore,now:()=>now}):handleUnsubscribePost(request,{env:deps.env,reviewStore:deps.reviewStore,now:()=>now}));
    assert.equal(response.status,503);headers(response);assert.equal(writes,after?1:0);assert.doesNotMatch(JSON.stringify({logs,response:await response.text()}),new RegExp(MARK));
  } finally {console.info=original;}
});
