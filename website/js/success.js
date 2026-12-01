/*
 * Confirms a completed Stripe Checkout session. The webhook that upgrades the
 * plan can land a moment after Stripe redirects here, so a few quick checks
 * are made before telling the visitor that activation is still in progress.
 */
(() => {
  "use strict";

  const API_BASE = "https://exelidocv4-5.onrender.com";
  const PAID_PLANS = { monthly: "Monthly", pro: "Pro", enterprise: "Enterprise" };
  const POLL_DELAY_MS = 3000;
  const MAX_ATTEMPTS = 6;

  const icon = document.getElementById("result-icon");
  const title = document.getElementById("result-title");
  const message = document.getElementById("message");
  const next = document.getElementById("result-next");
  const sessionId = new URLSearchParams(window.location.search).get("session_id");

  function render(state, heading, text, showNext = false) {
    icon.dataset.state = state;
    title.textContent = heading;
    message.textContent = text;
    message.dataset.tone = state === "error" ? "error" : "info";
    next.hidden = !showNext;
  }

  async function confirm(attempt) {
    try {
      const response = await fetch(`${API_BASE}/api/auth/key-for-session?session_id=${encodeURIComponent(sessionId)}`, {
        cache: "no-store",
        credentials: "omit",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.email) {
        render("error", "We could not confirm checkout yet", data.error || "Checkout returned, but the subscription status could not be loaded.");
        return;
      }

      const plan = PAID_PLANS[data.tier];
      if (plan) {
        render("success", "You're all set.", `Your ${plan} plan is active for ${data.email}.`, true);
      } else if (attempt < MAX_ATTEMPTS) {
        render("pending", "Payment received", `We are activating your plan for ${data.email}. This usually takes less than a minute.`);
        window.setTimeout(() => confirm(attempt + 1), POLL_DELAY_MS);
      } else {
        render("pending", "Payment received", `Your plan for ${data.email} is still being activated. This can take a few minutes. Reopen the Exelidoc extension to see it update.`, true);
      }
    } catch (error) {
      render("error", "We could not reach Exelidoc", "Could not reach Exelidoc to confirm your subscription. If you completed payment, your plan will update shortly. You can also check Account and plans in the extension.");
    }
  }

  if (sessionId) {
    confirm(1);
  } else {
    render("error", "We could not find your checkout", "No Stripe checkout session was included in this page address. If you completed a purchase, check Account and plans in the Exelidoc extension.");
  }
})();
