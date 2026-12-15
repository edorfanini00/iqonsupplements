// Admin-only read of the daily funnel totals. Reuses the existing admin session (the accounting guard).
import { prisma } from "@/lib/db/prisma";
import { isDatabaseConfigured } from "@/lib/db/database";
import { requireAdminSession } from "@/lib/affiliates/auth-guards";
import { handleFunnelRead, prismaFunnelStore } from "@/lib/funnel-counts.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export function GET(request: Request) {
  return handleFunnelRead(request, { store: isDatabaseConfigured() ? prismaFunnelStore(prisma) : null, authorize: requireAdminSession });
}
