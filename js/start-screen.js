// Paint — the start screen.
//
// A full-screen ink sheet over the studio: the seal and wordmark at top left,
// five page templates (single column on phone, two columns on tablet), the
// three most recent pages, and Import / Continue in the footer. Choosing a
// template or recent page is handed to the studio, which opens the page and
// closes this screen.

import { normalizePage } from "./page.js";
import { DESIGN_TEMPLATES, PAGE_TEMPLATES } from "./templates.js";
import { RECENT_CARDS, formatEditedTime } from "./recents.js";
import { defaultTokens } from "./ui-model.js";

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function tokenColors(tokens) {
  const colors = (tokens && tokens.color) || {};
  const radius = (tokens && tokens.radius) || {};
  return {
    canvas: colors.canvas || "#f4eee1",
    paper: colors.paper || "#ffffff",
    ink: colors.ink || "#1b1a18",
    muted: colors.muted || "#78716a",
    line: colors.line || "#e2dacb",
    accent: colors.accent || "#b33a2b",
    ai: colors.ai || "#4a6fa5",
    md: Number.isFinite(Number(radius.md)) ? Math.max(2, Math.min(14, Number(radius.md))) : 10,
    sm: Number.isFinite(Number(radius.sm)) ? Math.max(1, Math.min(8, Number(radius.sm))) : 6,
  };
}

