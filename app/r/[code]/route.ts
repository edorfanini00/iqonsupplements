/** Affiliate share link: /r/<CODE> (case-insensitive) stores a verified code and lands on the home page or ?to=<same-origin path>. */
import { captureAffiliateLink, lookupAffiliateCode } from "@/lib/affiliate-links.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  return captureAffiliateLink(request, code, new URL(request.url).searchParams.get("to"), lookupAffiliateCode, { source: "r" });
}
