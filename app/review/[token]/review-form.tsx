"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, ArrowUpRight, Check, Star } from "lucide-react";
import { stripReviewTokenFromUrl } from "../strip-token";
import {
  REVIEW_MAX_BODY_CHARS,
  REVIEW_MAX_DISPLAY_NAME_CHARS,
  REVIEW_MAX_TITLE_CHARS,
  REVIEW_MIN_BODY_CHARS,
} from "@/lib/reviews/constants";

export interface ReviewableProductView {
  productId: string;
  name: string;
  category: string;
  size: string;
  image: string;
}

export interface ExistingOrderReviewView {
  productId: string;
  rating: number;
  title: string;
  body: string;
  displayName: string;
  status: "pending" | "published" | "rejected";
}

interface ProductDraftState {
  rating: number;
  title: string;
  body: string;
  submitted: ExistingOrderReviewView | null;
}

const RATING_LABELS: Record<number, string> = {
  1: "1 out of 5 stars",
  2: "2 out of 5 stars",
  3: "3 out of 5 stars",
  4: "4 out of 5 stars",
  5: "5 out of 5 stars",
};

export function ReviewCollectionFlow({
  token,
  products,
  initialProductId,
  initialRating,
  defaultDisplayName,
  existingReviews,
}: {
  token: string;
  products: ReviewableProductView[];
  initialProductId?: string;
  initialRating?: number;
  defaultDisplayName: string;
  existingReviews: ExistingOrderReviewView[];
}) {
  const existingByProduct = new Map(existingReviews.map((r) => [r.productId, r]));
  const startProduct =
    products.find((p) => p.productId === initialProductId)?.productId ?? products[0]!.productId;

  const [activeProductId, setActiveProductId] = useState<string>(startProduct);
  const [displayName, setDisplayName] = useState<string>(() => {
    const priorName = existingReviews.find((r) => r.displayName)?.displayName;
    return priorName || defaultDisplayName;
  });

  const [drafts, setDrafts] = useState<Record<string, ProductDraftState>>(() => {
    const map: Record<string, ProductDraftState> = {};
    for (const p of products) {
      const prior = existingByProduct.get(p.productId) ?? null;
      const preselect =
        p.productId === startProduct &&
        initialRating &&
        initialRating >= 1 &&
        initialRating <= 5
          ? initialRating
          : 0;
      map[p.productId] = {
        rating: prior ? prior.rating : preselect,
        title: prior ? prior.title : "",
        body: prior ? prior.body : "",
        submitted: prior,
      };
    }
    return map;
  });

  // Begin in thank-you mode only when the user opened an already-reviewed product without a new rating tap.
  const [viewMode, setViewMode] = useState<"form" | "thankyou">(() => {
    const prior = existingByProduct.get(startProduct);
    return prior && !initialRating ? "thankyou" : "form";
  });

  const [hoverRating, setHoverRating] = useState<number>(0);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const thankYouHeadingRef = useRef<HTMLHeadingElement>(null);
  const didSubmitTransition = useRef<boolean>(false);

  // The token is held in props from here on; remove it (and ?product/&rating) from the URL.
  useEffect(() => {
    stripReviewTokenFromUrl();
  }, []);

  useEffect(() => {
    if (viewMode === "thankyou" && didSubmitTransition.current) {
      didSubmitTransition.current = false;
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      thankYouHeadingRef.current?.focus({ preventScroll: true });
    }
  }, [viewMode, activeProductId]);

  const activeProduct = products.find((p) => p.productId === activeProductId) ?? products[0]!;
  const draft = drafts[activeProduct.productId]!;
  const unreviewedNext = products.find(
    (p) => p.productId !== activeProduct.productId && !drafts[p.productId]?.submitted,
  );

  function updateDraft(patch: Partial<ProductDraftState>) {
    setDrafts((prev) => ({
      ...prev,
      [activeProduct.productId]: { ...prev[activeProduct.productId]!, ...patch },
    }));
  }

  function selectProduct(productId: string) {
    setActiveProductId(productId);
    setFieldErrors({});
    setFormError(null);
    setHoverRating(0);
    const targetDraft = drafts[productId];
    setViewMode(targetDraft?.submitted ? "thankyou" : "form");
  }

  function setRating(rating: number) {
    updateDraft({ rating });
    if (fieldErrors.rating) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.rating;
        return next;
      });
    }
  }

  function handleStarKeyDown(event: KeyboardEvent<HTMLButtonElement>, starValue: number) {
    let nextValue: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      nextValue = Math.min(5, (draft.rating || starValue) + 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      nextValue = Math.max(1, (draft.rating || starValue) - 1);
    } else if (event.key === "Home") {
      nextValue = 1;
    } else if (event.key === "End") {
      nextValue = 5;
    }
    if (nextValue !== null) {
      event.preventDefault();
      setRating(nextValue);
      const container = event.currentTarget.parentElement;
      const buttons = container?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
      buttons?.[nextValue - 1]?.focus();
    }
  }

  function validateClient(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!Number.isInteger(draft.rating) || draft.rating < 1 || draft.rating > 5) {
      errors.rating = "Choose a star rating from 1 to 5.";
    }
    const trimmedBody = draft.body.trim();
    if (trimmedBody.length < REVIEW_MIN_BODY_CHARS) {
      errors.body = `Please write at least ${REVIEW_MIN_BODY_CHARS} characters about your experience.`;
    } else if (trimmedBody.length > REVIEW_MAX_BODY_CHARS) {
      errors.body = `Keep your review to ${REVIEW_MAX_BODY_CHARS} characters or fewer.`;
    }
    if (draft.title.trim().length > REVIEW_MAX_TITLE_CHARS) {
      errors.title = `Keep your title to ${REVIEW_MAX_TITLE_CHARS} characters or fewer.`;
    }
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      errors.displayName = "Enter the name to show with your review.";
    } else if (trimmedName.length > REVIEW_MAX_DISPLAY_NAME_CHARS) {
      errors.displayName = `Keep your display name to ${REVIEW_MAX_DISPLAY_NAME_CHARS} characters or fewer.`;
    }
    return errors;
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    const errors = validateClient();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const response = await fetch("/api/reviews/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          productId: activeProduct.productId,
          rating: draft.rating,
          title: draft.title,
          body: draft.body,
          displayName,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        fields?: Record<string, string>;
        review?: ExistingOrderReviewView;
      } | null;

      if (!response.ok || !payload?.ok || !payload.review) {
        if (payload?.fields && Object.keys(payload.fields).length > 0) {
          setFieldErrors(payload.fields);
        } else {
          setFormError(payload?.message || "We could not save your review right now. Please try again.");
        }
        return;
      }

      const saved = payload.review;
      setDisplayName(saved.displayName);
      updateDraft({
        rating: saved.rating,
        title: saved.title,
        body: saved.body,
        submitted: saved,
      });
      didSubmitTransition.current = true;
      setViewMode("thankyou");
    } catch {
      setFormError("We could not connect right now. Please check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (viewMode === "thankyou" && draft.submitted) {
    const saved = draft.submitted;
    return (
      <div className="review-collect-shell">
        {products.length > 1 && (
          <div className="review-product-tabs" role="tablist" aria-label="Order products">
            {products.map((p) => {
              const isDone = Boolean(drafts[p.productId]?.submitted);
              return (
                <button
                  key={p.productId}
                  type="button"
                  role="tab"
                  aria-selected={p.productId === activeProduct.productId}
                  className={`review-product-tab${p.productId === activeProduct.productId ? " active" : ""}`}
                  onClick={() => selectProduct(p.productId)}
                >
                  <span>{p.name}</span>
                  {isDone && (
                    <span className="tab-done" aria-label="Reviewed">
                      <Check size={11} strokeWidth={2.5} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <section className="review-thankyou-card" aria-labelledby="review-thankyou-heading">
          <p className="eyebrow">Thank you</p>
          <h1 id="review-thankyou-heading" ref={thankYouHeadingRef} tabIndex={-1} style={{ outline: "none" }}>
            Thank you for sharing your perspective.
          </h1>
          <p className="review-thankyou-copy">
            {saved.status === "published"
              ? `Your review for ${activeProduct.name} is now published on the product page.`
              : `Your review for ${activeProduct.name} has been received and will appear after a routine content check.`}
          </p>

          <div className="review-submitted-preview">
            <div className="review-submitted-stars" role="img" aria-label={`${saved.rating} out of 5 stars`}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Star
                  key={n}
                  size={16}
                  fill={n <= saved.rating ? "currentColor" : "none"}
                  strokeWidth={1.6}
                />
              ))}
            </div>
            {saved.title ? <h3>{saved.title}</h3> : null}
            <p>{saved.body}</p>
            <span className="review-submitted-author">{saved.displayName} · Verified purchase</span>
          </div>

          <div className="review-thankyou-actions">
            {unreviewedNext ? (
              <button
                type="button"
                className="button button-dark"
                onClick={() => selectProduct(unreviewedNext.productId)}
              >
                <span>Review {unreviewedNext.name}</span>
                <ArrowRight size={16} />
              </button>
            ) : null}
            <Link className="under-link" href="/collections/all">
              <span>Shop again</span>
              <ArrowUpRight size={15} />
            </Link>
            {saved.status !== "rejected" ? (
              <button
                type="button"
                className="quiet-button"
                onClick={() => setViewMode("form")}
              >
                Edit review
              </button>
            ) : null}
          </div>
        </section>
      </div>
    );
  }

  const displayedStars = hoverRating || draft.rating;
  const trimmedBodyLen = draft.body.trim().length;

  return (
    <div className="review-collect-shell">
      <header className="review-collect-header">
        <p className="eyebrow">Verified purchase</p>
        <h1>Share your experience.</h1>
        <p className="review-collect-intro">
          Your honest perspective helps others choose with clarity. Every review is published, good or bad.
        </p>
      </header>

      {products.length > 1 && (
        <div className="review-product-tabs" role="tablist" aria-label="Order products">
          {products.map((p) => {
            const isDone = Boolean(drafts[p.productId]?.submitted);
            return (
              <button
                key={p.productId}
                type="button"
                role="tab"
                aria-selected={p.productId === activeProduct.productId}
                className={`review-product-tab${p.productId === activeProduct.productId ? " active" : ""}`}
                onClick={() => selectProduct(p.productId)}
              >
                <span>{p.name}</span>
                {isDone && (
                  <span className="tab-done" aria-label="Reviewed">
                    <Check size={11} strokeWidth={2.5} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <form className="review-card" onSubmit={handleSubmit} noValidate>
        <div className="review-product-banner">
          <div className="review-product-thumb">
            <img src={activeProduct.image} alt={activeProduct.name} width={76} height={92} />
          </div>
          <div className="review-product-meta">
            <p className="eyebrow">{activeProduct.category}</p>
            <h2>{activeProduct.name}</h2>
            {activeProduct.size ? <p>{activeProduct.size}</p> : null}
          </div>
        </div>

        {formError ? (
          <div className="review-form-alert" role="alert">
            {formError}
          </div>
        ) : null}

        <div className="review-field">
          <div className="review-field-label-row">
            <span className="review-field-legend" id="rating-label">
              Your rating
            </span>
          </div>
          <div
            className="review-star-picker"
            role="radiogroup"
            aria-labelledby="rating-label"
            aria-describedby={fieldErrors.rating ? "rating-error" : undefined}
            data-invalid={fieldErrors.rating ? "true" : undefined}
            onMouseLeave={() => setHoverRating(0)}
          >
            {[1, 2, 3, 4, 5].map((n) => {
              const filled = n <= displayedStars;
              const selected = draft.rating === n;
              return (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`${n} ${n === 1 ? "star" : "stars"}`}
                  tabIndex={draft.rating ? (selected ? 0 : -1) : n === 1 ? 0 : -1}
                  className={`review-star-btn${filled ? " filled" : ""}${selected ? " selected" : ""}`}
                  onMouseEnter={() => setHoverRating(n)}
                  onKeyDown={(e) => handleStarKeyDown(e, n)}
                  onClick={() => setRating(n)}
                >
                  <Star size={21} fill={filled ? "currentColor" : "none"} strokeWidth={1.6} />
                </button>
              );
            })}
            <span className="review-star-caption" aria-live="polite">
              {draft.rating ? RATING_LABELS[draft.rating] : "Tap a star to rate"}
            </span>
          </div>
          {fieldErrors.rating ? (
            <div className="review-field-hint-row">
              <p className="review-field-error" id="rating-error" role="alert">
                {fieldErrors.rating}
              </p>
            </div>
          ) : null}
        </div>

        <div className="review-field">
          <div className="review-field-label-row">
            <label htmlFor="review-title">Headline</label>
            <span className="review-field-optional">Optional</span>
          </div>
          <input
            id="review-title"
            name="title"
            type="text"
            className="review-input"
            maxLength={REVIEW_MAX_TITLE_CHARS}
            placeholder="A short summary of your experience"
            value={draft.title}
            aria-invalid={fieldErrors.title ? "true" : undefined}
            aria-describedby={fieldErrors.title ? "title-error" : undefined}
            onChange={(e) => {
              updateDraft({ title: e.target.value });
              if (fieldErrors.title) {
                setFieldErrors((prev) => {
                  const next = { ...prev };
                  delete next.title;
                  return next;
                });
              }
            }}
          />
          {fieldErrors.title ? (
            <div className="review-field-hint-row">
              <p className="review-field-error" id="title-error" role="alert">
                {fieldErrors.title}
              </p>
            </div>
          ) : null}
        </div>

        <div className="review-field">
          <div className="review-field-label-row">
            <label htmlFor="review-body">Your review</label>
            <span className="review-field-optional">
              {trimmedBodyLen} / {REVIEW_MAX_BODY_CHARS}
            </span>
          </div>
          <textarea
            id="review-body"
            name="body"
            className="review-textarea"
            maxLength={REVIEW_MAX_BODY_CHARS}
            placeholder="How has it fit into your routine? Share texture, mixability, scent, or anything helpful."
            value={draft.body}
            aria-invalid={fieldErrors.body ? "true" : undefined}
            aria-describedby={fieldErrors.body ? "body-error" : "body-hint"}
            onChange={(e) => {
              updateDraft({ body: e.target.value });
              if (fieldErrors.body && e.target.value.trim().length >= REVIEW_MIN_BODY_CHARS) {
                setFieldErrors((prev) => {
                  const next = { ...prev };
                  delete next.body;
                  return next;
                });
              }
            }}
          />
          <div className="review-field-hint-row">
            {fieldErrors.body ? (
              <p className="review-field-error" id="body-error" role="alert">
                {fieldErrors.body}
              </p>
            ) : (
              <span className="review-field-hint" id="body-hint">
                At least {REVIEW_MIN_BODY_CHARS} characters
              </span>
            )}
          </div>
        </div>

        <div className="review-field">
          <div className="review-field-label-row">
            <label htmlFor="review-display-name">Your name</label>
            <span className="review-field-optional">Shown publicly</span>
          </div>
          <input
            id="review-display-name"
            name="displayName"
            type="text"
            className="review-input"
            maxLength={REVIEW_MAX_DISPLAY_NAME_CHARS}
            placeholder="For example, Sam M."
            value={displayName}
            aria-invalid={fieldErrors.displayName ? "true" : undefined}
            aria-describedby={fieldErrors.displayName ? "name-error" : undefined}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (fieldErrors.displayName && e.target.value.trim()) {
                setFieldErrors((prev) => {
                  const next = { ...prev };
                  delete next.displayName;
                  return next;
                });
              }
            }}
          />
          {fieldErrors.displayName ? (
            <div className="review-field-hint-row">
              <p className="review-field-error" id="name-error" role="alert">
                {fieldErrors.displayName}
              </p>
            </div>
          ) : null}
        </div>

        <div className="review-submit-row">
          <button
            type="submit"
            className="button button-dark review-submit-btn"
            disabled={submitting}
          >
            <span>{submitting ? "Submitting review..." : draft.submitted ? "Update review" : "Submit review"}</span>
          </button>
          <p className="review-honest-note">Every review is published, good or bad.</p>
        </div>
      </form>
    </div>
  );
}
