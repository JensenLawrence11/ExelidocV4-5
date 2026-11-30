/* global Office, Excel, Word, PowerPoint, document, localStorage */

const BACKEND_URL = "https://exelidocv4-5.onrender.com";
const SESSION_TOKEN_STORAGE_KEY = "exelidoc_session_token";

let currentHost = null;
let preEditSnapshot = null;
let pendingEdit = null;
let historyOffset = 0;
let authMode = "login";
const selectedSharedGmail = new Map();

Office.onReady((info) => {
  currentHost = info.host;
  setupSettingsUI();

  const subtitle = document.querySelector(".subtitle");
  const textMode = document.getElementById("text-mode");
  const rangeMode = document.getElementById("range-mode");

  switch (info.host) {
    case Office.HostType.Excel:
      subtitle.textContent = "AI assistant for Excel";
      textMode.hidden = true;
      rangeMode.hidden = false;
      document.getElementById("edit-excel-range").addEventListener("click", onEditExcelRangeClicked);
      break;
    case Office.HostType.Word:
      subtitle.textContent = "AI assistant for Word";
      document.getElementById("ask").addEventListener("click", onAskClicked);
      break;
    case Office.HostType.PowerPoint:
      subtitle.textContent = "AI assistant for PowerPoint";
      document.getElementById("ask").addEventListener("click", onAskClicked);
      break;
    case Office.HostType.Outlook:
      subtitle.textContent = "AI assistant for Outlook";
      document.getElementById("hint").textContent =
        "Shows a complete draft preview and waits for your approval before updating the body. It does not send email; formatting or signatures may change.";
      document.getElementById("ask").textContent = "Review email";
      document.getElementById("ask").addEventListener("click", onAskClicked);
      break;
    default:
      setStatus("Unsupported host.");
      textMode.hidden = true;
      rangeMode.hidden = true;
  }

  document.getElementById("undo").addEventListener("click", onUndoClicked);
  document.getElementById("apply-edit").addEventListener("click", onApplyEditClicked);
  document.getElementById("discard-edit").addEventListener("click", discardPendingEdit);
  document.getElementById("confirm-excel-formulas").addEventListener("change", updateExcelApplyButton);
});

function setupSettingsUI() {
  setOfficeAuthMode("login");
  const sessionToken = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || "";
  setAccountConnected(Boolean(sessionToken), localStorage.getItem("exelidoc_account_email") || "");

  document.getElementById("sign-in-btn").addEventListener("click", () => submitOfficeAuth("login"));
  document.getElementById("create-account-btn").addEventListener("click", () => submitOfficeAuth("signup-free"));
  document.getElementById("sign-in-mode").addEventListener("click", () => setOfficeAuthMode("login"));
  document.getElementById("sign-up-mode").addEventListener("click", () => setOfficeAuthMode("signup-free"));
  document.getElementById("forgot-password-btn").addEventListener("click", requestOfficePasswordReset);
  document.getElementById("sign-out-btn").addEventListener("click", () => {
    localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    localStorage.removeItem("exelidoc_account_email");
    document.getElementById("account-password-input").value = "";
    document.getElementById("delete-password-input").value = "";
    document.getElementById("delete-confirmation-input").value = "";
    setAccountConnected(false);
    setAccountStatus("Signed out.");
    document.getElementById("history-list").textContent = "Sign in to view history.";
  });
  document.getElementById("save-password-btn").addEventListener("click", saveOfficePassword);
  document.querySelectorAll(".checkout-button").forEach((button) => {
    button.addEventListener("click", () => startOfficeCheckout(button));
  });
  document.getElementById("manage-billing-btn").addEventListener("click", openOfficeBillingPortal);
  document.getElementById("delete-account-btn").addEventListener("click", deleteOfficeAccount);
  document.getElementById("shared-gmail-search-btn").addEventListener("click", searchSharedGmail);
  document.getElementById("shared-gmail-search").addEventListener("keydown", (event) => {
    if (event.key === "Enter") searchSharedGmail();
  });

  document.getElementById("history-section").addEventListener("toggle", (event) => {
    if (event.currentTarget.open) loadHistory();
  });
  document.getElementById("refresh-history-btn").addEventListener("click", () => loadHistory());
  document.getElementById("load-more-history-btn").addEventListener("click", () => loadHistory(true));
  document.getElementById("clear-history-btn").addEventListener("click", clearHistory);
}

