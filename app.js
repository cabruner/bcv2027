import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CHECK_LINES = [
  "Consulting the carnivale bouncer…",
  "Checking the velvet rope…",
  "Asking the pigeons of Venice…",
  "Flipping through the gilt guest book…",
  "Whispering your name to the masquerade…",
];

const MIN_PASSWORD = 8;
const AUTH_REDIRECT_URL = `${location.origin}${location.pathname}`;

const els = {
  setupBanner: document.getElementById("setup-banner"),
  gate: document.getElementById("gate"),
  app: document.getElementById("app"),
  gateStatus: document.getElementById("gate-status"),
  emailForm: document.getElementById("email-form"),
  emailInput: document.getElementById("email"),
  emailStep: document.getElementById("email-step"),
  passwordStep: document.getElementById("password-step"),
  allowedEmailLabel: document.getElementById("allowed-email-label"),
  passwordForm: document.getElementById("password-form"),
  passwordInput: document.getElementById("password"),
  passwordConfirmRow: document.getElementById("password-confirm-row"),
  passwordConfirm: document.getElementById("password-confirm"),
  passwordSubmit: document.getElementById("password-submit"),
  modeSignup: document.getElementById("mode-signup"),
  modeSignin: document.getElementById("mode-signin"),
  signinHelp: document.getElementById("signin-help"),
  forgotPassword: document.getElementById("forgot-password"),
  resendConfirmation: document.getElementById("resend-confirmation"),
  backToEmail: document.getElementById("back-to-email"),
  resetStep: document.getElementById("reset-step"),
  resetForm: document.getElementById("reset-form"),
  resetPassword: document.getElementById("reset-password"),
  resetPasswordConfirm: document.getElementById("reset-password-confirm"),
  resetSubmit: document.getElementById("reset-submit"),
  deniedStep: document.getElementById("denied-step"),
  tryAnother: document.getElementById("try-another"),
  signOut: document.getElementById("sign-out"),
  userEmail: document.getElementById("user-email"),
  rsvpFeedback: document.getElementById("rsvp-feedback"),
  rsvpChoices: document.querySelectorAll(".rsvp-choice"),
  navRsvpStatus: document.getElementById("nav-rsvp-status"),
  whatsapp: document.getElementById("whatsapp"),
  whatsappLink: document.getElementById("whatsapp-link"),
  whatsappQr: document.getElementById("whatsapp-qr"),
  navWhatsapp: document.getElementById("nav-whatsapp"),
  hostReport: document.getElementById("host-report"),
  navHostReport: document.getElementById("nav-host-report"),
  rsvpSummary: document.getElementById("rsvp-summary"),
  hostReportList: document.getElementById("host-report-list"),
  downloadRsvpCsv: document.getElementById("download-rsvp-csv"),
  hostSearch: document.getElementById("host-search"),
  hostFilter: document.getElementById("host-filter"),
  hostTypeFilter: document.getElementById("host-type-filter"),
  hostAddForm: document.getElementById("host-add-guest-form"),
  hostAddName: document.getElementById("host-add-name"),
  hostAddEmail: document.getElementById("host-add-email"),
  hostFeedback: document.getElementById("host-feedback"),
};

const RSVP_LABELS = {
  yes: "Yes",
  maybe: "Maybe",
  no: "No",
};

const PREVIEW_RSVP_KEY = "bcv2027-preview-rsvp";

let supabase = null;
let pendingEmail = "";
let authMode = "signup";
let recoveryMode = false;
let currentRsvp = null;
let hostReportRows = [];
let currentUserEmail = "";
let previewReportRows = null;

function configReady() {
  const c = window.BCV_CONFIG || {};
  return Boolean(c.supabaseUrl && c.supabaseAnonKey);
}

// Content preview for local design work before Supabase exists.
// Localhost only, so ?preview can never reveal the private shell in production.
function isLocalPreview() {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  return local && new URLSearchParams(location.search).has("preview");
}

function inPreviewMode() {
  return isLocalPreview() && !supabase;
}

function normalizeEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

function isValidEmail(value) {
  const email = normalizeEmail(value);
  return Boolean(email) && !/\s/.test(email) && /^[^@]+@[^@]+\.[^@]+$/.test(email);
}

function normalizeStatus(value) {
  return String(value ?? "").trim().toLowerCase() || null;
}

function isValidStatus(status) {
  return status === null || ["yes", "no", "maybe"].includes(status);
}

function hasRecoveryToken() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  return hash.get("type") === "recovery";
}

function authLinkError() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  return hash.get("error_description");
}

function clearAuthUrl() {
  history.replaceState({}, document.title, location.pathname);
}

function setStatus(msg, kind = "") {
  els.gateStatus.textContent = msg || "";
  els.gateStatus.dataset.kind = kind;
  els.gateStatus.hidden = !msg;
}

