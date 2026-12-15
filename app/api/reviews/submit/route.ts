import { revalidatePath, revalidateTag } from "next/cache";
import { privateRouteBoundary, privateMethodNotAllowed } from "@/lib/reviews/private-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return privateRouteBoundary("review_submit_failed", async () => {
    // Unsupported methods never load datastore modules. Initialization failures also stay inside the boundary.
    const [{ isDatabaseConfigured }, { prisma }, { prismaReviewDataStore }, { handleReviewSubmit }] = await Promise.all([
      import("@/lib/db/database"), import("@/lib/db/prisma"), import("@/lib/reviews/store"), import("@/lib/reviews/submit"),
    ]);
    return handleReviewSubmit(request, {
      env: process.env,
      reviewStore: isDatabaseConfigured() ? prismaReviewDataStore(prisma) : null,
      onPublishedChange: (productId) => {
        revalidateTag("product-reviews", { expire: 0 });
        revalidatePath(`/products/${productId}`);
        revalidatePath("/reviews");
        revalidatePath("/");
        revalidatePath("/skincare");
      },
    });
  });
}

export const GET = privateMethodNotAllowed;
export const HEAD = privateMethodNotAllowed;
export const OPTIONS = privateMethodNotAllowed;
export const PUT = privateMethodNotAllowed;
export const PATCH = privateMethodNotAllowed;
export const DELETE = privateMethodNotAllowed;
