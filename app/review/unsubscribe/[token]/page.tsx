import Link from "next/link";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { isDatabaseConfigured } from "@/lib/db/database";
import { prisma } from "@/lib/db/prisma";
import { reviewTokenSecret } from "@/lib/reviews/config";
import { prismaReviewDataStore } from "@/lib/reviews/store";
import { verifyUnsubscribeToken } from "@/lib/reviews/token";
import { UnsubscribeClientConfirm } from "./unsubscribe-client";
import "../../review.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Review email preferences | IQON",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function isPrefetchHeader(h: Headers): boolean {
  const purpose = `${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""}`;
  return /prefetch|prerender/i.test(purpose) || h.has("next-router-prefetch") || h.has("rsc");
}

export default async function ReviewUnsubscribePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const [{ token }, requestHeaders] = await Promise.all([params, headers()]);
  const secret = reviewTokenSecret(process.env);
  const verified = verifyUnsubscribeToken(token, secret);

  if (!verified.ok) {
    return (
      <main id="main" className="review-collect-page section-pad">
        <div className="review-collect-shell">
          <section className="review-thankyou-card">
            <p className="eyebrow">Email preferences</p>
            <h1>This unsubscribe link is not valid.</h1>
            <p className="review-thankyou-copy">
              If you would like us to stop sending review emails, reply to any IQON email and our care team will take care of it right away.
            </p>
            <div className="review-thankyou-actions">
              <Link className="under-link" href="/help">
                <span>Questions &amp; care</span>
                <ArrowUpRight size={15} />
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  let confirmedOnServer = false;
  if (!isPrefetchHeader(requestHeaders) && isDatabaseConfigured()) {
    try {
      const store = prismaReviewDataStore(prisma);
      const context = await store.getOrderRecipientContext(verified.orderId);
      await store.suppressReviewEmails({
        orderId: verified.orderId,
        emailHash: context?.emailHash ?? null,
        source: "footer_link",
      });
      confirmedOnServer = true;
    } catch {
      confirmedOnServer = false;
    }
  }

  return (
    <main id="main" className="review-collect-page section-pad">
      <div className="review-collect-shell">
        <section className="review-thankyou-card" aria-labelledby="unsub-heading">
          <p className="eyebrow">Email preferences</p>
          <h1 id="unsub-heading">Review email preferences updated.</h1>
          <UnsubscribeClientConfirm token={token} initiallyConfirmed={confirmedOnServer} />
          <div className="review-thankyou-actions">
            <Link className="under-link" href="/">
              <span>Return to IQON</span>
              <ArrowUpRight size={15} />
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
