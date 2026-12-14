"use client";

import { useEffect, useState, type FormEvent } from "react";
import { stripReviewTokenFromUrl } from "../../strip-token";

async function postUnsubscribe(token: string): Promise<boolean> {
  try {
    const res = await fetch("/api/reviews/unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Explicit confirmation step. Nothing is submitted on render or mount, so a link scanner
 * that loads the page (even with JavaScript) never unsubscribes the customer.
 */
export function UnsubscribeClientConfirm({ token, headingId }: { token: string; headingId: string }) {
  const [status, setStatus] = useState<"idle" | "working" | "confirmed" | "error">("idle");

  useEffect(() => {
    stripReviewTokenFromUrl();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "working") return;
    setStatus("working");
    const ok = await postUnsubscribe(token);
    setStatus(ok ? "confirmed" : "error");
  }

  if (status === "confirmed") {
    return (
      <>
        <h1 id={headingId}>Review email preferences updated.</h1>
        <p className="review-thankyou-copy">
          You are unsubscribed from future IQON review emails. Order and shipping confirmations for purchases you place will still arrive as normal.
        </p>
      </>
    );
  }

  return (
    <>
      <h1 id={headingId}>Stop review emails?</h1>
      <p className="review-thankyou-copy">
        {status === "error"
          ? "We could not update your preference right now. Please try again, or reply to any IQON email and our care team will take care of it."
          : "Confirm below and we will stop sending you emails that ask for a product review. Order and shipping confirmations are not affected."}
      </p>
      {/* Without JavaScript the form still posts the token to the same endpoint. */}
      <form method="post" action="/api/reviews/unsubscribe" onSubmit={handleSubmit}>
        <input type="hidden" name="token" value={token} />
        <div className="review-thankyou-actions">
          <button type="submit" className="button button-dark" disabled={status === "working"}>
            {status === "working" ? "Updating..." : "Confirm unsubscribe"}
          </button>
        </div>
      </form>
    </>
  );
}
