// First-party daily funnel step counts. Off unless FUNNEL_COUNTS_ENABLED=1; always 204.
import { prisma } from "@/lib/db/prisma";
import { isDatabaseConfigured } from "@/lib/db/database";
import { handleFunnelIngest, prismaFunnelStore } from "@/lib/funnel-counts.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export function POST(request: Request) {
  return handleFunnelIngest(request, { env: process.env, store: isDatabaseConfigured() ? prismaFunnelStore(prisma) : null });
}
