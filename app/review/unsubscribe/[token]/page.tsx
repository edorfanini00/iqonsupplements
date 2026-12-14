import Link from "next/link";
import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { reviewTokenSecret } from "@/lib/reviews/config";
import { verifyUnsubscribeToken } from "@/lib/reviews/token";
import { UnsubscribeClientConfirm } from "./unsubscribe-client";
import "../../review.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Review email preferences | IQON",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * GET only renders a confirmation step and never changes anything: enterprise mail link
 * scanners (Safe Links, Mimecast, Proofpoint) fetch footer links without a human click.
 * The opt-out happens on POST, either from the button below or from the RFC 8058
 * `List-Unsubscribe-Post` one-click request to `/api/reviews/unsubscribe`.
 */
export default async function ReviewUnsubscribePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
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

  return (
    <main id="main" className="review-collect-page section-pad">
      <div className="review-collect-shell">
        <section className="review-thankyou-card" aria-labelledby="unsub-heading">
          <p className="eyebrow">Email preferences</p>
          <UnsubscribeClientConfirm token={token} headingId="unsub-heading" />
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
