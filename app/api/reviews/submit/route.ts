import { revalidatePath, revalidateTag } from "next/cache";
import { isDatabaseConfigured } from "@/lib/db/database";
import { prisma } from "@/lib/db/prisma";
import { prismaReviewDataStore } from "@/lib/reviews/store";
import { handleReviewSubmit } from "@/lib/reviews/submit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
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
}