function setAccountConnected(connected, email = "") {
  document.getElementById("account-access").hidden = connected;
  document.getElementById("account-session").hidden = !connected;
  document.getElementById("shared-gmail-section").hidden = !connected;
  document.getElementById("history-section").hidden = !connected;
  document.getElementById("account-summary").textContent = connected
    ? `Signed in${email ? ` as ${email}` : ""}. Your account is shared with the Chrome extension.`
    : "";
  setAccountStatus(connected
    ? "Account history and preferences are available across your signed-in apps."
    : "Sign in or create an account to sync your history.");
  if (connected) {
    refreshSharedGmailSyncStatus();
    refreshOfficeAccountStatus();
  } else {
    selectedSharedGmail.clear();
    document.getElementById("shared-gmail-results").replaceChildren();
    document.getElementById("shared-gmail-selection-status").textContent = "";
  }
}

function setOfficeAuthMode(mode) {
  authMode = mode;
  const signingIn = mode === "login";
  document.getElementById("sign-in-mode").setAttribute("aria-selected", String(signingIn));
  document.getElementById("sign-up-mode").setAttribute("aria-selected", String(!signingIn));
  document.getElementById("sign-in-btn").hidden = !signingIn;
  document.getElementById("forgot-password-btn").hidden = !signingIn;
  document.getElementById("create-account-btn").hidden = signingIn;
  setAccountStatus(signingIn
    ? "Sign in to sync your Exelidoc account across Office and Chrome."
    : "Create a free account with at least 8 password characters.");
}

async function officeAccountRequest(path, options = {}) {
  const sessionToken = getSessionToken();
  if (!sessionToken) throw new Error("Sign in to your Exelidoc account first.");
  const response = await fetch(`${BACKEND_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Session-Token": sessionToken,
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

async function submitOfficeAuth(endpoint = authMode) {
  const emailInput = document.getElementById("account-email-input");
  const passwordInput = document.getElementById("account-password-input");
  const signingIn = endpoint === "login";
  const button = document.getElementById(signingIn ? "sign-in-btn" : "create-account-btn");
  const email = emailInput.value.trim().toLowerCase();
  const password = passwordInput.value;
  if (!emailInput.validity.valid || !email) {
    setAccountStatus("Enter a valid email address.");
    return;
  }
  if (!passwordInput.validity.valid || password.length < 8 || password.length > 128) {
    setAccountStatus("Password must be between 8 and 128 characters.");
    return;
  }

  button.disabled = true;
  setAccountStatus(signingIn ? "Signing in..." : "Creating your account...");
  try {
    const response = await fetch(`${BACKEND_URL}/api/auth/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && !signingIn && data.verification_required) {
      setAccountStatus(data.message);
      return;
    }
    if (!response.ok || !data.session_token) {
      if (response.status === 409) {
        setAccountStatus("An account already exists. Switch to Sign in.");
        return;
      }
      throw new Error(data.error || (signingIn ? "Could not sign in." : "Could not create your account."));
    }
    localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, data.session_token);
    localStorage.setItem("exelidoc_account_email", data.email);
    passwordInput.value = "";
    setAccountConnected(true, data.email);
    historyOffset = 0;
  } catch (error) {
    setAccountStatus(error.message);
  } finally {
    button.disabled = false;
  }
}