function blankSizePreview(template, t, thin) {
  switch (template.id) {
    case "phone":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="55" y="4" width="50" height="104" rx="9" fill="${t.ink}"/>
          <rect x="58" y="8" width="44" height="94" rx="6.5" fill="${t.canvas}"/>
          <rect x="70" y="12" width="20" height="3" rx="1.5" fill="${t.muted}" opacity="0.55"/>
          <rect x="64" y="24" width="32" height="62" rx="${t.sm}" fill="${t.paper}" ${thin}/>
          <circle cx="80" cy="96" r="2.4" fill="${t.line}"/>
        </svg>`;
    case "desktop":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="10" y="13" width="140" height="86" rx="${t.sm}" fill="${t.paper}" ${thin}/>
          <rect x="10" y="13" width="140" height="14" rx="${t.sm}" fill="${t.canvas}"/>
          <circle cx="20" cy="20" r="2" fill="${t.accent}"/>
          <circle cx="27" cy="20" r="2" fill="${t.muted}" opacity="0.5"/>
          <circle cx="34" cy="20" r="2" fill="${t.line}"/>
          <rect x="18" y="33" width="124" height="58" rx="3" fill="${t.canvas}" stroke="${t.line}" stroke-width="0.8"/>
        </svg>`;
    case "poster":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="47" y="5" width="66" height="102" rx="2" fill="${t.paper}" ${thin}/>
          <path d="M47 95h66" stroke="${t.line}" stroke-width="0.8"/>
        </svg>`;
    case "sketchbook":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="37" y="12" width="86" height="90" rx="2" fill="${t.paper}" ${thin}/>
          <g fill="none" stroke="${t.muted}" stroke-width="1.4" opacity="0.75">
            <circle cx="34" cy="23" r="2.3"/>
            <circle cx="34" cy="37" r="2.3"/>
            <circle cx="34" cy="51" r="2.3"/>
            <circle cx="34" cy="65" r="2.3"/>
            <circle cx="34" cy="79" r="2.3"/>
            <circle cx="34" cy="93" r="2.3"/>
          </g>
        </svg>`;
    case "blank":
    default:
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="43" y="6" width="74" height="100" rx="2" fill="${t.paper}" ${thin}/>
          <path d="M102 6v18h15" fill="none" stroke="${t.line}" stroke-width="1"/>
        </svg>`;
  }
}

function templatePreview(template, tokens) {
  const t = tokenColors(tokens);
  const thin = `stroke="${t.line}" stroke-width="1"`;
  if (template.kind !== "design") return blankSizePreview(template, t, thin);
  switch (template.preview || template.id) {
    case "phone":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="55" y="4" width="50" height="104" rx="9" fill="${t.ink}"/>
          <rect x="58" y="8" width="44" height="94" rx="6.5" fill="${t.canvas}"/>
          <rect x="70" y="12" width="20" height="3" rx="1.5" fill="${t.muted}" opacity="0.55"/>
          <rect x="64" y="22" width="32" height="7" rx="${t.sm}" fill="${t.paper}" ${thin}/>
          <rect x="64" y="34" width="14" height="16" rx="3" fill="${t.paper}" ${thin}/>
          <rect x="82" y="34" width="14" height="16" rx="3" fill="${t.paper}" ${thin}/>
          <rect x="64" y="55" width="32" height="12" rx="${t.sm}" fill="${t.accent}"/>
          <rect x="64" y="73" width="24" height="4" rx="2" fill="${t.ink}" opacity="0.65"/>
          <rect x="64" y="81" width="30" height="3" rx="1.5" fill="${t.muted}" opacity="0.45"/>
          <circle cx="68" cy="94" r="2.5" fill="${t.accent}"/>
          <circle cx="80" cy="94" r="2.5" fill="${t.muted}" opacity="0.5"/>
          <circle cx="92" cy="94" r="2.5" fill="${t.muted}" opacity="0.5"/>
        </svg>`;
    case "desktop":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="10" y="13" width="140" height="86" rx="${t.sm}" fill="${t.paper}" ${thin}/>
          <rect x="10" y="13" width="140" height="14" rx="${t.sm}" fill="${t.canvas}"/>
          <circle cx="20" cy="20" r="2" fill="${t.accent}"/>
          <circle cx="27" cy="20" r="2" fill="${t.muted}" opacity="0.5"/>
          <circle cx="34" cy="20" r="2" fill="${t.line}"/>
          <rect x="10" y="27" width="36" height="72" fill="${t.canvas}" opacity="0.75"/>
          <rect x="17" y="35" width="22" height="4" rx="1.5" fill="${t.ink}" opacity="0.7"/>
          <rect x="17" y="44" width="16" height="3" rx="1.5" fill="${t.muted}" opacity="0.45"/>
          <rect x="17" y="51" width="20" height="3" rx="1.5" fill="${t.muted}" opacity="0.45"/>
          <rect x="55" y="34" width="54" height="8" rx="2" fill="${t.ink}"/>
          <rect x="55" y="47" width="82" height="4" rx="2" fill="${t.muted}" opacity="0.45"/>
          <rect x="55" y="55" width="64" height="4" rx="2" fill="${t.muted}" opacity="0.35"/>
          <rect x="55" y="68" width="38" height="14" rx="3" fill="${t.canvas}" ${thin}/>
          <rect x="99" y="68" width="38" height="14" rx="3" fill="${t.canvas}" ${thin}/>
          <rect x="55" y="87" width="28" height="7" rx="3.5" fill="${t.accent}"/>
        </svg>`;
    case "poster":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="47" y="5" width="66" height="102" rx="2" fill="${t.canvas}" ${thin}/>
          <circle cx="80" cy="43" r="21" fill="${t.accent}"/>
          <path d="M56 62h48" stroke="${t.ink}" stroke-width="0.8" opacity="0.25"/>
          <rect x="56" y="71" width="48" height="5" rx="1" fill="${t.ink}"/>
          <rect x="56" y="81" width="30" height="4" rx="1" fill="${t.muted}" opacity="0.65"/>
          <rect x="56" y="90" width="40" height="2.5" rx="1" fill="${t.line}"/>
          <rect x="56" y="96" width="22" height="2.5" rx="1" fill="${t.ai}" opacity="0.7"/>
        </svg>`;
    case "sketchbook":
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="37" y="12" width="86" height="90" rx="2" fill="${t.canvas}" ${thin}/>
          <g fill="none" stroke="${t.muted}" stroke-width="1.4" opacity="0.75">
            <circle cx="34" cy="23" r="2.3"/>
            <circle cx="34" cy="37" r="2.3"/>
            <circle cx="34" cy="51" r="2.3"/>
            <circle cx="34" cy="65" r="2.3"/>
            <circle cx="34" cy="79" r="2.3"/>
            <circle cx="34" cy="93" r="2.3"/>
          </g>
          <path d="M52 78c12-25 30-41 46-33 9 5 3 21-9 24-14 3-25-10-23-26" fill="none" stroke="${t.ink}" stroke-width="2" stroke-linecap="round" opacity="0.82"/>
          <path d="M60 62c12-5 25-2 34 6" fill="none" stroke="${t.ai}" stroke-width="1.3" stroke-linecap="round" opacity="0.6"/>
          <circle cx="110" cy="52" r="4.5" fill="${t.accent}"/>
        </svg>`;
    case "blank":
    default:
      return `
        <svg class="start-thumb" viewBox="0 0 160 112" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          <rect x="45" y="6" width="70" height="100" rx="2" fill="${t.canvas}" ${thin}/>
          <path d="M57 82c8-18 17-28 29-34 8-4 16 1 12 9-5 10-21 17-33 16" fill="none" stroke="${t.ink}" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
          <path d="M92 30c6-4 13 1 9 8" fill="none" stroke="${t.accent}" stroke-width="2" stroke-linecap="round"/>
          <circle cx="101" cy="86" r="4.5" fill="${t.accent}"/>
          <path d="M58 24h24" stroke="${t.muted}" stroke-width="1.2" stroke-linecap="round" opacity="0.45"/>
        </svg>`;
  }
}

function recentIcon(tokens) {
  const t = tokenColors(tokens);
  return `
    <svg viewBox="0 0 40 48" width="28" height="34" aria-hidden="true">
      <rect x="5" y="3" width="30" height="42" rx="2" fill="${t.canvas}" stroke="${t.line}"/>
      <rect x="11" y="12" width="18" height="3" rx="1.5" fill="${t.accent}"/>
      <rect x="11" y="21" width="14" height="2.5" rx="1.25" fill="${t.muted}" opacity="0.6"/>
      <rect x="11" y="28" width="16" height="2.5" rx="1.25" fill="${t.muted}" opacity="0.4"/>
    </svg>`;
}

function templateCard(template, tokens) {
  const kind = template.kind === "design" ? "design" : "size";
  return `
    <button class="start-template" type="button" data-template-id="${escapeHtml(template.id)}" data-template-kind="${kind}">
      <span class="start-preview" aria-hidden="true">${templatePreview(template, tokens)}</span>
      <span class="start-card-meta">
        <span class="start-card-name">${escapeHtml(template.name)}</span>
        <span class="start-card-size">${template.width} × ${template.height} px</span>
      </span>
    </button>`;
}

export function initStartScreen(options = {}) {
  const root = $("start-screen");
  const templatesEl = $("start-templates");
  const designsEl = $("start-designs");
  const recentEl = $("start-recent");
  const importButton = $("start-import");
  const continueButton = $("start-continue");
  const fileInput = $("start-file-open");
  if (!root || !templatesEl || !recentEl) {
    return {
      open() {},
      close() {},
      isOpen: () => false,
      renderRecent() {},
    };
  }

  const tokens = defaultTokens();
  let shown = false;
  let currentRecents = [];
  let lastFocus = null;

  const tabButtons = [...root.querySelectorAll("[data-start-tab]")];
  const sizePanel = $("start-panel-sizes");
  const designPanel = $("start-panel-designs");

  function selectTab(name) {
    const next = name === "designs" ? "designs" : "sizes";
    for (const button of tabButtons) {
      const on = button.dataset.startTab === next;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-selected", String(on));
    }
    if (sizePanel) sizePanel.hidden = next !== "sizes";
    if (designPanel) designPanel.hidden = next !== "designs";
  }

  for (const button of tabButtons) {
    button.addEventListener("click", () => selectTab(button.dataset.startTab));
  }

  templatesEl.innerHTML = PAGE_TEMPLATES.map((template) => templateCard(template, tokens)).join("");
  templatesEl.addEventListener("click", (event) => {
    const card = event.target.closest("[data-template-id]");
    if (!card) return;
    const template = PAGE_TEMPLATES.find((item) => item.id === card.dataset.templateId);
    if (template && typeof options.onTemplate === "function") options.onTemplate(template);
  });

  if (designsEl) {
    designsEl.innerHTML = DESIGN_TEMPLATES.map((template) => templateCard(template, tokens)).join("");
    designsEl.addEventListener("click", (event) => {
      const card = event.target.closest("[data-template-id]");
      if (!card) return;
      const template = DESIGN_TEMPLATES.find((item) => item.id === card.dataset.templateId);
      if (template && typeof options.onTemplate === "function") options.onTemplate(template);
    });
  }

  function renderRecentList(list) {
    currentRecents = Array.isArray(list) ? list.slice(0, RECENT_CARDS) : [];
    if (!currentRecents.length) {
      recentEl.innerHTML = `<p class="start-recent-empty">No recent pages yet. Choose a page size or template design above to begin.</p>`;
      return;
    }
    recentEl.innerHTML = currentRecents
      .map((entry) => {
        const name = escapeHtml(entry.name);
        const size = `${Math.round(entry.width)} × ${Math.round(entry.height)} px`;
        const edited = escapeHtml(formatEditedTime(entry.at));
        return `
          <button class="start-recent-card" type="button" data-recent-id="${escapeHtml(entry.id)}" title="Open ${name}">
            <span class="start-recent-icon" aria-hidden="true">${recentIcon(tokens)}</span>
            <span class="start-recent-meta">
              <span class="start-recent-name">${name}</span>
              <span class="start-recent-size">${size}</span>
              <span class="start-recent-time">Edited ${edited}</span>
            </span>
          </button>`;
      })
      .join("");
  }

  recentEl.addEventListener("click", (event) => {
    const card = event.target.closest("[data-recent-id]");
    if (!card) return;
    const entry = currentRecents.find((item) => item.id === card.dataset.recentId);
    if (entry && typeof options.onRecent === "function") options.onRecent(entry);
  });

  if (importButton && fileInput) {
    importButton.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const text = await file.text();
        const doc = normalizePage(JSON.parse(text), { repair: false });
        if (typeof options.onImport === "function") options.onImport(doc, file.name);
      } catch (error) {
        const message = error.message || "That file could not be read.";
        if (typeof options.onError === "function") options.onError(message);
      }
    });
  }

  if (continueButton) {
    continueButton.addEventListener("click", () => {
      if (typeof options.onContinue === "function") options.onContinue();
    });
  }

  function syncContinueAction() {
    if (!continueButton) return;
    const current = typeof options.getCurrentPageName === "function" ? options.getCurrentPageName() : null;
    const hasPage = typeof current === "string" && current.trim() !== "";
    continueButton.textContent = hasPage ? `Back to ${current.trim()}` : "Continue";
    continueButton.classList.toggle("accent", !hasPage);
    continueButton.classList.toggle("ghost", hasPage);
    continueButton.setAttribute("aria-label", hasPage ? `Back to ${current.trim()}` : "Continue with a blank page");
  }

  function openScreen() {
    renderRecentList(typeof options.getRecentPages === "function" ? options.getRecentPages() : []);
    syncContinueAction();
    selectTab("sizes");
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    shown = true;
    document.body.classList.add("start-open");
    requestAnimationFrame(() => root.focus({ preventScroll: true }));
  }

  function closeScreen() {
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    shown = false;
    document.body.classList.remove("start-open");
    const restore = lastFocus;
    lastFocus = null;
    if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
      restore.focus({ preventScroll: true });
    }
  }

  root.hidden = true;
  root.setAttribute("aria-hidden", "true");
  renderRecentList([]);

  return {
    open: openScreen,
    close: closeScreen,
    isOpen: () => shown,
    renderRecent(list) {
      if (typeof list !== "undefined") renderRecentList(list);
    },
  };
}
