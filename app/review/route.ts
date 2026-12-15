import { reviewLanding } from "@/lib/reviews/private-document";
export const dynamic = "force-dynamic";
export function GET() { return reviewLanding(); }