async function requestOfficePasswordReset() {
  const emailInput = document.getElementById("account-email-input");
  const button = document.getElementById("forgot-password-btn");
  const email = emailInput.value.trim().toLowerCase();
  if (!emailInput.validity.valid || !email) {
    setAccountStatus("Enter the email address for your account first.");
    emailInput.focus();
    return;
  }
  button.disabled = true;
  setAccountStatus("Requesting a password reset...");
  try {
    const response = await fetch(`${BACKEND_URL}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not request a password reset.");
    setAccountStatus(data.message || "If the account can be reset, an email with instructions will arrive shortly.");
  } catch (error) {
    setAccountStatus(error.message);
  } finally {
    button.disabled = false;
  }
}

async function saveOfficePassword(event) {
  const button = event.currentTarget;
  const passwordInput = document.getElementById("new-password-input");
  const password = passwordInput.value;
  const updateStatus = document.getElementById("password-update-status");
  if (!passwordInput.validity.valid || password.length < 8 || password.length > 128) {
    updateStatus.textContent = "Password must be between 8 and 128 characters.";
    return;
  }
  button.disabled = true;
  updateStatus.textContent = "Saving password...";
  try {
    await officeAccountRequest("/api/auth/set-password", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    passwordInput.value = "";
    updateStatus.textContent = "Password saved. Use it to sign into your account on other devices.";
    refreshOfficeAccountStatus();
  } catch (error) {
    updateStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function refreshOfficeAccountStatus() {
  const status = document.getElementById("account-plan-status");
  try {
    const data = await officeAccountRequest("/api/auth/account");
    const subscriptionStatus = String(data.subscription_status || "inactive").replaceAll("_", " ");
    status.textContent = `Plan: ${data.tier}. Subscription: ${subscriptionStatus}.`;

    const activeSubscription = ["active", "trialing", "past_due"].includes(data.subscription_status);
    document.querySelectorAll(".checkout-button").forEach((button) => {
      button.hidden = activeSubscription;
    });
    document.getElementById("manage-billing-btn").hidden = !data.has_billing_account;

    const deleteNote = document.getElementById("delete-account-note");
    const deleteButton = document.getElementById("delete-account-btn");
    if (!data.has_password) {
      deleteNote.textContent = "Set a password above before deleting your account.";
      deleteButton.disabled = true;
    } else if (data.can_delete) {
      deleteNote.textContent = "Deleting your account permanently removes its Exelidoc history, preferences, and any shared Gmail data. Stripe may retain billing records.";
      deleteButton.disabled = false;
    } else {
      deleteNote.textContent = "Cancel your paid subscription using Manage subscription. You can delete this account after Stripe confirms that the subscription has ended.";
      deleteButton.disabled = true;
    }
  } catch (error) {
    status.textContent = error.message;
  }
}

function showBillingLink(url, label) {
  const container = document.getElementById("billing-link");
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  container.replaceChildren(link);
}

async function startOfficeCheckout(button) {
  document.querySelectorAll(".checkout-button").forEach((item) => { item.disabled = true; });
  document.getElementById("billing-link").replaceChildren();
  document.getElementById("billing-status").textContent = "Preparing secure Stripe Checkout...";
  try {
    const data = await officeAccountRequest("/api/stripe/create-checkout-session", {
      method: "POST",
      body: JSON.stringify({ tier: button.dataset.tier }),
    });
    if (!data.url) throw new Error("Stripe did not return a checkout link.");
    showBillingLink(data.url, "Continue to secure Stripe Checkout");
    document.getElementById("billing-status").textContent = "Checkout is ready. It will open in a new tab.";
  } catch (error) {
    document.getElementById("billing-status").textContent = error.message;
  } finally {
    document.querySelectorAll(".checkout-button").forEach((item) => { item.disabled = false; });
  }
}

async function openOfficeBillingPortal() {
  const button = document.getElementById("manage-billing-btn");
  button.disabled = true;
  document.getElementById("billing-link").replaceChildren();
  document.getElementById("billing-status").textContent = "Preparing secure billing management...";
  try {
    const data = await officeAccountRequest("/api/stripe/customer-portal", { method: "POST" });
    if (!data.url) throw new Error("Stripe did not return a billing link.");
    showBillingLink(data.url, "Open Stripe billing management");
    document.getElementById("billing-status").textContent = "Billing management is ready.";
  } catch (error) {
    document.getElementById("billing-status").textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function deleteOfficeAccount() {
  const password = document.getElementById("delete-password-input").value;
  const confirmation = document.getElementById("delete-confirmation-input").value.trim();
  const status = document.getElementById("delete-account-status");
  const button = document.getElementById("delete-account-btn");
  if (!password || confirmation !== "DELETE") {
    status.textContent = 'Enter your password and type "DELETE" exactly to confirm.';
    return;
  }
  if (!window.confirm("Permanently delete your Exelidoc account and its saved history? This cannot be undone.")) {
    return;
  }

  button.disabled = true;
  status.textContent = "Deleting your account...";
  try {
    await officeAccountRequest("/api/auth/account", {
      method: "DELETE",
      body: JSON.stringify({ password, confirmation }),
    });
    localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    localStorage.removeItem("exelidoc_account_email");
    setAccountConnected(false);
    status.textContent = "Your account was deleted.";
    setAccountStatus("Your account was deleted and this Office add-in was signed out.");
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
}

function setAccountStatus(text) {
  document.getElementById("account-status").textContent = text;
}

function renderHistory(items, append = false) {
  const list = document.getElementById("history-list");
  if (!append) list.replaceChildren();
  const questions = items.filter((item) => typeof item.prompt === "string" && item.prompt.trim());
  if (!questions.length) {
    if (!append) list.textContent = "No saved questions yet.";
    return;
  }

  questions.forEach((item) => {
    const row = document.createElement("article");
    row.className = "history-item";
    const prompt = document.createElement("p");
    prompt.className = "history-prompt";
    prompt.textContent = item.prompt;
    row.append(prompt);
    list.append(row);
  });

}

async function loadHistory(append = false) {
  const list = document.getElementById("history-list");
  if (!getSessionToken()) {
    list.textContent = "Connect your account to view history.";
    return;
  }
  if (!append) {
    historyOffset = 0;
    list.textContent = "Loading history...";
  }
  try {
    const response = await fetch(`${BACKEND_URL}/api/history?limit=30&offset=${historyOffset}`, {
      headers: { "X-Session-Token": getSessionToken() },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load history");
    renderHistory(data.history || [], append);
    historyOffset += (data.history || []).length;
    document.getElementById("load-more-history-btn").hidden = !data.has_more;
  } catch (error) {
    list.textContent = error.message;
  }
}

async function clearHistory() {
  if (!getSessionToken()) return;
  if (!window.confirm("Delete all saved AI history from this account?")) return;
  try {
    const response = await fetch(`${BACKEND_URL}/api/history`, {
      method: "DELETE",
      headers: { "X-Session-Token": getSessionToken() },
    });
    if (!response.ok) throw new Error("Could not clear history");
    renderHistory([]);
    historyOffset = 0;
    document.getElementById("load-more-history-btn").hidden = true;
  } catch (error) {
    document.getElementById("history-list").textContent = error.message;
  }
}

function getSessionToken() {
  return localStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || "";
}

function setStatus(text) {
  document.getElementById("status").textContent = text;
}

function setNotes(notes) {
  const notesEl = document.getElementById("notes");
  if (!notes || !notes.length) {
    notesEl.innerHTML = "";
    return;
  }
  notesEl.innerHTML =
    "<strong>Changes made:</strong><ul>" +
    notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("") +
    "</ul>";
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

async function callBackend(path, payload) {
  const sessionToken = getSessionToken();
  if (!sessionToken) throw new Error("No saved session. Sign in once to remember this account.");

  const isAiRequest = path.startsWith("/api/ai/");
  const gmailRefs = isAiRequest ? Array.from(selectedSharedGmail.values()) : [];
  const sourceRefs = [
    ...(Array.isArray(payload.source_refs) ? payload.source_refs : []),
    ...gmailRefs,
  ];
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Session-Token": sessionToken,
    },
    body: JSON.stringify({
      ...payload,
      client: "office",
      ...(isAiRequest ? {
        shared_gmail_refs: gmailRefs,
        source_refs: sourceRefs,
      } : {}),
    }),
  });

  if (res.status === 401) throw new Error("invalid_session");
  if (res.status === 402) throw new Error("subscription_inactive");
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `request_failed (${res.status})`);
  }
  const result = await res.json();
  if (document.getElementById("history-section").open) loadHistory();
  return result;
}

async function refreshSharedGmailSyncStatus() {
  const input = document.getElementById("shared-gmail-search");
  const button = document.getElementById("shared-gmail-search-btn");
  const status = document.getElementById("shared-gmail-selection-status");
  const sessionToken = getSessionToken();
  if (!sessionToken) return;
  try {
    const response = await fetch(`${BACKEND_URL}/api/google/gmail/status`, {
      headers: { "X-Session-Token": sessionToken },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not check shared Gmail status.");
    input.disabled = !data.sync?.enabled;
    button.disabled = !data.sync?.enabled;
    status.textContent = data.sync?.enabled
      ? `${data.sync.message_count || 0} Gmail message(s) are available to this account.`
      : "Enable Gmail account sync in the Chrome extension to search shared emails here.";
  } catch (error) {
    input.disabled = true;
    button.disabled = true;
    status.textContent = error.message;
  }
}

async function searchSharedGmail() {
  const queryInput = document.getElementById("shared-gmail-search");
  const button = document.getElementById("shared-gmail-search-btn");
  const results = document.getElementById("shared-gmail-results");
  const status = document.getElementById("shared-gmail-selection-status");
  const query = queryInput.value.trim();
  if (!query) {
    status.textContent = "Enter a search term.";
    return;
  }

  button.disabled = true;
  results.textContent = "Searching account-synced Gmail...";
  try {
    const params = new URLSearchParams({ q: query });
    const response = await fetch(`${BACKEND_URL}/api/google/gmail/search?${params}`, {
      headers: { "X-Session-Token": getSessionToken() },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not search shared Gmail.");
    selectedSharedGmail.clear();
    results.replaceChildren();
    const messages = data.messages || [];
    if (!messages.length) {
      results.textContent = "No shared Gmail messages matched.";
    } else {
      messages.forEach((message) => {
        const row = document.createElement("article");
        row.className = "shared-gmail-result";
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.addEventListener("change", () => {
          const id = message.message_id;
          if (checkbox.checked && selectedSharedGmail.size >= 10) {
            checkbox.checked = false;
            status.textContent = "Select no more than 10 Gmail messages.";
            return;
          }
          if (checkbox.checked) {
            selectedSharedGmail.set(id, {
              provider: "google",
              kind: "gmail_message",
              id,
            });
          } else {
            selectedSharedGmail.delete(id);
          }
          status.textContent = `${selectedSharedGmail.size} Gmail message(s) will be included with your next AI request.`;
        });
        const details = document.createElement("span");
        const subject = document.createElement("strong");
        subject.textContent = message.subject || "(no subject)";
        const metadata = document.createElement("div");
        metadata.textContent = `${message.sender || "Unknown sender"} · ${message.sent_at || "Unknown date"}`;
        const snippet = document.createElement("div");
        snippet.textContent = message.snippet || "";
        details.append(subject, metadata, snippet);
        label.append(checkbox, details);
        row.appendChild(label);
        results.appendChild(row);
      });
    }
    status.textContent = "Select up to 10 messages. Their text is loaded for an AI request only when you submit it.";
  } catch (error) {
    results.textContent = "";
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Word + PowerPoint -- shared Ask button handler. Each host implements its
// own read/write pair below; this function just orchestrates them.
// ---------------------------------------------------------------------------

async function onAskClicked() {
  const askBtn = document.getElementById("ask");
  const instruction = document.getElementById("instruction").value.trim();
  if (!instruction) return;

  discardPendingEdit();
  preEditSnapshot = null;
  document.getElementById("undo").hidden = true;
  askBtn.disabled = true;
  setStatus("Thinking...");
  setNotes(null);

  try {
    const outlookDraft = currentHost === Office.HostType.Outlook
      ? await outlookGetDraft()
      : null;
    const existingText = currentHost === Office.HostType.Word
      ? await wordGetSelectedOrBodyText()
      : currentHost === Office.HostType.Outlook
        ? outlookDraft.text
        : await powerPointGetSelectedText();

    let result;
    if (existingText.trim()) {
      result = await callBackend("/api/ai/analyze-text", {
        text: existingText,
        instruction,
        source_url: Office.context.document.url || null,
      });
      if (!result.corrected || result.corrected === existingText) {
        setStatus("No changes suggested.");
        return;
      }
    } else {
      result = await callBackend("/api/ai/generate-text", {
        prompt: instruction,
        source_url: Office.context.document.url || null,
      });
    }

    const proposedText = existingText.trim() ? result.corrected : result.generated;
    if (typeof proposedText !== "string" || !proposedText.trim()) {
      throw new Error("The AI response did not contain text to preview.");
    }

    pendingEdit = {
      kind: currentHost,
      originalText: existingText,
      newText: proposedText,
      hadExistingText: Boolean(existingText.trim()),
      outlookDraft,
    };
    if (pendingEdit.kind === Office.HostType.Outlook) {
      pendingEdit.originalBody = outlookDraft.body;
    }

    showEditPreview(
      pendingEdit.newText,
      currentHost === Office.HostType.Outlook
        ? "Review the complete proposed draft. Exelidoc will not send it."
        : "Review the proposed text. The document has not been changed."
    );
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    askBtn.disabled = false;
  }
}

function showEditPreview(text, note) {
  document.getElementById("edit-preview-text").value = text;
  document.getElementById("edit-preview-note").textContent = note;
  document.getElementById("edit-preview").hidden = false;
  document.getElementById("apply-edit").disabled = false;
  setStatus("Review the preview, then apply it or discard it.");
}

function discardPendingEdit() {
  pendingEdit = null;
  document.getElementById("edit-preview-text").value = "";
  document.getElementById("edit-preview").hidden = true;
  document.getElementById("excel-formula-confirmation").hidden = true;
  document.getElementById("confirm-excel-formulas").checked = false;
  setStatus("Preview discarded. The document was not changed.");
}

async function onApplyEditClicked() {
  if (!pendingEdit) {
    setStatus("Generate a new preview before applying changes.");
    return;
  }
  const applyButton = document.getElementById("apply-edit");
  if (pendingEdit.kind === "excel" && pendingEdit.formulaChanges > 0) {
    if (!document.getElementById("confirm-excel-formulas").checked) {
      setStatus("Review and confirm formula changes separately before applying.");
      return;
    }
    if (!window.confirm(`Apply ${pendingEdit.formulaChanges} reviewed formula change(s)?`)) return;
  }
  applyButton.disabled = true;
  setStatus("Checking that the source has not changed...");

  try {
    const edit = pendingEdit;
    if (edit.kind === Office.HostType.Word) {
      const currentText = await wordGetSelectedOrBodyText();
      if (currentText !== edit.originalText) {
        throw new Error("The Word content changed after the preview. Generate a new preview before applying.");
      }
      if (edit.hadExistingText) {
        await wordApplyToSelectionOrBody(edit.newText);
      } else {
        await wordInsertAtCursor(edit.newText);
      }
      preEditSnapshot = {
        kind: "word",
        previousText: edit.originalText,
        appliedText: edit.newText,
      };
    } else if (edit.kind === Office.HostType.PowerPoint) {
      const currentText = await powerPointGetSelectedText();
      if (currentText !== edit.originalText) {
        throw new Error("The PowerPoint selection changed after the preview. Generate a new preview before applying.");
      }
      await powerPointSetSelectedText(edit.newText);
      preEditSnapshot = {
        kind: "powerpoint",
        previousText: edit.originalText,
        appliedText: edit.newText,
      };
    } else if (edit.kind === Office.HostType.Outlook) {
      const currentDraft = await outlookGetDraft();
      if (currentDraft.body !== edit.originalBody) {
        throw new Error("The Outlook draft changed after the preview. Generate a new preview before applying.");
      }
      await outlookSetBody(
        edit.newText,
        edit.outlookDraft.coercionType,
        edit.outlookDraft.bodyModeOptions
      );
      preEditSnapshot = {
        kind: "outlook",
        body: edit.originalBody,
        appliedBody: edit.outlookDraft.coercionType === Office.CoercionType.Html
          ? `<div>${escapeHtml(edit.newText).replace(/\r?\n/g, "<br>")}</div>`
          : edit.newText,
        coercionType: edit.outlookDraft.coercionType,
        bodyModeOptions: edit.outlookDraft.bodyModeOptions,
      };
    } else if (edit.kind === "excel") {
      const currentRange = await readExcelSelection();
      if (currentRange.address !== edit.address
        || JSON.stringify(currentRange.values) !== JSON.stringify(edit.values)
        || JSON.stringify(currentRange.formulas) !== JSON.stringify(edit.formulas)) {
        throw new Error("The Excel selection changed after the preview. Generate a new preview before applying.");
      }
      await writeSelectedExcelFormulas(edit.correctedFormulas);
      preEditSnapshot = {
        kind: "excel",
        address: edit.address,
        formulas: edit.formulas,
        appliedFormulas: edit.correctedFormulas,
      };
    }

    pendingEdit = null;
    document.getElementById("edit-preview").hidden = true;
    document.getElementById("undo").hidden = !preEditSnapshot;
    setStatus(currentHost === Office.HostType.Outlook
      ? "Draft updated. It has not been sent."
      : "Reviewed changes applied. Use Undo to restore the previous content.");
  } catch (err) {
    setStatus(`Could not apply preview: ${err.message}`);
  } finally {
    updateExcelApplyButton();
  }
}

async function onUndoClicked() {
  if (!preEditSnapshot) return;

  let restored = false;
  try {
    if (preEditSnapshot.kind === "word") {
      const currentText = await wordGetSelectedOrBodyText();
      if (currentText !== preEditSnapshot.appliedText) {
        throw new Error("The Word content changed after Exelidoc applied it. Undo was stopped to avoid overwriting newer changes.");
      }
      await wordApplyToSelectionOrBody(preEditSnapshot.previousText);
    } else if (preEditSnapshot.kind === "powerpoint") {
      const currentText = await powerPointGetSelectedText();
      if (currentText !== preEditSnapshot.appliedText) {
        throw new Error("The PowerPoint selection changed after Exelidoc applied it. Undo was stopped to avoid overwriting newer changes.");
      }
      await powerPointSetSelectedText(preEditSnapshot.previousText);
    } else if (preEditSnapshot.kind === "outlook") {
      const currentDraft = await outlookGetDraft();
      if (currentDraft.body !== preEditSnapshot.appliedBody) {
        throw new Error("The Outlook draft changed after Exelidoc applied it. Undo was stopped to avoid overwriting newer changes.");
      }
      await outlookWriteBody(
        preEditSnapshot.body,
        preEditSnapshot.coercionType,
        preEditSnapshot.bodyModeOptions
      );
    } else if (preEditSnapshot.kind === "excel") {
      const currentRange = await readExcelSelection();
      if (currentRange.address !== preEditSnapshot.address
        || JSON.stringify(currentRange.formulas) !== JSON.stringify(preEditSnapshot.appliedFormulas)) {
        throw new Error("The Excel selection changed after Exelidoc applied it. Undo was stopped to avoid overwriting newer changes.");
      }
      await writeSelectedExcelFormulas(preEditSnapshot.formulas);
    }
    restored = true;
    setStatus("Restored the previous content.");
  } catch (err) {
    setStatus(`Undo failed: ${err.message}`);
  } finally {
    if (restored) {
      preEditSnapshot = null;
      document.getElementById("undo").hidden = true;
    }
  }
}

function outlookGetDraft() {
  const body = Office.context.mailbox.item.body;
  const bodyModeOptions = Office.context.requirements.isSetSupported("Mailbox", "1.10")
    ? { bodyMode: Office.MailboxEnums.BodyMode.HostConfig }
    : {};
  return new Promise((resolve, reject) => {
    body.getTypeAsync((typeResult) => {
      if (typeResult.status === Office.AsyncResultStatus.Failed) {
        reject(new Error(typeResult.error.message));
        return;
      }

      const coercionType = typeResult.value;
      body.getAsync(coercionType, bodyModeOptions, (bodyResult) => {
        if (bodyResult.status === Office.AsyncResultStatus.Failed) {
          reject(new Error(bodyResult.error.message));
          return;
        }

        const originalBody = bodyResult.value || "";
        let text = originalBody;
        if (coercionType === Office.CoercionType.Html) {
          const parsedBody = new DOMParser().parseFromString(originalBody, "text/html").body;
          text = parsedBody.innerText || parsedBody.textContent;
        }
        resolve({ body: originalBody, coercionType, text: text || "", bodyModeOptions });
      });
    });
  });
}

function outlookSetBody(text, coercionType, bodyModeOptions = {}) {
  const content = coercionType === Office.CoercionType.Html
    ? `<div>${escapeHtml(text).replace(/\r?\n/g, "<br>")}</div>`
    : text;
  return outlookWriteBody(content, coercionType, bodyModeOptions);
}

function outlookWriteBody(content, coercionType, bodyModeOptions = {}) {
  const body = Office.context.mailbox.item.body;
  return new Promise((resolve, reject) => {
    body.setAsync(content, { coercionType, ...bodyModeOptions }, (result) => {
      if (result.status === Office.AsyncResultStatus.Failed) {
        reject(new Error(result.error.message));
        return;
      }
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------

function wordGetSelectedOrBodyText() {
  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    selection.load("text");
    await context.sync();
    if (selection.text && selection.text.trim()) return selection.text;

    const body = context.document.body;
    body.load("text");
    await context.sync();
    return body.text;
  });
}

// Re-reads the CURRENT selection at write time rather than reusing a range
// object captured earlier -- if it's non-empty, replace it; otherwise this
// was a whole-body operation, so replace the whole body instead. This
// keeps the edit anchored to the same place the text actually came from.
function wordApplyToSelectionOrBody(newText) {
  return Word.run(async (context) => {
    const selection = context.document.getSelection();
    selection.load("text");
    await context.sync();

    if (selection.text && selection.text.trim()) {
      selection.insertText(newText, Word.InsertLocation.replace);
    } else {
      const body = context.document.body;
      body.clear();
      body.insertText(newText, Word.InsertLocation.start);
    }
    await context.sync();
  });
}

function wordInsertAtCursor(text) {
  return Word.run(async (context) => {
    context.document.getSelection().insertText(text, Word.InsertLocation.replace);
    await context.sync();
  });
}

// ---------------------------------------------------------------------------
// PowerPoint -- uses the older common Office.context.document API (Office.js
// doesn't have a dedicated PowerPoint.run text API the way Word/Excel do).
// ---------------------------------------------------------------------------

function powerPointGetSelectedText() {
  return new Promise((resolve, reject) => {
    Office.context.document.getSelectedDataAsync(Office.CoercionType.Text, (result) => {
      if (result.status === Office.AsyncResultStatus.Failed) {
        reject(new Error(result.error.message));
        return;
      }
      resolve(result.value || "");
    });
  });
}

function powerPointSetSelectedText(text) {
  return new Promise((resolve, reject) => {
    Office.context.document.setSelectedDataAsync(
      text,
      { coercionType: Office.CoercionType.Text },
      (result) => {
        if (result.status === Office.AsyncResultStatus.Failed) {
          reject(new Error(result.error.message));
          return;
        }
        resolve();
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Excel -- review instruction-driven cell edits before applying them.
// ---------------------------------------------------------------------------

async function onEditExcelRangeClicked() {
  const cleanBtn = document.getElementById("edit-excel-range");
  const instruction = document.getElementById("excel-instruction").value.trim();
  discardPendingEdit();
  preEditSnapshot = null;
  document.getElementById("undo").hidden = true;
  cleanBtn.disabled = true;
  setStatus("Reading selection...");
  setNotes(null);

  try {
    if (!instruction) throw new Error("Enter an instruction for the spreadsheet edit.");
    const selection = await readExcelSelection();
    const { values, formulas } = selection;

    if (!values || values.length === 0) {
      setStatus("No range selected.");
      return;
    }
    const cellCount = values.reduce((total, row) => total + row.length, 0);
    if (cellCount > 2500) {
      throw new Error("Select no more than 2,500 cells at a time.");
    }

    setStatus("Sending the selected range and instruction to Gemini...");
    const editValues = formulas.map((row, rowIndex) => row.map((formula, columnIndex) => (
      isFormulaCell(formula) ? formula : values[rowIndex][columnIndex]
    )));
    const result = await callBackend("/api/ai/edit-range", {
      values: editValues,
      instruction,
      source_url: Office.context.document.url || null,
    });

    if (!Array.isArray(result.correctedValues)
      || result.correctedValues.length !== values.length
      || result.correctedValues.some((row, index) => !Array.isArray(row) || row.length !== values[index].length)) {
      throw new Error("The AI returned an invalid cell preview. Nothing was changed.");
    }
    const correctedFormulas = result.correctedValues.map((row) => row.slice());
    let formulaChanges = 0;
    for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
      for (let columnIndex = 0; columnIndex < values[rowIndex].length; columnIndex += 1) {
        const oldFormula = formulas[rowIndex][columnIndex];
        const proposedValue = correctedFormulas[rowIndex][columnIndex];
        if (isFormulaCell(oldFormula) && proposedValue !== oldFormula) {
          formulaChanges += 1;
        } else if (!isFormulaCell(oldFormula)
          && typeof proposedValue === "string"
          && proposedValue.trimStart().startsWith("=")) {
          formulaChanges += 1;
        }
      }
    }

    if (JSON.stringify(correctedFormulas) === JSON.stringify(editValues)) {
      setStatus("No changes suggested.");
      return;
    }

    pendingEdit = {
      kind: "excel",
      address: selection.address,
      values,
      formulas,
      correctedFormulas,
      formulaChanges,
    };
    showEditPreview(
      formatExcelCellChanges(selection.address, editValues, correctedFormulas),
      formulaChanges
        ? `Review the cell changes. ${formulaChanges} formula change(s) require separate confirmation. Nothing has been changed.`
        : "Review the cell changes. Nothing has been changed."
    );
    document.getElementById("excel-formula-confirmation").hidden = formulaChanges === 0;
    document.getElementById("confirm-excel-formulas").checked = false;
    updateExcelApplyButton();
    setNotes(result.notes);
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  } finally {
    cleanBtn.disabled = false;
  }
}

function updateExcelApplyButton() {
  const hasFormulaChanges = pendingEdit?.kind === "excel" && pendingEdit.formulaChanges > 0;
  document.getElementById("apply-edit").disabled = Boolean(
    hasFormulaChanges && !document.getElementById("confirm-excel-formulas").checked
  );
}

function formatExcelCellChanges(address, before, after) {
  const match = String(address).match(/\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i);
  const startColumn = match ? excelColumnNumber(match[1]) : 1;
  const startRow = match ? Number(match[2]) : 1;
  const lines = [];
  for (let rowIndex = 0; rowIndex < after.length; rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < after[rowIndex].length; columnIndex += 1) {
      if (JSON.stringify(before[rowIndex][columnIndex]) === JSON.stringify(after[rowIndex][columnIndex])) continue;
      const cell = `${excelColumnLetters(startColumn + columnIndex)}${startRow + rowIndex}`;
      const oldValue = before[rowIndex][columnIndex] == null ? "(blank)" : String(before[rowIndex][columnIndex]);
      const newValue = after[rowIndex][columnIndex] == null ? "(blank)" : String(after[rowIndex][columnIndex]);
      lines.push(`${cell}: ${oldValue} -> ${newValue}`);
    }
  }
  return lines.join("\n") || "No cell changes proposed.";
}

function excelColumnNumber(letters) {
  return letters.toUpperCase().split("").reduce((number, letter) => (
    number * 26 + letter.charCodeAt(0) - 64
  ), 0);
}

function excelColumnLetters(number) {
  let column = number;
  let letters = "";
  while (column > 0) {
    column -= 1;
    letters = String.fromCharCode(65 + (column % 26)) + letters;
    column = Math.floor(column / 26);
  }
  return letters;
}

async function readExcelSelection() {
  return Excel.run(async (context) => {
    const range = context.workbook.getSelectedRange();
    range.load("address,values,formulas");
    await context.sync();
    return {
      address: range.address,
      values: range.values,
      formulas: range.formulas,
    };
  });
}

function isFormulaCell(formula) {
  return typeof formula === "string" && formula.trimStart().startsWith("=");
}

async function writeSelectedExcelFormulas(formulas) {
  await Excel.run(async (context) => {
    const range = context.workbook.getSelectedRange();
    range.formulas = formulas;
    await context.sync();
  });
}