function showGateStep(step) {
  els.emailStep.hidden = step !== "email";
  els.passwordStep.hidden = step !== "password";
  els.resetStep.hidden = step !== "reset";
  els.deniedStep.hidden = step !== "denied";
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignup = mode === "signup";
  els.modeSignup.classList.toggle("active", isSignup);
  els.modeSignin.classList.toggle("active", !isSignup);
  els.modeSignup.setAttribute("aria-pressed", String(isSignup));
  els.modeSignin.setAttribute("aria-pressed", String(!isSignup));
  els.passwordConfirmRow.hidden = !isSignup;
  els.passwordConfirm.required = isSignup;
  els.signinHelp.hidden = isSignup;
  els.passwordSubmit.textContent = isSignup ? "Create password & enter" : "Sign in";
  els.passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
  setStatus("");
}

function clearPasswordFields() {
  els.passwordInput.value = "";
  els.passwordConfirm.value = "";
  els.resetPassword.value = "";
  els.resetPasswordConfirm.value = "";
}

function showApp(session) {
  clearPasswordFields();
  els.gate.hidden = true;
  els.app.hidden = false;
  currentUserEmail = session?.user?.email || "";
  els.userEmail.textContent = currentUserEmail;
  loadPrivateContent();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function formatWhen(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function whatsappGroupUrl() {
  const configured = (window.BCV_CONFIG?.whatsappGroupUrl || "").trim();
  if (configured) return configured;
  if (!isLocalPreview()) return "";
  return (new URLSearchParams(location.search).get("whatsapp") || "").trim();
}

function setRsvpFeedback(message, isError = false) {
  els.rsvpFeedback.textContent = message || "";
  els.rsvpFeedback.hidden = !message;
  els.rsvpFeedback.classList.toggle("is-error", Boolean(isError));
}

function paintRsvp(status) {
  currentRsvp = status || null;
  els.rsvpChoices.forEach((button) => {
    const selected = button.dataset.rsvp === currentRsvp;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (els.navRsvpStatus) {
    els.navRsvpStatus.textContent = currentRsvp
      ? RSVP_LABELS[currentRsvp]
      : "Please reply";
  }
  if (els.whatsapp) {
    els.whatsapp.classList.toggle("is-coming", currentRsvp === "yes");
  }
}

async function setupWhatsApp() {
  const url = whatsappGroupUrl();
  if (!url) {
    els.whatsapp.hidden = true;
    els.navWhatsapp.hidden = true;
    return;
  }

  els.whatsapp.hidden = false;
  els.navWhatsapp.hidden = false;
  els.whatsappLink.href = url;

  try {
    const mod = await import("https://esm.sh/qrcode@1.5.4?bundle");
    const QRCode = mod.default || mod;
    await QRCode.toCanvas(els.whatsappQr, url, {
      width: 196,
      margin: 1,
      color: { dark: "#1a1210", light: "#fff8f0" },
    });
    els.whatsappQr.hidden = false;
  } catch (error) {
    console.error(error);
    els.whatsappQr.hidden = true;
  }
}

async function loadRsvp() {
  if (isLocalPreview() && !supabase) {
    paintRsvp(localStorage.getItem(PREVIEW_RSVP_KEY));
    return;
  }
  if (!supabase) return;

  const { data, error } = await supabase.rpc("get_my_rsvp");
  if (error) {
    console.error(error);
    setRsvpFeedback("RSVP isn’t available yet — the hosts may still be finishing setup.", true);
    return;
  }

  const row = Array.isArray(data) ? data[0] : data;
  paintRsvp(row?.status);
  if (row?.status) {
    const when = formatWhen(row.updated_at);
    setRsvpFeedback(when ? `Saved ${when}. You can change this anytime.` : "Saved. You can change this anytime.");
  } else {
    setRsvpFeedback("");
  }
}

async function saveRsvp(status) {
  if (!RSVP_LABELS[status]) return;

  if (isLocalPreview() && !supabase) {
    localStorage.setItem(PREVIEW_RSVP_KEY, status);
    paintRsvp(status);
    setRsvpFeedback("Saved in preview. Sign-in will store this for real.");
    return;
  }
  if (!supabase) return;

  els.rsvpChoices.forEach((button) => {
    button.disabled = true;
  });
  setRsvpFeedback("Saving…");

  try {
    const { data, error } = await supabase.rpc("set_my_rsvp", { new_status: status });
    if (error) {
      console.error(error);
      setRsvpFeedback("Couldn’t save just now. Please try again in a moment.", true);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    paintRsvp(row?.status || status);
    setRsvpFeedback("Saved. You can change this anytime.");
  } finally {
    els.rsvpChoices.forEach((button) => {
      button.disabled = false;
    });
  }
}

function renderHostSummary(rows) {
  const counts = { yes: 0, maybe: 0, no: 0, none: 0 };
  for (const row of rows) {
    if (row.rsvp && counts[row.rsvp] !== undefined) counts[row.rsvp] += 1;
    else counts.none += 1;
  }
  const items = [
    ["Yes", counts.yes],
    ["Maybe", counts.maybe],
    ["No", counts.no],
    ["No reply", counts.none],
  ];
  els.rsvpSummary.innerHTML = items
    .map(([label, count]) => `<li><span class="count">${count}</span><span class="label">${label}</span></li>`)
    .join("");
}

function setHostFeedback(message, isError = false) {
  if (!els.hostFeedback) return;
  els.hostFeedback.textContent = message || "";
  els.hostFeedback.hidden = !message;
  els.hostFeedback.classList.toggle("is-error", Boolean(isError));
}

function seedPreviewReport() {
  const now = new Date().toISOString();
  return [
    { email: "host@example.com", name: "Preview Host", rsvp: "yes", rsvp_updated_at: now, has_account: true, companion_of: null, is_host: true },
    { email: "yes@example.com", name: "Guest Yes", rsvp: "yes", rsvp_updated_at: now, has_account: true, companion_of: null, is_host: false },
    { email: "maybe@example.com", name: "Guest Maybe", rsvp: "maybe", rsvp_updated_at: now, has_account: true, companion_of: null, is_host: false },
    { email: "no@example.com", name: "Guest No", rsvp: "no", rsvp_updated_at: now, has_account: false, companion_of: null, is_host: false },
    { email: "waiting@example.com", name: "Guest Waiting", rsvp: null, rsvp_updated_at: null, has_account: false, companion_of: null, is_host: false },
    { email: null, name: "Guest’s +1", rsvp: "yes", rsvp_updated_at: now, has_account: false, companion_of: "yes@example.com", is_host: false },
  ];
}

function previewRows() {
  if (!previewReportRows) previewReportRows = seedPreviewReport();
  return previewReportRows;
}

function statusOptions(current) {
  return [["", "No reply"], ["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]]
    .map(([value, label]) => `<option value="${value}"${(current || "") === value ? " selected" : ""}>${label}</option>`)
    .join("");
}

function rsvpActionButtons(row, isCompanion) {
  const idAttr = isCompanion
    ? `data-guest-email="${escapeHtml(row.companion_of)}"`
    : `data-email="${escapeHtml(row.email)}"`;
  const setAction = isCompanion ? "companion-rsvp" : "guest-rsvp";
  const clearAction = isCompanion ? "companion-clear-rsvp" : "guest-clear-rsvp";
  const current = row.rsvp || "";
  const buttons = ["yes", "maybe", "no"].map((status) => {
    const selected = current === status;
    return `<button type="button" class="host-rsvp-btn${selected ? " is-selected" : ""}" data-action="${setAction}" data-status="${status}" ${idAttr} aria-pressed="${selected}">${RSVP_LABELS[status]}</button>`;
  }).join("");
  return `<div class="host-rsvp-actions" role="group" aria-label="Set RSVP">${buttons}<button type="button" class="host-rsvp-btn clear" data-action="${clearAction}" ${idAttr}>Clear</button></div>`;
}

function renderGuestRow(row, companion) {
  const status = row.rsvp || "none";
  const badge = RSVP_LABELS[row.rsvp] || "No reply";
  const when = formatWhen(row.rsvp_updated_at);
  const account = !row.email
    ? "Guest placeholder"
    : row.has_account ? "Signed in" : "Hasn’t signed in";
  const sub = [when ? `Updated ${when}` : null, account].filter(Boolean).join(" · ");
  const isCaller = normalizeEmail(row.email) === normalizeEmail(currentUserEmail);
  const lockEmail = Boolean(row.is_host) && isCaller;
  const hostBadge = row.is_host ? '<span class="host-badge">Host</span>' : "";
  const removeControl = row.is_host
    ? '<button type="button" class="btn small danger" disabled aria-disabled="true" title="Host rows cannot be removed">Remove guest</button><span class="host-row-sub">Host rows cannot be removed</span>'
    : `<button type="button" class="btn small danger" data-action="remove-guest" data-email="${escapeHtml(row.email)}">Remove guest</button>`;
  const companionStatus = companion?.rsvp || "";
  const companionWhen = companion ? formatWhen(companion.rsvp_updated_at) : "";
  const companionSub = companion
    ? [companionWhen ? `Updated ${companionWhen}` : null, `Companion of ${row.email}`].filter(Boolean).join(" · ")
    : "No companion yet";

  return `
    <article class="host-row" data-row-email="${escapeHtml(row.email)}">
      <div class="host-row-main">
        <div class="host-row-heading">
          <span class="host-row-name">${escapeHtml(row.name || row.email)}</span>
          ${hostBadge}
          <span class="rsvp-badge ${escapeHtml(status)}">${escapeHtml(badge)}</span>
        </div>
        <div class="host-inline-fields">
          <label>
            Name
            <input type="text" class="host-guest-name" value="${escapeHtml(row.name || "")}" placeholder="Guest name" />
          </label>
          <label>
            Email
            <input type="email" class="host-guest-email" value="${escapeHtml(row.email || "")}" ${lockEmail ? 'readonly aria-readonly="true" title="Your host email cannot be changed"' : ""} />
          </label>
        </div>
        <div class="host-row-sub">${escapeHtml(sub)}</div>
        ${rsvpActionButtons(row, false)}
        <div class="host-row-actions">
          <button type="button" class="btn small" data-action="save-guest" data-email="${escapeHtml(row.email)}">Save guest</button>
          ${removeControl}
        </div>
        <div class="host-companion-editor">
          <h4>Companion</h4>
          <div class="host-inline-fields">
            <label>
              Name
              <input type="text" class="host-companion-name" value="${escapeHtml(companion?.name || "")}" placeholder="Companion name" />
            </label>
            <label>
              RSVP
              <select class="host-companion-status">${statusOptions(companionStatus)}</select>
            </label>
          </div>
          <div class="host-row-sub">${escapeHtml(companionSub)}</div>
          ${companion ? rsvpActionButtons(companion, true) : ""}
          <div class="host-row-actions">
            <button type="button" class="btn small" data-action="save-companion" data-email="${escapeHtml(row.email)}">${companion ? "Save companion" : "Add companion"}</button>
            ${companion ? `
              <button type="button" class="btn small danger" data-action="remove-companion" data-guest-email="${escapeHtml(row.email)}">Remove companion</button>
              <label class="host-promote-label">
                Promote to guest
                <input type="email" class="host-promote-email" placeholder="companion@example.com" />
              </label>
              <button type="button" class="btn small" data-action="promote-companion" data-guest-email="${escapeHtml(row.email)}">Promote</button>
            ` : ""}
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderHostReport(rows) {
  hostReportRows = Array.isArray(rows) ? rows : [];
  renderHostSummary(hostReportRows);

  const query = (els.hostSearch?.value || "").trim().toLowerCase();
  const statusFilter = els.hostFilter?.value || "all";
  const typeFilter = els.hostTypeFilter?.value || "all";
  const companions = new Map();
  for (const row of hostReportRows) {
    if (row.companion_of) companions.set(normalizeEmail(row.companion_of), row);
  }

  const visible = hostReportRows
    .filter((row) => !row.companion_of)
    .filter((guest) => {
      const companion = companions.get(normalizeEmail(guest.email));
      if (typeFilter === "companions" && !companion) return false;
      if (statusFilter !== "all") {
        const guestMatch = (guest.rsvp || "none") === statusFilter;
        const companionMatch = companion && (companion.rsvp || "none") === statusFilter;
        if (!guestMatch && !companionMatch) return false;
      }
      if (query) {
        const haystack = [guest.name, guest.email, companion?.name]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

  els.hostReportList.innerHTML = visible.length
    ? visible
        .map((guest) => renderGuestRow(guest, companions.get(normalizeEmail(guest.email))))
        .join("")
    : '<p class="note">No matching guests.</p>';
}

function hideHostReport() {
  hostReportRows = [];
  els.hostReport.hidden = true;
  els.navHostReport.hidden = true;
  els.app.classList.remove("wide");
}

async function loadHostReport() {
  if (inPreviewMode()) {
    els.hostReport.hidden = false;
    els.navHostReport.hidden = false;
    els.app.classList.add("wide");
    renderHostReport(previewRows());
    return;
  }
  if (!supabase) {
    hideHostReport();
    return;
  }

  const { data: isHost, error: hostError } = await supabase.rpc("i_am_host");
  if (hostError || !isHost) {
    if (hostError) console.error(hostError);
    hideHostReport();
    return;
  }

  const { data, error } = await supabase.rpc("guest_rsvp_report");
  if (error) {
    console.error(error);
    hideHostReport();
    return;
  }

  els.hostReport.hidden = false;
  els.navHostReport.hidden = false;
  els.app.classList.add("wide");
  renderHostReport(Array.isArray(data) ? data : []);
}

async function createGuest(email, name) {
  const cleanName = String(name ?? "").trim();
  const normalized = normalizeEmail(email);
  if (!cleanName) throw new Error("Name is required.");
  if (!isValidEmail(normalized)) throw new Error("Invalid email.");

  if (inPreviewMode()) {
    const rows = previewRows();
    if (rows.some((row) => row.email && normalizeEmail(row.email) === normalized)) {
      throw new Error("Email already on the guest list.");
    }
    rows.push({
      email: normalized,
      name: cleanName,
      rsvp: null,
      rsvp_updated_at: null,
      has_account: false,
      companion_of: null,
      is_host: false,
    });
    renderHostReport(rows);
    return;
  }

  const { error } = await supabase.rpc("host_add_guest", {
    new_email: normalized,
    new_name: cleanName,
  });
  if (error) throw error;
  await loadHostReport();
}

async function updateGuest(originalEmail, newEmail, newName) {
  const cleanName = String(newName ?? "").trim();
  const normalized = normalizeEmail(newEmail);
  if (!cleanName) throw new Error("Name is required.");
  if (!isValidEmail(normalized)) throw new Error("Invalid email.");

  if (inPreviewMode()) {
    const rows = previewRows();
    const target = rows.find(
      (row) => row.email && normalizeEmail(row.email) === normalizeEmail(originalEmail)
    );
    if (!target) throw new Error("Guest not found.");

    const isCaller = normalizeEmail(target.email) === normalizeEmail(currentUserEmail);
    if (isCaller && String(newEmail ?? "").trim() !== target.email) {
      throw new Error("Cannot change your own email.");
    }
    if (
      normalized !== normalizeEmail(target.email) &&
      rows.some((row) => row.email && normalizeEmail(row.email) === normalized)
    ) {
      throw new Error("Email already on the guest list.");
    }

    if (normalized !== normalizeEmail(target.email)) {
      const oldEmail = target.email;
      target.email = normalized;
      target.has_account = false;
      for (const row of rows) {
        if (
          row.companion_of &&
          normalizeEmail(row.companion_of) === normalizeEmail(oldEmail)
        ) {
          row.companion_of = normalized;
        }
      }
    }
    target.name = cleanName;
    renderHostReport(rows);
    return;
  }

  const { error } = await supabase.rpc("host_update_guest", {
    original_email: originalEmail,
    new_email: normalized,
    new_name: cleanName,
  });
  if (error) throw error;
  await loadHostReport();
}

async function removeGuest(email) {
  const rows = inPreviewMode() ? previewRows() : null;
  const target = rows?.find(
    (row) => row.email && normalizeEmail(row.email) === normalizeEmail(email)
  );
  const label = target?.name || email;
  if (!window.confirm(`Remove ${label}? This also removes their RSVP and companion.`)) {
    return false;
  }

  if (inPreviewMode()) {
    if (!target) throw new Error("Guest not found.");
    if (target.is_host) throw new Error("Cannot remove a host.");
    previewReportRows = rows.filter(
      (row) =>
        row !== target &&
        !(
          row.companion_of &&
          normalizeEmail(row.companion_of) === normalizeEmail(target.email)
        )
    );
    renderHostReport(previewReportRows);
    return true;
  }

  const { error } = await supabase.rpc("host_remove_guest", { target_email: email });
  if (error) throw error;
  await loadHostReport();
  return true;
}

async function setGuestRsvp(email, status) {
  const normalizedStatus = normalizeStatus(status);
  if (!isValidStatus(normalizedStatus)) throw new Error("Invalid RSVP.");

  if (inPreviewMode()) {
    const rows = previewRows();
    const target = rows.find(
      (row) => row.email && normalizeEmail(row.email) === normalizeEmail(email)
    );
    if (!target) throw new Error("Guest not found.");
    target.rsvp = normalizedStatus;
    target.rsvp_updated_at = normalizedStatus ? new Date().toISOString() : null;
    renderHostReport(rows);
    return;
  }

  const { error } = await supabase.rpc("host_set_rsvp", {
    target_email: email,
    new_status: normalizedStatus,
    is_companion: false,
  });
  if (error) throw error;
  await loadHostReport();
}

async function setCompanionRsvp(parentEmail, status) {
  const normalizedStatus = normalizeStatus(status);
  if (!isValidStatus(normalizedStatus)) throw new Error("Invalid RSVP.");

  if (inPreviewMode()) {
    const rows = previewRows();
    const companion = rows.find(
      (row) =>
        row.companion_of &&
        normalizeEmail(row.companion_of) === normalizeEmail(parentEmail)
    );
    if (!companion) throw new Error("Companion not found.");
    companion.rsvp = normalizedStatus;
    companion.rsvp_updated_at = new Date().toISOString();
    renderHostReport(rows);
    return;
  }

  const { error } = await supabase.rpc("host_set_rsvp", {
    target_email: parentEmail,
    new_status: normalizedStatus,
    is_companion: true,
  });
  if (error) throw error;
  await loadHostReport();
}

async function upsertCompanion(parentEmail, name, statusValue) {
  const cleanName = String(name ?? "").trim();
  const status = normalizeStatus(statusValue);
  if (!cleanName) throw new Error("Name is required.");
  if (!isValidStatus(status)) throw new Error("Invalid RSVP.");

  if (inPreviewMode()) {
    const rows = previewRows();
    const parent = rows.find(
      (row) => row.email && normalizeEmail(row.email) === normalizeEmail(parentEmail)
    );
    if (!parent) throw new Error("Guest not found.");

    const companion = rows.find(
      (row) =>
        row.companion_of &&
        normalizeEmail(row.companion_of) === normalizeEmail(parent.email)
    );
    const now = new Date().toISOString();
    if (companion) {
      companion.name = cleanName;
      companion.rsvp = status;
      companion.rsvp_updated_at = now;
    } else {
      rows.push({
        email: null,
        name: cleanName,
        rsvp: status,
        rsvp_updated_at: now,
        has_account: false,
        companion_of: parent.email,
        is_host: false,
      });
    }
    renderHostReport(rows);
    return;
  }

  const { error } = await supabase.rpc("host_upsert_companion", {
    parent_email: parentEmail,
    companion_name: cleanName,
    new_status: status,
  });
  if (error) throw error;
  await loadHostReport();
}

async function removeCompanion(parentEmail) {
  if (!window.confirm("Remove this companion?")) return false;

  if (inPreviewMode()) {
    const rows = previewRows();
    previewReportRows = rows.filter(
      (row) =>
        !(
          row.companion_of &&
          normalizeEmail(row.companion_of) === normalizeEmail(parentEmail)
        )
    );
    renderHostReport(previewReportRows);
    return true;
  }

  const { error } = await supabase.rpc("host_remove_companion", {
    parent_email: parentEmail,
  });
  if (error) throw error;
  await loadHostReport();
  return true;
}

async function promoteCompanion(parentEmail, newEmail) {
  const normalized = normalizeEmail(newEmail);
  if (!isValidEmail(normalized)) throw new Error("Invalid email.");

  if (inPreviewMode()) {
    const rows = previewRows();
    const companion = rows.find(
      (row) =>
        row.companion_of &&
        normalizeEmail(row.companion_of) === normalizeEmail(parentEmail)
    );
    if (!companion) throw new Error("Companion not found.");
    if (rows.some((row) => row.email && normalizeEmail(row.email) === normalized)) {
      throw new Error("Email already on the guest list.");
    }

    rows.push({
      email: normalized,
      name: companion.name,
      rsvp: companion.rsvp,
      rsvp_updated_at: companion.rsvp_updated_at,
      has_account: false,
      companion_of: null,
      is_host: false,
    });
    previewReportRows = rows.filter((row) => row !== companion);
    renderHostReport(previewReportRows);
    return;
  }

  const { error } = await supabase.rpc("host_promote_companion", {
    parent_email: parentEmail,
    new_email: normalized,
  });
  if (error) throw error;
  await loadHostReport();
}

async function onHostAddGuest(event) {
  event.preventDefault();
  try {
    await createGuest(els.hostAddEmail.value, els.hostAddName.value);
    els.hostAddForm.reset();
    setHostFeedback("Guest added.");
  } catch (error) {
    setHostFeedback(error?.message || "Couldn’t add guest.", true);
  }
}

async function onHostListClick(event) {
  const button = event.target.closest("button[data-action]");
  if (!button || !els.hostReportList.contains(button)) return;

  const action = button.dataset.action;
  const rowEl = button.closest(".host-row");
  button.disabled = true;
  try {
    if (action === "save-guest") {
      await updateGuest(
        button.dataset.email,
        rowEl.querySelector(".host-guest-email").value,
        rowEl.querySelector(".host-guest-name").value
      );
      setHostFeedback("Guest saved.");
    } else if (action === "remove-guest") {
      if (await removeGuest(button.dataset.email)) setHostFeedback("Guest removed.");
    } else if (action === "guest-rsvp") {
      await setGuestRsvp(button.dataset.email, button.dataset.status);
      setHostFeedback("RSVP updated.");
    } else if (action === "guest-clear-rsvp") {
      await setGuestRsvp(button.dataset.email, null);
      setHostFeedback("RSVP cleared.");
    } else if (action === "save-companion") {
      await upsertCompanion(
        button.dataset.email,
        rowEl.querySelector(".host-companion-name").value,
        rowEl.querySelector(".host-companion-status").value
      );
      setHostFeedback("Companion saved.");
    } else if (action === "remove-companion") {
      if (await removeCompanion(button.dataset.guestEmail)) {
        setHostFeedback("Companion removed.");
      }
    } else if (action === "companion-rsvp") {
      await setCompanionRsvp(button.dataset.guestEmail, button.dataset.status);
      setHostFeedback("RSVP updated.");
    } else if (action === "companion-clear-rsvp") {
      await setCompanionRsvp(button.dataset.guestEmail, null);
      setHostFeedback("RSVP cleared.");
    } else if (action === "promote-companion") {
      await promoteCompanion(
        button.dataset.guestEmail,
        rowEl.querySelector(".host-promote-email").value
      );
      setHostFeedback("Companion promoted to invited guest.");
    }
  } catch (error) {
    setHostFeedback(error?.message || "Something went wrong.", true);
  } finally {
    button.disabled = false;
  }
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function downloadHostCsv() {
  const header = [
    "name",
    "email",
    "rsvp",
    "rsvp_updated_at",
    "has_account",
    "companion_of",
    "is_host",
  ];
  const lines = [
    header.join(","),
    ...hostReportRows.map((row) =>
      [
        csvCell(row.name || ""),
        csvCell(row.email || ""),
        csvCell(row.rsvp || "no reply"),
        csvCell(row.rsvp_updated_at || ""),
        csvCell(row.has_account ? "yes" : "no"),
        csvCell(row.companion_of || ""),
        csvCell(row.is_host ? "yes" : "no"),
      ].join(",")
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "bcv2027-rsvps.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function loadPrivateContent() {
  setupWhatsApp();
  loadRsvp();
  loadHostReport();
}

function resetGateFields() {
  pendingEmail = "";
  els.emailInput.value = "";
  clearPasswordFields();
}

function showGate() {
  recoveryMode = false;
  currentUserEmail = "";
  els.app.hidden = true;
  els.gate.hidden = false;
  resetGateFields();
  setAuthMode("signup");
  showGateStep("email");
  setStatus("");
}

function showRecovery() {
  recoveryMode = true;
  els.app.hidden = true;
  els.gate.hidden = false;
  showGateStep("reset");
  setStatus("Your reset link is ready.", "success");
  els.resetPassword.focus();
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function humorousCheck() {
  const line = CHECK_LINES[Math.floor(Math.random() * CHECK_LINES.length)];
  setStatus(line, "checking");
  await sleep(900 + Math.random() * 700);
}

async function onEmailSubmit(event) {
  event.preventDefault();
  if (!supabase) return;

  const email = els.emailInput.value.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    setStatus("That doesn’t look like an email. Try again?", "error");
    return;
  }

  const submit = els.emailForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    await humorousCheck();

    const { data, error } = await supabase.rpc("is_email_allowed", {
      check_email: email,
    });

    if (error) {
      console.error(error);
      setStatus(
        "The bouncer’s radio crackled. Couldn’t check the list — try again in a moment.",
        "error"
      );
      return;
    }

    if (!data) {
      showGateStep("denied");
      setStatus("");
      return;
    }

    pendingEmail = email;
    els.allowedEmailLabel.textContent = email;
    setAuthMode("signup");
    showGateStep("password");
    setStatus("You’re on the list. First visit? Create a password. Returning? Sign in.", "success");
    els.passwordInput.focus();
  } finally {
    submit.disabled = false;
  }
}

function isExistingAccount(data) {
  return Boolean(data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0);
}

async function onPasswordSubmit(event) {
  event.preventDefault();
  if (!supabase || !pendingEmail) return;

  const password = els.passwordInput.value;
  const confirm = els.passwordConfirm.value;

  if (password.length < MIN_PASSWORD) {
    setStatus(`Password needs at least ${MIN_PASSWORD} characters.`, "error");
    return;
  }

  if (authMode === "signup" && password !== confirm) {
    setStatus("Those passwords don’t match — one more time?", "error");
    return;
  }

  els.passwordSubmit.disabled = true;
  setStatus(authMode === "signup" ? "Sewing your mask…" : "Parting the curtains…", "checking");

  try {
    if (authMode === "signup") {
      const { data, error } = await supabase.auth.signUp({
        email: pendingEmail,
        password,
        options: { emailRedirectTo: AUTH_REDIRECT_URL },
      });

      if (error) {
        if (/already|registered|exists/i.test(error.message)) {
          setAuthMode("signin");
          setStatus("This email already has an account. Sign in or reset your password.", "error");
          return;
        }
        if (/guest list|not on/i.test(error.message)) {
          showGateStep("denied");
          setStatus("");
          return;
        }
        setStatus("We couldn’t create the account. Please try again in a moment.", "error");
        return;
      }

      if (isExistingAccount(data)) {
        setAuthMode("signin");
        setStatus("This email already has an account. Sign in or reset your password.", "error");
        return;
      }

      if (!data.session) {
        setAuthMode("signin");
        setStatus("Check your inbox to confirm your email, then sign in here.", "success");
        return;
      }

      showApp(data.session);
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: pendingEmail,
      password,
    });

    if (error) {
      if (/email not confirmed/i.test(error.message)) {
        setStatus("Your password may be correct, but your email still needs confirmation. Check your inbox or resend the confirmation.", "error");
      } else if (/invalid login credentials/i.test(error.message)) {
        setStatus("That email and password combination didn’t work. Try again or reset your password.", "error");
      } else {
        setStatus("We couldn’t sign you in just now. Please try again in a moment.", "error");
      }
      return;
    }

    showApp(data.session);
  } finally {
    els.passwordSubmit.disabled = false;
  }
}

async function onForgotPassword() {
  if (!supabase || !pendingEmail) return;

  els.forgotPassword.disabled = true;
  setStatus("Preparing your password reset email…", "checking");
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(pendingEmail, {
      redirectTo: AUTH_REDIRECT_URL,
    });
    if (error) {
      setStatus("We couldn’t send a reset email just now. Please wait a moment and try again.", "error");
      return;
    }
    setStatus("If this address has an account, a password reset link is on its way. Check spam too.", "success");
  } finally {
    els.forgotPassword.disabled = false;
  }
}

async function onResendConfirmation() {
  if (!supabase || !pendingEmail) return;

  els.resendConfirmation.disabled = true;
  setStatus("Sending a fresh confirmation email…", "checking");
  try {
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: pendingEmail,
      options: { emailRedirectTo: AUTH_REDIRECT_URL },
    });
    if (error) {
      setStatus("We couldn’t resend the confirmation just now. Please wait a moment and try again.", "error");
      return;
    }
    setStatus("A fresh confirmation email is on its way. Check spam too.", "success");
  } finally {
    els.resendConfirmation.disabled = false;
  }
}

async function onResetSubmit(event) {
  event.preventDefault();
  if (!supabase || !recoveryMode) return;

  const password = els.resetPassword.value;
  const confirm = els.resetPasswordConfirm.value;

  if (password.length < MIN_PASSWORD) {
    setStatus(`Password needs at least ${MIN_PASSWORD} characters.`, "error");
    return;
  }
  if (password !== confirm) {
    setStatus("Those passwords don’t match — one more time?", "error");
    return;
  }

  els.resetSubmit.disabled = true;
  setStatus("Saving your new password…", "checking");
  try {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setStatus("This reset link may have expired. Request a new one and try again.", "error");
      return;
    }

    recoveryMode = false;
    clearAuthUrl();
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      showApp(session);
    } else {
      showGate();
      setStatus("Password updated. Sign in with your new password.", "success");
    }
  } finally {
    els.resetSubmit.disabled = false;
  }
}

function backToEmail() {
  pendingEmail = "";
  els.passwordInput.value = "";
  els.passwordConfirm.value = "";
  showGateStep("email");
  setStatus("");
  els.emailInput.focus();
}

function attachEventListeners() {
  els.emailForm.addEventListener("submit", onEmailSubmit);
  els.passwordForm.addEventListener("submit", onPasswordSubmit);
  els.resetForm.addEventListener("submit", onResetSubmit);
  els.modeSignup.addEventListener("click", () => setAuthMode("signup"));
  els.modeSignin.addEventListener("click", () => setAuthMode("signin"));
  els.forgotPassword.addEventListener("click", onForgotPassword);
  els.resendConfirmation.addEventListener("click", onResendConfirmation);
  els.backToEmail.addEventListener("click", (event) => {
    event.preventDefault();
    backToEmail();
  });
  els.tryAnother.addEventListener("click", backToEmail);
  els.signOut.addEventListener("click", async () => {
    if (supabase) await supabase.auth.signOut();
  });
  els.rsvpChoices.forEach((button) => {
    button.addEventListener("click", () => saveRsvp(button.dataset.rsvp));
  });
  els.downloadRsvpCsv.addEventListener("click", downloadHostCsv);
  els.hostAddForm.addEventListener("submit", onHostAddGuest);
  els.hostSearch.addEventListener("input", () => renderHostReport(hostReportRows));
  els.hostFilter.addEventListener("change", () => renderHostReport(hostReportRows));
  els.hostTypeFilter.addEventListener("change", () => renderHostReport(hostReportRows));
  els.hostReportList.addEventListener("click", onHostListClick);
}

async function init() {
  if (isLocalPreview()) {
    els.setupBanner.hidden = true;
    els.gate.hidden = true;
    els.app.hidden = false;
    currentUserEmail = "host@example.com";
    els.userEmail.textContent = "preview (not signed in)";
    els.signOut.hidden = true;
    attachEventListeners();
    loadPrivateContent();
    return;
  }

  if (!configReady()) {
    els.setupBanner.hidden = false;
    els.gate.hidden = true;
    els.app.hidden = true;
    return;
  }

  els.setupBanner.hidden = true;
  const recoveryCallback = hasRecoveryToken();
  supabase = createClient(
    window.BCV_CONFIG.supabaseUrl,
    window.BCV_CONFIG.supabaseAnonKey
  );
  attachEventListeners();

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY" && session) {
      showRecovery();
    } else if (event === "SIGNED_OUT") {
      showGate();
    } else if (session && !recoveryMode) {
      showApp(session);
    }
  });

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if ((recoveryMode || recoveryCallback) && session) {
    showRecovery();
  } else if (session) {
    showApp(session);
  } else {
    showGate();
    const linkError = authLinkError();
    if (linkError || recoveryCallback) {
      clearAuthUrl();
      setStatus("That email link has expired or was already used. Request a fresh link and try again.", "error");
    }
  }
}

init().catch((error) => {
  console.error(error);
  setStatus("Something went sideways loading the gate.", "error");
});
