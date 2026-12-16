import { NextRequest, NextResponse } from 'next/server';
import { relayAffiliateRequest } from '@/lib/affiliates/shared-relay';
import { captureAffiliateLink, lookupAffiliateCode } from '@/lib/affiliate-links.server';
export async function proxy(request: NextRequest) {
  if (!request.nextUrl.pathname.startsWith('/api/')) {
    // A storefront URL carrying ?code=<CODE> is captured exactly like /r/<CODE>, then lands on the same URL without it.
    const landing = request.nextUrl.clone();
    landing.searchParams.delete('code');
    return captureAffiliateLink(request, request.nextUrl.searchParams.get('code'), landing.pathname + landing.search, lookupAffiliateCode, {source: 'query'});
  }
  const response = request.nextUrl.pathname.startsWith('/api/cron/')
    ? NextResponse.json({ok:false,error:'Health owns affiliate scheduled jobs'}, {status:410})
    : await relayAffiliateRequest(request);
  // BFF validates exact configured origin and never falls through to local DB.
  response.headers.set('Cache-Control','private, no-store, max-age=0');
  response.headers.set('X-Robots-Tag','noindex, nofollow');
  return response;
}
export const config = {matcher: [
  '/api/affiliates/:path*',
  '/api/cron/:path*',
  // Storefront pages only: never API routes, Next internals, static files, the account sign-in callback (its own
  // OAuth ?code=), the affiliate portal or the share-link route itself.
  {source: '/((?!api/|_next/|account/|affiliates/|r/|.*\\.).*)', has: [{type: 'query', key: 'code'}]},
]};
