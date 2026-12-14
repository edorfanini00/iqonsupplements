"use client";

import { useEffect, useState } from "react";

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

export function UnsubscribeClientConfirm({
  token,
  initiallyConfirmed,
}: {
  token: string;
  initiallyConfirmed: boolean;
}) {
  const [status, setStatus] = useState<"confirmed" | "working" | "error">(
    initiallyConfirmed ? "confirmed" : "working",
  );

  useEffect(() => {
    if (initiallyConfirmed) return;
    let cancelled = false;
    void postUnsubscribe(token).then((ok) => {
      if (!cancelled) setStatus(ok ? "confirmed" : "error");
    });
    return () => {
      cancelled = true;
    };
  }, [initiallyConfirmed, token]);

  async function handleRetry() {
    setStatus("working");
    const ok = await postUnsubscribe(token);
    setStatus(ok ? "confirmed" : "error");
  }

  if (status === "confirmed") {
    return (
      <p className="review-thankyou-copy">
        You are unsubscribed from future IQON review emails. Order and shipping confirmations for purchases you place will still arrive as normal.
      </p>
    );
  }

  if (status === "working") {
    return <p className="review-thankyou-copy">Updating your email preferences...</p>;
  }

  return (
    <div>
      <p className="review-thankyou-copy">
        We could not update your preference automatically right now. Tap below to confirm in one click.
      </p>
      <div className="review-thankyou-actions">
        <button type="button" className="button button-dark" onClick={handleRetry}>
          Confirm unsubscribe
        </button>
      </div>
    </div>
  );
}
