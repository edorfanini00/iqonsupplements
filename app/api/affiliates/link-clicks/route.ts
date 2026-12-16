import {relayAffiliateRequest} from '@/lib/affiliates/shared-relay';
export const runtime='nodejs';
/** Relayed read: the signed-in affiliate's clicks and code orders for both share links (IQON Health owns the counts). */
export async function GET(request:Request){return relayAffiliateRequest(request);}
