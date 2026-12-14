import Link from "next/link";
import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import "./review.css";

export const metadata: Metadata = {
  title: "Customer reviews | IQON",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Review links rewrite the address bar to `/review` after loading so the signed token never
 * stays in the URL. A reload lands here; the customer reopens the link from their email.
 */
export default function ReviewLandingPage() {
  return (
    <main id="main" className="review-collect-page section-pad">
      <div className="review-collect-shell">
        <section className="review-thankyou-card" aria-labelledby="review-landing-heading">
          <p className="eyebrow">Customer reviews</p>
          <h1 id="review-landing-heading">Open the link from your IQON email.</h1>
          <p className="review-thankyou-copy">
            For your privacy, review and email preference pages only open from the personal link in your IQON email. Please tap that link again to continue.
          </p>
          <div className="review-thankyou-actions">
            <Link className="under-link" href="/help">
              <span>Questions &amp; care</span>
              <ArrowUpRight size={15} />
            </Link>
            <Link className="under-link" href="/collections/all">
              <span>Explore the collection</span>
              <ArrowUpRight size={15} />
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
