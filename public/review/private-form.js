/* Display-history hygiene only: initial platform request retention is a separate gate.
   The bearer remains in escaped hidden form inputs, never storage or a script blob. */
(() => {
  "use strict";
  try { if (location.pathname !== "/review") history.replaceState(null, "", "/review"); } catch { /* browser may deny history access */ }
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll(".edit-review").forEach(button => button.addEventListener("click", () => {
      const section=button.closest("section"), form=section.querySelector("form");
      section.querySelector(".saved-review").hidden=true;
      form.hidden=false;
      form.querySelector('input[name="rating"]:checked, input[name="rating"]').focus();
    }));
    document.querySelectorAll(".review-form, .unsubscribe-form").forEach(form => {
      const button=form.querySelector('button[type="submit"]'); button.disabled=false;
      let busy=false;
      form.addEventListener("submit", async event => {
        event.preventDefault(); if(busy)return;
        const section=form.closest("section"), alert=section.querySelector('[role="alert"]');
        alert.hidden=true;
        const unsubscribe=form.classList.contains("unsubscribe-form");
        busy=true; button.disabled=true;
        try {
          const fields=Object.fromEntries(new FormData(form));
          const response=await fetch(unsubscribe?"/api/reviews/unsubscribe":"/api/reviews/submit", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(fields), credentials:"same-origin"});
          const payload=await response.json();
          if(!response.ok||!payload.ok||(!unsubscribe&&!payload.review)) throw new Error("request_failed");
          form.hidden=true;
          if(unsubscribe) {
            section.querySelector("h1").textContent="Review email preferences updated.";
            section.querySelector(".review-thankyou-copy").textContent="You are unsubscribed from future IQON review emails. Order and shipping confirmations for purchases you place will still arrive as normal.";
            section.querySelector("h1").focus();
          } else {
            const saved=section.querySelector(".saved-review"); saved.hidden=false;
            saved.querySelector(".saved-title").textContent=payload.review.title;
            saved.querySelector(".saved-body").textContent=payload.review.body;
            saved.querySelector(".saved-name").textContent=payload.review.displayName;
            saved.querySelector(".saved-status").textContent=payload.review.status==="published"?"Your review is now published on the product page.":"Your review has been received and will appear after a routine content check.";
            for(const key of ["title","body","displayName"]) form.elements.namedItem(key).value=payload.review[key];
            saved.querySelector("h2").focus();
          }
        } catch {
          alert.textContent=unsubscribe?"We could not update your preference right now. Please try again, or contact our care team.":"We could not save your review right now. Please check your rating and review, then try again. If the problem continues, reopen your email link or contact our care team.";
          alert.hidden=false; alert.focus();
        } finally {busy=false;button.disabled=false;}
      });
    });
  });
})();
