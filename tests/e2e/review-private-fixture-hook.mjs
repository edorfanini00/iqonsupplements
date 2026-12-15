// Only loaded by the isolated local browser test. No real database or provider credentials.
import './attribution-shopify-hook.mjs';
import fs from 'node:fs';
const output=process.env.REVIEW_FIXTURE_EVENTS;
const record=event=>{if(output)fs.appendFileSync(output,JSON.stringify(event)+'\n');};
const rows=new Map(), suppressions=new Set(), limits=new Map();
const key=x=>`${x.orderId}:${x.productId}`;
const now=new Date();
for(const [orderId,status] of [['99988002','published'],['99988003','pending'],['99988004','rejected']]) rows.set(`${orderId}:nmn`,{id:`synthetic-${orderId}`,orderId,productId:'nmn',rating:2,title:'Synthetic prior review',body:'Synthetic previously saved perspective.',displayName:'Synthetic S.',verifiedPurchase:true,status,moderationFlags:[],rejectionReason:null,publishedAt:status==='published'?now:null,moderatedAt:status==='rejected'?now:null,createdAt:now,updatedAt:now});
globalThis.supplementsPrisma={
 productReview:{
  findMany:async({where})=>{if(where.orderId==='99988999')throw new Error('SYNTHETIC_DATASTORE_FAILURE');return [...rows.values()].filter(r=>(!where.orderId||r.orderId===where.orderId)&&(!where.status||r.status===where.status));},
  findUnique:async({where})=>rows.get(key(where.orderId_productId))??null,
  create:async({data})=>{const row={id:`synthetic-${rows.size}`,moderatedAt:null,rejectionReason:null,...data};rows.set(key(data),row);record({event:'review_write',orderId:data.orderId});return row;},
  update:async({where,data})=>{const row=[...rows.values()].find(r=>r.id===where.id);Object.assign(row,data);record({event:'review_write',orderId:row.orderId});return row;}
 },
 transactionalEmail:{findMany:async()=>[{kind:'review_request',snapshot:{defaultDisplayName:'Synthetic S.',email:'synthetic@customer.test',emailHash:'synthetic-address'}}]},
 reviewEmailSuppression:{upsert:async({where})=>{suppressions.add(where.scopeKey);record({event:'suppression',scope:where.scopeKey.startsWith('order:')?'order':'address'});return {};},count:async()=>suppressions.size},
 reviewRateLimit:{deleteMany:async()=>{},create:async({data})=>{if(limits.has(data.key))throw {code:'P2002'};limits.set(data.key,{...data});return data;},update:async({where})=>{const row=limits.get(where.key);row.count++;return row;}}
};
