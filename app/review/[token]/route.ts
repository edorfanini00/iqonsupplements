import { isDatabaseConfigured } from "@/lib/db/database";
import { prisma } from "@/lib/db/prisma";
import { prismaReviewDataStore } from "@/lib/reviews/store";
import { reviewPage } from "@/lib/reviews/private-pages";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: {params:Promise<{token:string}>}) {
  const {token}=await context.params;
  return reviewPage(token,new URL(request.url).searchParams,{env:process.env,store:()=>isDatabaseConfigured()?prismaReviewDataStore(prisma):null});
}
