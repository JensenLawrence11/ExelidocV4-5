/*
 * Starts Stripe Checkout (or the billing portal) from the website.
 *
 * The backend only creates a checkout session for a signed-in account: the
 * request carries the account's session token and never an email address
 * typed into this page. The token is kept in memory only, so closing or
 * reloading the page signs the visitor out of this site.
 */
(() => {
  "use strict";

  const API_BASE = "https://exelidocv4-5.onrender.com";
  const REQUEST_TIMEOUT_MS = 90000;
  const SLOW_NOTICE_MS = 4000;
  const PLANS = {
    monthly: { name: "Monthly plan", limit: "10 AI requests every 24 hours" },
    pro: { name: "Pro plan", limit: "20 AI requests every 24 hours" },
    enterprise: { name: "Enterprise plan", limit: "50 AI requests every 24 hours" },
  };

  const dialog = document.getElementById("account-dialog");
  const checkoutButtons = document.querySelectorAll("[data-checkout-tier]");
  const manageButtons = document.querySelectorAll("[data-manage-billing]");
  if (!dialog || (!checkoutButtons.length && !manageButtons.length)) return;

  if (typeof dialog.showModal !== "function") {
    const fallback = () => window.alert("To upgrade or manage your plan, open Account and plans in the Exelidoc extension.");
    checkoutButtons.forEach((button) => button.addEventListener("click", fallback));
    manageButtons.forEach((button) => button.addEventListener("click", fallback));
    return;
  }

  const $ = (id) => document.getElementById(id);
  const title = $("account-title");
  const subtitle = $("account-sub");
  const planChip = $("plan-chip");
  const viewAuth = $("view-auth");
  const viewBusy = $("view-busy");
  const viewNotice = $("view-notice");
  const busyText = $("busy-text");
  const busySlow = $("busy-slow");
  const noticeText = $("notice-text");
  const noticeAction = $("notice-action");
  const noticeAlt = $("notice-alt");
  const form = $("auth-form");
  const emailInput = $("auth-email");
  const passwordInput = $("auth-password");
  const hint = $("auth-hint");
  const submit = $("auth-submit");
  const forgotButton = $("forgot-btn");
  const status = $("auth-status");
  const tabs = { signin: $("tab-signin"), signup: $("tab-signup") };

  const state = { token: "", email: "", mode: "signin", intent: null, warmed: false };
  let session = 0;
  let slowTimer = 0;

  checkoutButtons.forEach((button) => {
    button.addEventListener("click", () => openDialog({ type: "checkout", tier: button.dataset.checkoutTier }));
  });
  manageButtons.forEach((button) => {
    button.addEventListener("click", () => openDialog({ type: "manage" }));
  });

  dialog.querySelectorAll("[data-dialog-close]").forEach((button) => {
    button.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    session += 1;
    resetTransientState();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && dialog.open) dialog.close();
  });

  Object.entries(tabs).forEach(([mode, tab]) => {
    tab.addEventListener("click", () => setMode(mode));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = mode === "signin" ? "signup" : "signin";
      setMode(next);
      tabs[next].focus();
    });
  });

  form.addEventListener("submit", submitAuth);
  forgotButton.addEventListener("click", requestPasswordReset);

  function openDialog(intent) {
    session += 1;
    state.intent = intent;
    applyIntent(intent);
    warmBackend();
    dialog.showModal();
    if (state.token) {
      proceed();
      return;
    }
    setMode("signin");
    showView("auth");
    emailInput.focus();
  }

  function applyIntent(intent) {
    if (intent.type === "checkout") {
      const plan = PLANS[intent.tier];
      title.textContent = "Continue to secure checkout";
      subtitle.textContent = "Sign in so your subscription is attached to the right Exelidoc account.";
      $("plan-chip-name").textContent = plan.name;
      $("plan-chip-limit").textContent = plan.limit;
      planChip.hidden = false;
    } else {
      title.textContent = "Manage your subscription";
      subtitle.textContent = "Sign in to open the Stripe billing portal for your account.";
      planChip.hidden = true;
    }
  }

  function setMode(mode) {
    state.mode = mode;
    const signingIn = mode === "signin";
    tabs.signin.setAttribute("aria-selected", String(signingIn));
    tabs.signup.setAttribute("aria-selected", String(!signingIn));
    tabs.signin.tabIndex = signingIn ? 0 : -1;
    tabs.signup.tabIndex = signingIn ? -1 : 0;
    passwordInput.autocomplete = signingIn ? "current-password" : "new-password";
    hint.textContent = signingIn
      ? "Use the email and password for your Exelidoc account. If your account predates passwords, set one in the extension first."
      : "Use at least 8 characters. We email you a link to verify your address before you can sign in.";
    submit.textContent = signingIn ? "Sign in and continue" : "Create free account";
    forgotButton.hidden = !signingIn;
    setStatus("");
  }

  function showView(view) {
    viewAuth.hidden = view !== "auth";
    viewBusy.hidden = view !== "busy";
    viewNotice.hidden = view !== "notice";
  }

  function setStatus(message, tone = "info") {
    status.textContent = message;
    status.dataset.tone = tone;
  }

  function setBusy(message, slowHint = true) {
    window.clearTimeout(slowTimer);
    busyText.textContent = message;
    busySlow.hidden = true;
    if (slowHint) {
      slowTimer = window.setTimeout(() => {
        busySlow.hidden = false;
      }, SLOW_NOTICE_MS);
    }
    setStatus("");
    showView("busy");
    viewBusy.focus();
  }

  function showNotice({ text, tone = "info", action, alt }) {
    window.clearTimeout(slowTimer);
    noticeText.textContent = text;
    noticeText.dataset.tone = tone;
    setStatus("");
    noticeAction.textContent = action.label;
    noticeAction.onclick = action.run;
    noticeAlt.hidden = !alt;
    if (alt) {
      noticeAlt.textContent = alt.label;
      noticeAlt.onclick = alt.run;
    }
    showView("notice");
    noticeAction.focus();
  }

  function resetTransientState() {
    window.clearTimeout(slowTimer);
    passwordInput.value = "";
    setStatus("");
    setMode("signin");
    showView("auth");
  }

  function signOutOfPage() {
    state.token = "";
    state.email = "";
    applyIntent(state.intent);
    passwordInput.value = "";
    setMode("signin");
    showView("auth");
    emailInput.focus();
  }

  function warmBackend() {
    if (state.warmed) return;
    state.warmed = true;
    // The API runs on a free tier that sleeps when idle; wake it while the visitor signs in.
    fetch(`${API_BASE}/api/health`, { mode: "no-cors", cache: "no-store", credentials: "omit" }).catch(() => {});
  }

  async function api(path, { method = "GET", body, token } = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${API_BASE}${path}`, {
        method,
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
          ...(token ? { "X-Session-Token": token } : {}),
        },
        body: method === "POST" ? JSON.stringify(body || {}) : undefined,
      });
      const data = await response.json().catch(() => ({}));
      return { ok: response.ok, status: response.status, data };
    } finally {
      window.clearTimeout(timer);
    }
  }

  function serverMessage(result, fallback) {
    const message = result.data && result.data.error;
    return typeof message === "string" && message ? message : fallback;
  }

  function networkMessage(error) {
    return error && error.name === "AbortError"
      ? "Exelidoc is taking longer than expected to respond. Please try again in a moment."
      : "Could not reach Exelidoc. Check your connection and try again, or upgrade from Account and plans in the extension.";
  }

  async function submitAuth(event) {
    event.preventDefault();
    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    if (!email || !emailInput.validity.valid) {
      setStatus("Enter a valid email address.", "error");
      emailInput.focus();
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setStatus("Password must be between 8 and 128 characters.", "error");
      passwordInput.focus();
      return;
    }

    const current = session;
    const signingIn = state.mode === "signin";
    setBusy(signingIn ? "Signing you in..." : "Creating your account...");
    try {
      const result = await api(signingIn ? "/api/auth/login" : "/api/auth/signup-free", {
        method: "POST",
        body: { email, password },
      });
      if (current !== session) return;
      passwordInput.value = "";

      if (!signingIn && result.ok && result.data.verification_required) {
        showNotice({
          text: `We sent a verification link to ${email}. Confirm your address, then sign in to continue.`,
          tone: "success",
          action: { label: "I verified my email, sign in", run: () => { setMode("signin"); showView("auth"); passwordInput.focus(); } },
        });
        return;
      }
      if (!result.ok || !result.data.session_token) {
        const fallback = signingIn ? "Could not sign you in. Try again shortly." : "Could not create your account. Try again shortly.";
        const message = !signingIn && result.status === 409
          ? "An account already exists for this email. Switch to Sign in."
          : serverMessage(result, fallback);
        showView("auth");
        setStatus(message, "error");
        return;
      }

      state.token = result.data.session_token;
      state.email = result.data.email || email;
      await proceed();
    } catch (error) {
      if (current !== session) return;
      passwordInput.value = "";
      showView("auth");
      setStatus(networkMessage(error), "error");
    }
  }

  async function requestPasswordReset() {
    const email = emailInput.value.trim().toLowerCase();
    if (!email || !emailInput.validity.valid) {
      setStatus("Enter the email address for your account first.", "error");
      emailInput.focus();
      return;
    }
    const current = session;
    forgotButton.disabled = true;
    setStatus("Requesting a password reset...");
    try {
      const result = await api("/api/auth/request-password-reset", { method: "POST", body: { email } });
      if (current !== session) return;
      setStatus(
        result.ok ? result.data.message || "If an account exists for that email, a reset link is on its way." : serverMessage(result, "Could not request a password reset."),
        result.ok ? "success" : "error",
      );
    } catch (error) {
      if (current === session) setStatus(networkMessage(error), "error");
    } finally {
      forgotButton.disabled = false;
    }
  }

  function proceed() {
    subtitle.textContent = `Signed in as ${state.email}.`;
    return state.intent && state.intent.type === "manage" ? openBillingPortal() : startCheckout(state.intent.tier);
  }

  async function startCheckout(tier) {
    const current = session;
    setBusy("Opening secure Stripe Checkout...");
    try {
      const result = await api("/api/stripe/create-checkout-session", { method: "POST", token: state.token, body: { tier } });
      if (current !== session) return;
      if (result.ok && result.data.url) {
        redirectToStripe(result.data.url);
        return;
      }
      handleBillingFailure(result, "Could not start checkout. Try again shortly.", () => startCheckout(tier));
    } catch (error) {
      if (current === session) showRetry(networkMessage(error), () => startCheckout(tier));
    }
  }

  async function openBillingPortal() {
    const current = session;
    setBusy("Opening the Stripe billing portal...");
    try {
      const result = await api("/api/stripe/customer-portal", { method: "POST", token: state.token });
      if (current !== session) return;
      if (result.ok && result.data.url) {
        redirectToStripe(result.data.url);
        return;
      }
      handleBillingFailure(result, "Could not open billing management. Try again shortly.", openBillingPortal);
    } catch (error) {
      if (current === session) showRetry(networkMessage(error), openBillingPortal);
    }
  }

  function handleBillingFailure(result, fallback, retry) {
    if (result.status === 401) {
      state.token = "";
      state.email = "";
      applyIntent(state.intent);
      showView("auth");
      setStatus("Your session expired. Sign in again to continue.", "error");
      emailInput.focus();
      return;
    }
    if (result.status === 409 && state.intent.type === "checkout") {
      showNotice({
        text: "This account already has an active paid plan. Use Manage subscription to update or cancel it.",
        action: { label: "Manage subscription", run: () => { state.intent = { type: "manage" }; applyIntent(state.intent); openBillingPortal(); } },
        alt: { label: "Use a different account", run: signOutOfPage },
      });
      return;
    }
    if (result.status === 409) {
      showNotice({
        text: serverMessage(result, "There is no billing account linked to this Exelidoc account yet."),
        action: { label: "View plans", run: () => dialog.close() },
        alt: { label: "Use a different account", run: signOutOfPage },
      });
      return;
    }
    showRetry(serverMessage(result, fallback), retry);
  }

  function showRetry(message, retry) {
    showNotice({
      text: message,
      tone: "error",
      action: { label: "Try again", run: retry },
      alt: { label: "Use a different account", run: signOutOfPage },
    });
  }

  function redirectToStripe(url) {
    let target = null;
    try {
      target = new URL(url);
    } catch (error) {
      target = null;
    }
    const trusted = target && target.protocol === "https:" && (target.hostname === "stripe.com" || target.hostname.endsWith(".stripe.com"));
    if (!trusted) {
      showRetry("Stripe returned an unexpected address, so it was not opened. Please try again.", proceed);
      return;
    }
    setBusy("Redirecting to Stripe...", false);
    window.location.assign(target.href);
  }
})();
