import { unsubscribePage } from "@/lib/reviews/private-pages";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: {params:Promise<{token:string}>}) {
  return unsubscribePage((await context.params).token,{env:process.env});
}
