import { prisma } from "@/lib/db/prisma";
import { isDatabaseConfigured } from "@/lib/db/database";
import { prismaLifecycleStore } from "@/lib/lifecycle/store";
import { handlePreferences } from "@/lib/lifecycle/preferences";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export function GET(request: Request) { return handlePreferences(request, { env: process.env, store: isDatabaseConfigured() ? prismaLifecycleStore(prisma) : null }, "lifecycle-unsubscribe"); }
export const POST = GET;
