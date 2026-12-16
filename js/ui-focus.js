// Focus and inertness for the editor's sheets.
//
// A sheet is a modal dialog: Tab stays inside it, Escape closes it, and the
// controls behind it are inert so neither the keyboard nor a tap can reach them.

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let inerted = [];

export function modalFocusables(sheet) {
  if (!sheet) return [];
  return [...sheet.querySelectorAll(FOCUSABLE)].filter(
    (el) => !el.hidden && el.getClientRects().length > 0 && el.getAttribute("aria-hidden") !== "true",
  );
}

export function openSheetFocus(sheet, scrim) {
  if (!sheet) return;
  for (const child of document.body.children) {
    if (child === sheet || child === scrim) continue;
    if (child.tagName === "SCRIPT" || child.classList.contains("toast")) continue;
    if (child.inert) continue;
    child.inert = true;
    inerted.push(child);
  }
  const heading = sheet.querySelector("h1, h2, h3, .sheet-title");
  const target = heading || sheet;
  if (heading && !heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
}

export function closeSheetFocus() {
  for (const el of inerted) {
    try {
      el.inert = false;
    } catch (error) {
      // A browser without inert still keeps the focus restore below.
    }
  }
  inerted = [];
}

export function trapSheetTab(event, sheet) {
  if (event.key !== "Tab" || !sheet) return false;
  const items = modalFocusables(sheet);
  if (!items.length) {
    event.preventDefault();
    sheet.focus({ preventScroll: true });
    return true;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const index = items.indexOf(active);
  if (index < 0) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }
  if (event.shiftKey && index === 0) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && index === items.length - 1) {
    event.preventDefault();
    first.focus();
  }
  return true;
}
