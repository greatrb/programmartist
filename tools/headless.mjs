// Paint — the headless checks.
//
// Runs tests.html in Chromium with no screen, then drives the studio itself:
// an agent stroke must repaint the paper and be saved, and a PDF must come out
// whole. Exits 1 on any failure, so Actions says so.
//
// It parses every module first, because a module that does not parse takes the
// whole page down and tests.html could not report it.

import { chromium } from "playwright";
import { startServer } from "./static-server.mjs";
import { checkSyntax } from "./syntax.mjs";

let failed = 0;

function check(name, condition) {
  if (condition) {
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}`);
  }
}

const syntax = await checkSyntax(process.cwd());
for (const problem of syntax.failures) console.log(`  ${problem}`);
check(`every module parses (${syntax.checked})`, syntax.failures.length === 0);

const base = await startServer(process.cwd(), 0);
const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();

const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") pageErrors.push(message.text());
});

try {
  await page.goto(`${base.url}/tests.html`, { waitUntil: "load" });
  await page.waitForSelector("body[data-tests]", { timeout: 180000 });
  const suite = await page.evaluate(() => window.__paintTests || { passed: 0, failed: 1 });
  console.log(`tests.html: ${suite.passed} passed, ${suite.failed} failed.`);
  for (const line of await page.locator(".fail").allTextContents()) console.log(`  ${line}`);
  failed += suite.failed;

  await page.goto(`${base.url}/index.html`, { waitUntil: "load" });
  await page.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });

  const startState = await page.evaluate(() => {
    const screen = document.getElementById("start-screen");
    const cards = [...document.querySelectorAll("#start-templates .start-template")];
    return {
      visible: Boolean(screen && !screen.hidden),
      tagline: screen ? screen.textContent.includes("One page, two tools") : false,
      seal: Boolean(screen && screen.querySelector(".start-brand .seal")),
      wordmark: screen?.querySelector(".start-brand .wordmark")?.textContent.trim() || "",
      names: cards.map((card) => card.querySelector(".start-card-name")?.textContent || ""),
      hasSizes: cards.every((card) => /\d+ × \d+ px/.test(card.textContent)),
      previews: cards.every((card) => Boolean(card.querySelector("svg.start-thumb"))),
      recentTitle: Boolean(document.getElementById("start-recent-title")?.textContent.includes("Recent pages")),
      tabs: [...document.querySelectorAll("#start-tabs [data-start-tab]")].map((tab) => tab.textContent.trim()),
      designCards: document.querySelectorAll("#start-designs .start-template").length,
      designsHidden: Boolean(document.getElementById("start-panel-designs")?.hidden),
      importButton: document.getElementById("start-import")?.textContent.trim() === "Import a page…",
      continueButton: document.getElementById("start-continue")?.textContent.trim() === "Continue",
    };
  });
  check(
    "a first run opens onto the start screen with page sizes, a Template designs tab, recent pages and footer actions",
    startState.visible &&
      startState.tagline &&
      startState.seal &&
      startState.wordmark === "ProgrammArtist" &&
      startState.names.join(", ") === "Blank paper, Phone screen, Desktop page, Poster, Sketchbook" &&
      startState.hasSizes &&
      startState.previews &&
      startState.tabs.join(", ") === "Page sizes, Template designs" &&
      startState.designCards >= 1 &&
      startState.designsHidden &&
      startState.recentTitle &&
      startState.importButton &&
      startState.continueButton,
  );

  await page.click('#start-templates [data-template-id="phone"]');
  await page.waitForFunction(
    () => {
      const doc = window.paint.store.doc;
      const screen = document.getElementById("start-screen");
      return (
        Boolean(screen) &&
        screen.hidden === true &&
        doc.name === "Phone screen" &&
        doc.canvas.width === 390 &&
        doc.canvas.height === 844 &&
        doc.screens[0].width === 390 &&
        doc.screens[0].height === 844
      );
    },
    null,
    { timeout: 6000 },
  );
  const templateState = await page.evaluate(() => {
    const doc = window.paint.store.doc;
    return {
      linked: Boolean(doc.sizing && doc.sizing.linked === true),
      screenId: doc.screens[0].id,
      nodes: doc.screens[0].nodes.length,
      strokes: doc.strokes.length,
    };
  });
  check(
    "choosing a page-size template creates a linked blank page and closes the start screen",
    templateState.linked &&
      templateState.screenId === "screen-1" &&
      templateState.nodes === 0 &&
      templateState.strokes === 0,
  );

  const brandCheck = await page.evaluate(() => {
    const pane = document.getElementById("pane-paint");
    const brand = pane.querySelector(".brand");
    const modeLabels = [...pane.querySelectorAll(".mode-switch .mode-label")].map((el) => el.textContent.trim());
    const quick = document.getElementById("btn-quick-visibility");
    const targetIds = ["btn-menu", "btn-new-page", "btn-undo", "btn-redo", "btn-layers", "btn-export", "btn-color"];
    const targets = targetIds.map((id) => {
      const el = document.getElementById(id);
      if (!el) return { id, ok: false };
      const rect = el.getBoundingClientRect();
      return { id, ok: rect.width >= 44 && rect.height >= 44 };
    });
    const parse = (value) => {
      const text = value.trim();
      if (text.startsWith("#")) {
        const hex = text.length === 4 || text.length === 5
          ? text.slice(1, 4).split("").map((c) => c + c).join("")
          : text.slice(1, 7);
        return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      }
      const nums = text.match(/[\d.]+/g)?.map(Number) || [0, 0, 0];
      return nums.slice(0, 3).map((n) => n / 255);
    };
    const lum = (rgb) => {
      const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const ratio = (a, b) => {
      const la = lum(parse(a));
      const lb = lum(parse(b));
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const styles = getComputedStyle(document.documentElement);
    const token = (name) => styles.getPropertyValue(name).trim();
    const pairs = [
      ["muted on raised ink", token("--muted"), token("--ink-2")],
      ["seal text on raised ink", token("--seal-text"), token("--ink-2")],
      ["prussian text on raised ink", token("--prussian-text"), token("--ink-2")],
      ["paper on seal", token("--paper"), token("--seal")],
    ].map(([name, fg, bg]) => ({ name, value: ratio(fg, bg) }));
    return {
      seal: brand?.querySelector(".seal")?.textContent.trim(),
      wordmark: brand?.querySelector(".wordmark")?.textContent.trim(),
      title: document.title,
      modeLabels,
      quickInDock: Boolean(quick && quick.closest("#quick-slot-paint")),
      targetsOk: targets.every((item) => item.ok),
      pairsOk: pairs.every((pair) => pair.value >= 4.5),
      pairs,
    };
  });
  check(
    "the chrome carries the ProgrammArtist mark, labeled Paint/Screens modes, docked view toggle, 44px targets and AA contrast tokens",
    brandCheck.seal === "P" &&
      brandCheck.wordmark === "ProgrammArtist" &&
      /ProgrammArtist/.test(brandCheck.title) &&
      brandCheck.modeLabels.join(",") === "Paint,Screens" &&
      brandCheck.quickInDock &&
      brandCheck.targetsOk &&
      brandCheck.pairsOk,
  );

  const before = await page.evaluate(() => document.getElementById("paper").toDataURL());
  // The template page starts with no strokes, so count from where it starts.
  const startCount = await page.evaluate(() => window.paint.store.doc.strokes.length);
  const drawn = await page.evaluate(() => {
    window.paintAgent.stroke({
      points: [
        [300, 400],
        [700, 600],
        [900, 900],
      ],
      color: "#c73e1d",
      width: 16,
      tool: "pen",
    });
    return {
      strokes: window.paint.store.doc.strokes.length,
      log: window.paintAgent.log().length,
    };
  });
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => document.getElementById("paper").toDataURL());

  check(
    "an agent stroke lands on the paper and in the log",
    drawn.strokes === startCount + 1 && drawn.log === 1,
  );
  check("the paper repaints after an agent stroke", after !== before);

  const touch = await page.evaluate(() => {
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const beforeTouch = window.paint.store.doc.strokes.length;
    const base = {
      bubbles: true,
      cancelable: true,
      pointerId: 31,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      pressure: 0.5,
      width: 50,
      height: 50,
      clientX: x,
      clientY: y,
      buttons: 1,
    };
    overlay.dispatchEvent(new PointerEvent("pointerdown", base));
    for (let i = 1; i <= 4; i += 1) {
      overlay.dispatchEvent(
        new PointerEvent("pointermove", { ...base, clientX: x + i * 10, clientY: y - i * 8 }),
      );
    }
    overlay.dispatchEvent(new PointerEvent("pointerup", { ...base, buttons: 0 }));
    const afterTouch = window.paint.store.doc.strokes.length;
    if (afterTouch > beforeTouch) window.paint.store.undo();
    return { before: beforeTouch, after: afterTouch };
  });
  check("a wide finger touch paints (no palm size test)", touch.after > touch.before);

  await page.waitForTimeout(1400);
  const saved = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("paint", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    if (!db) return { ok: false };
    return await new Promise((resolve) => {
      const tx = db.transaction("documents", "readonly");
      const get = tx.objectStore("documents").get("page");
      get.onsuccess = () => {
        const doc = get.result;
        resolve({
          ok: Boolean(doc && doc.format === "page" && Array.isArray(doc.strokes) && Array.isArray(doc.screens)),
          strokes: doc && doc.strokes ? doc.strokes.length : 0,
          screens: doc && doc.screens ? doc.screens.length : 0,
        });
      };
      get.onerror = () => resolve({ ok: false });
    });
  });
  check(
    "the page is autosaved under one key with both halves",
    saved.ok && saved.strokes >= 1 && saved.screens >= 1,
  );

  const underlay = await page.evaluate(async () => {
    const view = window.paint.view;
    const start = view.showUiLayout !== false;
    const before = document.getElementById("paper").toDataURL();
    const button = document.getElementById("btn-ui-overlay");
    if (!button) return { start: false };
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const off = view.showUiLayout === false;
    const after = document.getElementById("paper").toDataURL();
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { start, off, changed: after !== before, back: view.showUiLayout === true };
  });
  check(
    "the UI layout shows under the strokes and the toggle hides it",
    underlay.start === true && underlay.off === true && underlay.changed === true && underlay.back === true,
  );

  const quickPaint = await page.evaluate(async () => {
    const button = document.getElementById("btn-quick-visibility");
    const label = document.getElementById("quick-visibility-label");
    const view = window.paint.view;
    if (!button) return { ok: false };
    const before = view.showUiLayout !== false;
    const ariaBefore = button.getAttribute("aria-label") || "";
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const off = view.showUiLayout === false;
    const pressedOff = button.getAttribute("aria-pressed") === "false";
    const labelText = label ? label.textContent : "";
    const menuSynced = document.getElementById("btn-ui-overlay").getAttribute("aria-pressed") === "false";
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { ok: true, before, off, pressedOff, labelText, menuSynced, back: view.showUiLayout === true, ariaBefore };
  });
  check(
    "the quick visibility button hides and shows the UI layout in Paint",
    quickPaint.ok &&
      quickPaint.before &&
      quickPaint.off &&
      quickPaint.pressedOff &&
      quickPaint.labelText === "UI" &&
      quickPaint.menuSynced &&
      quickPaint.back &&
      /UI/.test(quickPaint.ariaBefore),
  );

  const pdf = await page.evaluate(async () => {
    const { exportDocument } = await import("./js/export.js");
    const result = await exportDocument(window.paint.store.doc, "pdf");
    return await result.blob.text();
  });
  check("the studio exports a whole PDF", pdf.startsWith("%PDF-1.7") && pdf.includes("%%EOF"));

  const sheetA11y = await page.evaluate(async () => {
    const trigger = document.getElementById("btn-layers");
    trigger.focus();
    trigger.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sheet = document.getElementById("sheet-layers");
    const opened =
      sheet.classList.contains("open") &&
      sheet.getAttribute("role") === "dialog" &&
      sheet.getAttribute("aria-modal") === "true" &&
      document.activeElement === sheet;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    return {
      opened,
      closed: !sheet.classList.contains("open"),
      returned: document.activeElement === trigger,
    };
  });
  check(
    "sheets open as focused dialogs and Escape closes back to the trigger",
    sheetA11y.opened && sheetA11y.closed && sheetA11y.returned,
  );

  /* ---------------------------------------------------------- Screens */

  await page.click('#pane-paint .mode-switch [data-mode="builder"]');
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 5000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 5000 });
  const builder = await page.evaluate(() => {
    const screenId = window.screens.store.doc.screens[0].id;
    const before = window.screens.store.doc.screens[0].nodes.length;
    const added = window.uiAgent.add({
      type: "text",
      screenId,
      id: "headless-text",
      text: "Hello from the headless check",
      rect: { x: 24, y: 24, w: 300, h: 32 },
    });
    const backdrop = document.querySelector("#builder-board .ui-paint-backdrop");
    return {
      before,
      after: window.screens.store.doc.screens[0].nodes.length,
      added: added.id,
      paneHidden: document.getElementById("pane-builder").hidden,
      rootHidden: document.getElementById("builder").hidden,
      boards: document.querySelectorAll("#builder-board .ui-board").length,
      shows: document.getElementById("builder-board").textContent.includes("Hello from the headless check"),
      backdrop: Boolean(backdrop && backdrop.width > 0),
      sharedStore: window.paint.store === window.screens.store,
      sharedDoc: Boolean(window.paint.store.doc.format === "page" && window.paint.store.doc.screens.length >= 1),
      log: window.uiAgent.log().length,
    };
  });
  check(
    "Screens edits the same page and shows the painting beneath the frames",
    !builder.paneHidden &&
      !builder.rootHidden &&
      builder.sharedStore &&
      builder.sharedDoc &&
      builder.boards >= 1 &&
      builder.backdrop &&
      builder.after === builder.before + 1 &&
      builder.added === "headless-text" &&
      builder.shows &&
      builder.log === 1,
  );

  const quickScreens = await page.evaluate(async () => {
    const button = document.getElementById("btn-quick-visibility");
    const label = document.getElementById("quick-visibility-label");
    const paneBrand = document.querySelector("#pane-builder .brand");
    const builderChrome = {
      seal: paneBrand?.querySelector(".seal")?.textContent.trim(),
      wordmark: paneBrand?.querySelector(".wordmark")?.textContent.trim(),
      inDock: Boolean(button && button.closest("#quick-slot-builder")),
      modeSelected: [...document.querySelectorAll("#pane-builder .mode-switch [role='tab']")].find((el) => el.getAttribute("aria-selected") === "true")?.querySelector(".mode-label")?.textContent.trim(),
    };
    if (!button) return { ok: false };
    const before = document.querySelectorAll("#builder-board .ui-paint-backdrop").length;
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const hidden = document.querySelectorAll("#builder-board .ui-paint-backdrop").length;
    const pressedOff = button.getAttribute("aria-pressed") === "false";
    const ariaOff = button.getAttribute("aria-label") || "";
    const labelText = label ? label.textContent : "";
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      ok: true,
      before,
      hidden,
      shown: document.querySelectorAll("#builder-board .ui-paint-backdrop").length,
      pressedOff,
      ariaOff,
      labelText,
      pressedBack: button.getAttribute("aria-pressed") === "true",
      builderChrome,
    };
  });
  check(
    "the quick visibility button hides and shows the painted layers in Screens",
    quickScreens.ok &&
      quickScreens.before >= 1 &&
      quickScreens.hidden === 0 &&
      quickScreens.shown >= 1 &&
      quickScreens.pressedOff &&
      quickScreens.labelText === "Paint" &&
      /paint/i.test(quickScreens.ariaOff) &&
      quickScreens.pressedBack,
  );
  check(
    "Screens stays under the ProgrammArtist mark with a labeled mode and docked view toggle",
    quickScreens.builderChrome &&
      quickScreens.builderChrome.seal === "P" &&
      quickScreens.builderChrome.wordmark === "ProgrammArtist" &&
      quickScreens.builderChrome.inDock &&
      quickScreens.builderChrome.modeSelected === "Screens",
  );

  const uiSaved = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("paint", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    if (!db) return false;
    return await new Promise((resolve) => {
      const tx = db.transaction("documents", "readonly");
      const get = tx.objectStore("documents").get("page");
      get.onsuccess = () => {
        const doc = get.result;
        return resolve(
          Boolean(
            doc &&
              doc.format === "page" &&
              Array.isArray(doc.strokes) &&
              doc.strokes.length > 0 &&
              Array.isArray(doc.screens) &&
              JSON.stringify(doc.screens).includes("headless-text"),
          ),
        );
      };
      get.onerror = () => resolve(false);
    });
  });
  check("the same autosave keeps the stroke and the screen node", uiSaved);

  const undoCheck = await page.evaluate(() => {
    const store = window.paint.store;
    const strokes = store.doc.strokes.length;
    const nodes = store.doc.screens[0].nodes.length;
    const undone = window.paintAgent.undo();
    const afterNodes = store.doc.screens[0].nodes.length;
    const afterStrokes = store.doc.strokes.length;
    const redone = window.paintAgent.redo();
    return {
      undone,
      redone,
      strokes,
      afterStrokes,
      nodes,
      afterNodes,
      restored: store.doc.screens[0].nodes.length === nodes && store.doc.strokes.length === strokes,
    };
  });
  check(
    "a Paint undo takes back the Screens node on the shared stack",
    undoCheck.undone === true &&
      undoCheck.redone === true &&
      undoCheck.afterNodes === undoCheck.nodes - 1 &&
      undoCheck.afterStrokes === undoCheck.strokes &&
      undoCheck.restored === true,
  );

  const exports = await page.evaluate(async () => {
    const { exportUiDocument } = await import("./js/ui-export.js");
    const doc = window.screens.store.doc;
    const html = await (await exportUiDocument(doc, "html")).blob.text();
    const swift = await (await exportUiDocument(doc, "swiftui")).blob.text();
    const pdf = await exportUiDocument(doc, "pdf");
    const pdfText = new TextDecoder("latin1").decode(new Uint8Array(await pdf.blob.arrayBuffer()));
    const visible = doc.screens.filter((screen) => screen.visible !== false);
    const pngs = await exportUiDocument(doc, "pngs");
    const pngFiles = pngs.files || [];
    const pngSizes = pngFiles.map((file) => {
      const data = file.data;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      return {
        name: file.name,
        png: data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47,
        width: view.getUint32(16),
        height: view.getUint32(20),
      };
    });
    const bundle = await exportUiDocument(doc, "bundle", { screenId: window.paint.store.activeScreenId });
    const uiOnly = await exportUiDocument(doc, "bundle", {
      screenId: window.paint.store.activeScreenId,
      uiOnly: true,
    });
    return {
      htmlStart: html.startsWith("<!doctype html>"),
      htmlTokens: html.includes("--color-accent"),
      htmlText: html.includes("Hello from the headless check"),
      swiftImport: swift.includes("import SwiftUI"),
      swiftScreen: swift.includes("struct Screen1Screen: View"),
      swiftComponent: swift.includes("struct UIButtonPrimary: View"),
      pdfOk: pdf.extension === "pdf" && pdf.blob.type === "application/pdf",
      pdfHeader: pdfText.startsWith("%PDF-1.7") && pdfText.includes("%%EOF"),
      pdfCount: pdfText.includes(`/Count ${visible.length}`),
      pdfSizes: visible.every((screen) =>
        pdfText.includes(
          `/MediaBox [0 0 ${Math.round(screen.width * 100) / 100} ${Math.round(screen.height * 100) / 100}]`,
        ),
      ),
      pngsZip: pngs.extension === "zip" && pngs.blob.type === "application/zip",
      pngSizes,
      visiblePngs: visible.map((screen, index) => ({
        expected: `${String(screen.name || screen.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "screen"}.png`,
        width: Math.round(screen.width * 2),
        height: Math.round(screen.height * 2),
        index,
      })),
      bundleZip: bundle.extension === "zip" && bundle.blob.type === "application/zip",
      bundleNames: bundle.files.map((file) => file.name),
      uiOnlyNames: uiOnly.files.map((file) => file.name),
    };
  });
  check(
    "Screens exports HTML/CSS and SwiftUI from the live document",
    exports.htmlStart &&
      exports.htmlTokens &&
      exports.htmlText &&
      exports.swiftImport &&
      exports.swiftScreen &&
      exports.swiftComponent,
  );
  check(
    "Screens PDF exports one page per visible screen at its size",
    exports.pdfOk && exports.pdfHeader && exports.pdfCount && exports.pdfSizes,
  );
  check(
    "Screens PNGs export one 2× PNG per visible screen, named after the screen and in board order",
    exports.pngsZip &&
      exports.pngSizes.length === exports.visiblePngs.length &&
      exports.visiblePngs.every((expected, index) => {
        const file = exports.pngSizes[index];
        return file && file.png && file.name === expected.expected && file.width === expected.width && file.height === expected.height;
      }),
  );
  check(
    "Page bundle is a zip with the HTML, CSS, painted PNG, SwiftUI, .ui and README, and UI only leaves the PNG out",
    exports.bundleZip &&
      exports.bundleNames.includes("index.html") &&
      exports.bundleNames.includes("styles.css") &&
      exports.bundleNames.includes("painted-layers.png") &&
      exports.bundleNames.includes("README.md") &&
      exports.bundleNames.some((name) => name.endsWith(".swift")) &&
      exports.bundleNames.some((name) => name.endsWith(".ui")) &&
      !exports.uiOnlyNames.includes("painted-layers.png"),
  );

  await page.click("#ui-btn-export");
  await page.waitForSelector("#sheet-ui-export.open", { timeout: 4000 });
  const exportSheet = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#ui-export-list .export-title")].map((el) => el.textContent),
    scopes: [...document.querySelectorAll("#ui-export-scope [data-scope]")].map((el) => el.textContent.trim()),
  }));
  check(
    "the Screens Export sheet offers Screens PNGs, Screens PDF, Page bundle and the whole-page / UI-only toggle",
    exportSheet.rows.includes("Screens PNGs") &&
      exportSheet.rows.includes("Screens PDF") &&
      exportSheet.rows.includes("Page bundle") &&
      exportSheet.scopes.join(",") === "Whole page,UI only",
  );
  await page.click("#sheet-ui-export [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 3000 });

  /* -------------------------------------------------------- live sync */

  const second = await context.newPage();
  second.on("pageerror", (error) => pageErrors.push(`tab 2: ${error.message}`));
  second.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`tab 2: ${message.text()}`);
  });
  await second.goto(`${base.url}/index.html`, { waitUntil: "load" });
  await second.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await second.evaluate(() => window.setAppMode("paint"));

  await page.waitForFunction(
    () => [...document.querySelectorAll(".presence-line")].some((el) => !el.hidden && el.textContent.includes("2 tabs")),
    null,
    { timeout: 6000 },
  );
  await second.waitForFunction(
    () => [...document.querySelectorAll(".presence-line")].some((el) => !el.hidden && el.textContent.includes("2 tabs")),
    null,
    { timeout: 6000 },
  );
  check("both tabs show the presence line", true);

  const remoteChange = await page.evaluate(() => {
    const screenId = window.paint.store.activeScreenId;
    window.uiAgent.add({
      type: "text",
      screenId,
      id: "sync-node",
      text: "Synced across tabs",
      rect: { x: 40, y: 600, w: 220, h: 28 },
    });
    return screenId;
  });
  await second.waitForFunction(
    () => window.paint.store.doc.screens.some((screen) => screen.nodes.some((node) => node.id === "sync-node")),
    null,
    { timeout: 6000 },
  );
  const secondState = await second.evaluate(() => ({
    canUndo: window.paint.store.canUndo,
    toast: document.getElementById("toast").textContent,
  }));
  check(
    "a change in one tab reaches the other without a reload",
    Boolean(remoteChange) && secondState.canUndo === false,
  );
  check("the receiving tab shows the updated-from-another-tab toast", /another tab/i.test(secondState.toast));

  await page.click('#builder-board [data-node-id="sync-node"]');
  await second.evaluate(() => window.setAppMode("builder"));
  await second.waitForSelector("#builder-board .ui-remote-select", { timeout: 6000 });
  const remoteMarker = await second.evaluate(() => {
    const marker = document.querySelector("#builder-board .ui-remote-select");
    return Boolean(marker && marker.dataset.origin);
  });
  check("the other tab's selection outline is visible as a read-only marker", remoteMarker);
  await second.close();

  /* --------------------------------------------------- painted image fill */

  await page.evaluate(() => {
    window.uiAgent.add({
      type: "image",
      screenId: window.paint.store.activeScreenId,
      id: "paint-here-node",
      name: "Painted picture",
      rect: { x: 40, y: 300, w: 160, h: 100 },
    });
  });
  await page.waitForSelector('#builder-board [data-node-id="paint-here-node"]', { timeout: 5000 });
  await page.click('#builder-board [data-node-id="paint-here-node"]');
  await page.click("#ui-sel-edit");
  await page.waitForSelector("#sheet-ui-inspector.open #ui-paint-here", { timeout: 5000 });
  const picker = await page.evaluate(() => {
    const sheet = document.getElementById("sheet-ui-inspector");
    return Boolean(sheet && /URL/.test(sheet.textContent) && /Paint layer/.test(sheet.textContent));
  });
  check("the Image section has a URL / Paint layer source picker", picker);
  await page.click("#ui-paint-here");
  await page.waitForFunction(() => document.body.dataset.mode === "paint" && !document.getElementById("return-bar").hidden, null, {
    timeout: 6000,
  });
  const hereLayer = await page.evaluate(() => {
    const doc = window.paint.store.doc;
    const node = doc.screens.flatMap((screen) => screen.nodes).find((item) => item.id === "paint-here-node");
    const layer = node && node.paintLayerId ? doc.layers.find((item) => item.id === node.paintLayerId) : null;
    if (!layer || !layer.clip) return null;
    return { id: layer.id, name: layer.name, clip: layer.clip, active: window.paint.store.activeLayerId === layer.id };
  });
  check(
    "Paint here makes a clipped temporary layer active and jumps to Paint",
    Boolean(
      hereLayer &&
        hereLayer.id.startsWith("paint-here-") &&
        hereLayer.clip.w > 0 &&
        hereLayer.clip.h > 0 &&
        hereLayer.active &&
        /Paint/.test(hereLayer.name),
    ),
  );
  await page.evaluate(() => {
    const doc = window.paint.store.doc;
    const node = doc.screens.flatMap((screen) => screen.nodes).find((item) => item.id === "paint-here-node");
    const layer = doc.layers.find((item) => item.id === node.paintLayerId);
    const cx = layer.clip.x + layer.clip.w / 2;
    const cy = layer.clip.y + layer.clip.h / 2;
    window.paintAgent.stroke({
      layerId: layer.id,
      points: [
        [cx - 12, cy - 10],
        [cx + 12, cy + 10],
      ],
      color: "#c73e1d",
      width: 26,
    });
  });
  await page.click("#btn-return-builder");
  await page.waitForFunction(
    () => document.body.dataset.mode === "builder" && document.getElementById("return-bar").hidden,
    null,
    { timeout: 6000 },
  );
  await page.waitForSelector('#builder-board [data-node-id="paint-here-node"]', { timeout: 5000 });
  const imageFill = await page.evaluate(() => {
    const el = document.querySelector('#builder-board [data-node-id="paint-here-node"]');
    if (!el || el.tagName !== "CANVAS") return { tag: el ? el.tagName : "none", painted: false };
    const data = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
    return { tag: el.tagName, painted: painted > 0 };
  });
  check("the image node renders the clipped layer painted in Paint", imageFill.tag === "CANVAS" && imageFill.painted === true);

  /* -------------------------------------------------- detach an instance */

  await page.evaluate(() => {
    window.uiAgent.insert({
      componentId: "cmp-button",
      variantId: "primary",
      screenId: window.paint.store.activeScreenId,
      id: "detach-target",
      name: "Detach me",
      rect: { x: 30, y: 560, w: 170, h: 48 },
      props: { label: "Detach label" },
    });
  });
  await page.waitForSelector('#builder-board [data-node-id="detach-target"]', { timeout: 5000 });
  await page.click('#builder-board [data-node-id="detach-target"]');
  await page.click("#ui-sel-edit");
  await page.waitForSelector("#sheet-ui-inspector.open #ui-inspector-detach", { timeout: 5000 });
  const detachReady = await page.evaluate(() => ({
    instance: Boolean(window.uiAgent.document().screens.flatMap((screen) => screen.nodes).find((node) => node.id === "detach-target" && node.type === "instance")),
    button: document.getElementById("ui-inspector-detach")?.textContent.trim(),
    selection: document.getElementById("ui-sel-name")?.textContent || "",
  }));
  check(
    "the inspector offers Detach for a selected component instance",
    detachReady.instance && detachReady.button === "Detach" && detachReady.selection.includes("Instance"),
  );
  await page.click("#ui-inspector-detach");
  await page.waitForFunction(
    () => window.uiAgent.document().screens.flatMap((screen) => screen.nodes).find((node) => node.id === "detach-target")?.type === "frame",
    null,
    { timeout: 5000 },
  );
  const detached = await page.evaluate(() => {
    const store = window.screens.store;
    const screen = store.doc.screens.find((item) => item.id === store.activeScreenId);
    const frame = screen.nodes.find((node) => node.id === "detach-target");
    const child = frame && frame.children && frame.children[0];
    const board = document.querySelector('#builder-board [data-node-id="detach-target"]');
    return {
      type: frame?.type,
      rect: frame?.rect,
      children: frame?.children?.length || 0,
      text: child?.text || board?.textContent || "",
      undo: store.canUndo,
      rendered: Boolean(board),
      selection: document.getElementById("ui-sel-name")?.textContent || "",
      componentUntouched: store.doc.components.some((component) => component.id === "cmp-button"),
    };
  });
  check(
    "Detach replaces the instance with an editable frame, bakes props in and keeps it selected",
    detached.type === "frame" &&
      detached.rect.x === 30 &&
      detached.rect.y === 560 &&
      detached.rect.w === 170 &&
      detached.rect.h === 48 &&
      detached.children >= 1 &&
      detached.rendered &&
      detached.text.includes("Detach label") &&
      detached.undo &&
      detached.componentUntouched &&
      detached.selection.startsWith("Detach me"),
  );
  const detachToolbar = await page.evaluate(() => ({
    selected: document.getElementById("ui-sel-name")?.textContent || "",
    detachButton: document.getElementById("ui-inspector-detach")?.getBoundingClientRect().width > 0,
  }));
  check(
    "the Detach control sits in the inspector and the frame stays selected",
    detachToolbar.selected.startsWith("Detach me") && detachToolbar.detachButton,
  );
  const detachUndo = await page.evaluate(() => {
    const store = window.screens.store;
    const undone = window.uiAgent.undo();
    const frame = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "detach-target");
    const redone = window.uiAgent.redo();
    const after = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "detach-target");
    return { undone, afterUndo: frame?.type || null, redone, afterRedo: after?.type || null };
  });
  check(
    "detaching is one undo step that puts the instance back",
    detachUndo.undone && detachUndo.afterUndo === "instance" && detachUndo.redone && detachUndo.afterRedo === "frame",
  );
  const detachLocked = await page.evaluate(async () => {
    const store = window.screens.store;
    const seed = window.uiAgent.insert({
      componentId: "cmp-button",
      variantId: "primary",
      screenId: store.activeScreenId,
      id: "detach-locked",
      name: "Locked instance",
      rect: { x: 30, y: 620, w: 170, h: 48 },
      props: { label: "Locked label" },
    });
    window.uiAgent.update({ id: seed.id, locked: true });
    const refused = (() => {
      try {
        window.uiAgent.detach("detach-locked");
        return false;
      } catch (error) {
        return true;
      }
    })();
    const node = store.doc.screens.flatMap((screen) => screen.nodes).find((item) => item.id === "detach-locked");
    window.uiAgent.remove("detach-locked");
    return { refused, type: node?.type };
  });
  check("a locked instance refuses to detach", detachLocked.refused && detachLocked.type === "instance");
  await page.click("#sheet-ui-inspector [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 3000 });

  /* ------------------------------------------------------ contrast readout */

  const contrastSetup = await page.evaluate(() => {
    const store = window.paint.store;
    const screenId = store.activeScreenId;
    const frame = window.uiAgent.add({
      type: "frame",
      screenId,
      id: "contrast-frame",
      name: "Contrast frame",
      rect: { x: 210, y: 700, w: 160, h: 60 },
      style: { fill: "#000000" },
    });
    window.uiAgent.add({
      type: "text",
      parentId: frame.id,
      id: "contrast-text",
      name: "Contrast text",
      text: "Readable",
      rect: { x: 8, y: 8, w: 140, h: 24 },
      style: { color: "#ffffff" },
    });
    window.uiAgent.add({
      type: "button",
      screenId,
      id: "contrast-button",
      name: "Contrast button",
      text: "Go",
      rect: { x: 210, y: 770, w: 160, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    return { undoBefore: store.undoStack.length };
  });
  await page.click('#builder-board [data-node-id="contrast-text"]');
  await page.click("#ui-sel-edit");
  await page.waitForSelector("#sheet-ui-inspector.open #ui-contrast", { timeout: 5000 });
  const contrastReadout = await page.evaluate((setup) => {
    const store = window.screens.store;
    const box = document.getElementById("ui-contrast");
    const chips = [...box.querySelectorAll(".contrast-check")].map((chip) => ({
      level: chip.dataset.level,
      size: chip.dataset.size,
      pass: chip.dataset.pass,
      text: chip.textContent,
    }));
    return {
      ratio: box.querySelector(".contrast-ratio")?.textContent || "",
      chips,
      foreground: box.dataset.foreground,
      background: box.dataset.background,
      unchanged: store.undoStack.length === setup.undoBefore,
    };
  }, contrastSetup);
  check(
    "the inspector shows a contrast readout for a selected text node with AA/AAA labels for normal and large text",
    contrastReadout.ratio === "21.00:1" &&
      contrastReadout.foreground === "#ffffff" &&
      contrastReadout.background === "#000000" &&
      contrastReadout.chips.length === 4 &&
      contrastReadout.chips.every(
        (chip) =>
          chip.pass === "true" &&
          chip.text.includes("Pass") &&
          ["aa", "aaa"].includes(chip.level) &&
          ["normal", "large"].includes(chip.size),
      ) &&
      contrastReadout.unchanged,
  );
  const contrastStyleLive = await page.evaluate(async () => {
    window.uiAgent.update({ id: "contrast-text", style: { color: "#000000" } });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const box = document.getElementById("ui-contrast");
    const chip = box.querySelector('.contrast-check[data-level="aa"][data-size="normal"]');
    return {
      ratio: box.querySelector(".contrast-ratio")?.textContent || "",
      pass: chip?.dataset.pass,
      text: chip?.textContent || "",
    };
  });
  check(
    "the contrast readout updates live when a style changes, without editing the document",
    contrastStyleLive.ratio === "1.00:1" &&
      contrastStyleLive.pass === "false" &&
      /Fail/.test(contrastStyleLive.text),
  );
  const contrastTokenLive = await page.evaluate(async () => {
    window.uiAgent.update({ id: "contrast-frame", style: { fill: "$color.paper" } });
    window.uiAgent.update({ id: "contrast-text", style: { color: "$color.ink" } });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const box = document.getElementById("ui-contrast");
    const before = box.querySelector(".contrast-ratio")?.textContent || "";
    window.uiAgent.token({ group: "color", name: "paper", value: "#000000" });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const after = box.querySelector(".contrast-ratio")?.textContent || "";
    window.uiAgent.token({ group: "color", name: "paper", value: "#ffffff" });
    return { before, after };
  });
  check(
    "the contrast readout updates live when a colour token changes",
    contrastTokenLive.before !== contrastTokenLive.after && parseFloat(contrastTokenLive.after) < 2,
  );
  await page.click("#sheet-ui-inspector [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 3000 });
  await page.evaluate(() => {
    window.uiAgent.remove("contrast-text");
    window.uiAgent.remove("contrast-button");
    window.uiAgent.remove("contrast-frame");
  });

  /* --------------------------------------------------- unified layers */

  await page.evaluate(() => {
    window.uiAgent.add({
      type: "frame",
      screenId: window.paint.store.activeScreenId,
      id: "layer-frame",
      name: "Shield frame",
      rect: { x: 60, y: 500, w: 140, h: 90 },
    });
  });
  await page.click('#node-row button:has-text("Layers")');
  await page.waitForSelector('#sheet-layers.open #page-layer-list [data-ui-layer="layer-frame"]', { timeout: 5000 });
  const panel = await page.evaluate(() => {
    const list = document.getElementById("page-layer-list");
    const rows = [...list.querySelectorAll(".page-layer-row")];
    const frameRow = list.querySelector('[data-ui-layer="layer-frame"]');
    return {
      rows: rows.length,
      hasScreen: rows.some((row) => row.textContent.includes("Screen") && row.querySelector(".owner.ui")),
      hasFrame: Boolean(frameRow && frameRow.textContent.includes("Frame") && frameRow.querySelector(".owner.ui")),
      painted: document.querySelectorAll("#layer-list .layer-row").length,
    };
  });
  check(
    "the unified Layers panel lists paint layers, screens and frames with their owners",
    panel.hasScreen && panel.hasFrame && panel.painted >= 1,
  );

  await page.click('#page-layer-list [data-ui-layer="layer-frame"] .layer-lock');
  const frameLocked = await page.evaluate(() => {
    const frame = window.paint.store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "layer-frame");
    return Boolean(frame && frame.locked === true);
  });
  await page.click('#page-layer-list [data-ui-layer="layer-frame"] .layer-eye');
  const stillVisible = await page.evaluate(() => {
    const frame = window.paint.store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "layer-frame");
    return Boolean(frame && frame.visible !== false);
  });
  await page.click('#page-layer-list [data-ui-layer="layer-frame"] .layer-lock');
  await page.click('#page-layer-list [data-ui-layer="layer-frame"] .layer-eye');
  const frameHidden = await page.evaluate(() => {
    const frame = window.paint.store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "layer-frame");
    return {
      hidden: Boolean(frame && frame.visible === false),
      goneFromBoard: document.querySelector('#builder-board [data-node-id="layer-frame"]') === null,
    };
  });
  check(
    "the panel locks a UI frame, refuses hiding it while locked, and hides it once unlocked",
    frameLocked && stillVisible && frameHidden.hidden && frameHidden.goneFromBoard,
  );
  await page.click("#sheet-layers [data-close]");

  /* -------------------------------------------------------------- history */

  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 3000 });
  await page.click("#ui-btn-menu");
  await page.waitForSelector("#sheet-ui-menu.open");
  await page.click("#ui-btn-menu-history");
  await page.waitForSelector("#sheet-history.open");
  const undoBeforeHistory = await page.evaluate(() => window.paint.store.undoStack.length);
  await page.fill("#snapshot-name", "Headless snapshot");
  await page.click("#snapshot-save");
  await page.waitForSelector("#history-list .history-row", { timeout: 6000 });
  const historyState = await page.evaluate(() => {
    const row = document.querySelector("#history-list .history-row");
    const image = row ? row.querySelector("img.history-thumb") : null;
    const labels = row ? [...row.querySelectorAll("button")].map((button) => button.textContent) : [];
    return {
      name: row && row.querySelector(".history-name") ? row.querySelector(".history-name").textContent : "",
      thumb: Boolean(image && image.src.startsWith("data:image/")),
      count: document.getElementById("history-count").textContent,
      undo: window.paint.store.undoStack.length,
      restore: labels.includes("Restore"),
      rename: labels.includes("Rename"),
      remove: labels.includes("Delete"),
    };
  });
  check(
    "History saves a named snapshot with a thumbnail and leaves undo alone",
    historyState.name === "Headless snapshot" &&
      historyState.thumb &&
      /1 of 10/.test(historyState.count) &&
      historyState.undo === undoBeforeHistory &&
      historyState.restore &&
      historyState.rename &&
      historyState.remove,
  );
  page.once("dialog", (dialog) => dialog.accept("Renamed snapshot"));
  await page.click("#history-list .history-row .history-actions button:nth-child(2)");
  await page.waitForFunction(() => document.querySelector("#history-list .history-name")?.textContent === "Renamed snapshot", null, {
    timeout: 5000,
  });
  check("a snapshot can be renamed from History", true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.click("#history-list .history-row .history-actions button:nth-child(3)");
  await page.waitForFunction(() => !document.querySelector("#history-list .history-row"), null, { timeout: 5000 });
  check("a snapshot can be deleted from History", true);

  /* ------------------------------------------------------------ page size */

  await page.click("#sheet-history [data-close]");
  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 3000 });
  await page.click("#ui-btn-menu");
  await page.waitForSelector("#sheet-ui-menu.open");
  await page.click("#ui-btn-menu-size");
  await page.waitForSelector("#sheet-size.open");
  await page.click('#size-mode [data-size-mode="linked"]');
  await page.waitForFunction(
    () => {
      const doc = window.paint.store.doc;
      return (
        doc.sizing &&
        doc.sizing.linked === true &&
        doc.canvas.width === doc.screens[0].width &&
        doc.canvas.height === doc.screens[0].height
      );
    },
    null,
    { timeout: 6000 },
  );
  const linkedSize = await page.evaluate(() => {
    const doc = window.paint.store.doc;
    return {
      width: doc.canvas.width,
      height: doc.canvas.height,
      screenWidth: doc.screens[0].width,
      screenHeight: doc.screens[0].height,
    };
  });
  check(
    "Page size linked makes Paint and the UI screen share one pixel size",
    linkedSize.width === linkedSize.screenWidth &&
      linkedSize.height === linkedSize.screenHeight &&
      linkedSize.width === 390 &&
      linkedSize.height === 844,
  );
  await page.fill("#size-width", "300");
  await page.fill("#size-height", "300");
  await page.press("#size-height", "Tab");
  await page.waitForFunction(
    () => {
      const doc = window.paint.store.doc;
      return (
        doc.canvas.width === 300 &&
        doc.canvas.height === 300 &&
        doc.screens.every((screen) => screen.width === 300 && screen.height === 300)
      );
    },
    null,
    { timeout: 6000 },
  );
  check("editing the page size sets both Paint and UI to 300 × 300", true);

  /* ----------------------------------------------------------- start screen */

  await page.click("#sheet-size [data-close]");
  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 3000 });
  await page.evaluate(() => window.setAppMode("paint"));
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });
  await page.click("#btn-new-page");
  await page.waitForSelector("#start-screen:not([hidden])", { timeout: 4000 });
  const newState = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#start-recent .start-recent-card")];
    return {
      visible: !document.getElementById("start-screen").hidden,
      recent: cards.map((card) => ({
        name: card.querySelector(".start-recent-name")?.textContent || "",
        text: card.textContent,
      })),
      continueLabel: document.getElementById("start-continue")?.textContent.trim() || "",
    };
  });
  check(
    "the New button opens the start screen with recent pages listed and a named return action",
    newState.visible &&
      newState.recent.length >= 1 &&
      newState.recent.length <= 3 &&
      newState.recent.some((card) => card.name === "Phone screen" && /300 × 300 px/.test(card.text)) &&
      /Edited/.test(newState.recent[0].text) &&
      /^Back to /.test(newState.continueLabel),
  );
  await page.click("#start-continue");
  await page.waitForFunction(() => document.getElementById("start-screen").hidden === true, null, { timeout: 4000 });
  const kept = await page.evaluate(() => ({
    width: window.paint.store.doc.canvas.width,
    height: window.paint.store.doc.canvas.height,
  }));
  check("Continue closes the start screen without replacing the page", kept.width === 300 && kept.height === 300);

  await page.click("#btn-new-page");
  await page.waitForSelector("#start-screen:not([hidden])", { timeout: 4000 });
  await page.click('#start-templates [data-template-id="sketchbook"]');
  await page.waitForFunction(
    () =>
      document.getElementById("start-screen").hidden === true &&
      window.paint.store.doc.name === "Sketchbook" &&
      window.paint.store.doc.canvas.width === 1600 &&
      window.paint.store.doc.canvas.height === 1600,
    null,
    { timeout: 6000 },
  );
  await page.click("#btn-new-page");
  await page.waitForSelector("#start-screen:not([hidden])", { timeout: 4000 });
  const recentBefore = await page.evaluate(() =>
    [...document.querySelectorAll("#start-recent .start-recent-card .start-recent-name")].map((el) => el.textContent),
  );
  check(
    "Recent pages lists the new template and the page it replaced",
    recentBefore.includes("Sketchbook") && recentBefore.includes("Phone screen") && recentBefore.length <= 3,
  );
  await page.locator("#start-recent .start-recent-card", { hasText: "Phone screen" }).click();
  await page.waitForFunction(
    () =>
      document.getElementById("start-screen").hidden === true &&
      window.paint.store.doc.name === "Phone screen" &&
      window.paint.store.doc.canvas.width === 300 &&
      window.paint.store.doc.canvas.height === 300,
    null,
    { timeout: 6000 },
  );
  check("choosing a recent page opens it again", true);

  /* ------------------------------------------------------- smart guides */

  await page.evaluate(() => window.setAppMode("builder"));
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 4000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 4000 });
  await page.evaluate(() => {
    const screenId = window.paint.store.activeScreenId;
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "guide-a",
      name: "Guide A",
      rect: { x: 20, y: 240, w: 40, h: 25 },
    });
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "guide-b",
      name: "Guide B",
      rect: { x: 120, y: 240, w: 40, h: 25 },
    });
  });
  await page.waitForSelector('#builder-board [data-node-id="guide-a"]', { timeout: 4000 });
  const dragStart = await page.evaluate(() => {
    const node = document.querySelector('#builder-board [data-node-id="guide-a"]');
    const board = node.closest(".ui-board");
    const rect = node.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      scale: Number(board.dataset.scale) || 1,
      undo: window.paint.store.undoStack.length,
    };
  });
  await page.mouse.move(dragStart.x, dragStart.y);
  await page.mouse.down();
  await page.mouse.move(dragStart.x + 57 * dragStart.scale, dragStart.y, { steps: 8 });
  const dragGuides = await page.evaluate(() => ({
    count: document.querySelectorAll("#builder-board .ui-guide").length,
    alignment: document.querySelectorAll("#builder-board .ui-guide-align").length,
  }));
  await page.mouse.up();
  const dragEnd = await page.evaluate(() => ({
    count: document.querySelectorAll("#builder-board .ui-guide").length,
    undo: window.paint.store.undoStack.length,
    rect: window.paint.store.doc.screens
      .flatMap((screen) => screen.nodes)
      .find((node) => node.id === "guide-a")?.rect,
  }));
  check(
    "dragging a node shows smart guides, snaps it, hides the guides on release and commits one undo step",
    dragGuides.count > 0 &&
      dragGuides.alignment > 0 &&
      dragEnd.count === 0 &&
      dragEnd.undo === dragStart.undo + 1 &&
      Boolean(dragEnd.rect) &&
      dragEnd.rect.x > 20,
  );

  const handle = await page.evaluate(() => {
    const element = document.querySelector("#builder-board .ui-select-handle");
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      undo: window.paint.store.undoStack.length,
    };
  });
  let resizeResult = null;
  if (handle) {
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x + 40 * dragStart.scale, handle.y, { steps: 8 });
    const duringResize = await page.evaluate(() => document.querySelectorAll("#builder-board .ui-guide").length);
    await page.mouse.up();
    const afterResize = await page.evaluate(() => ({
      count: document.querySelectorAll("#builder-board .ui-guide").length,
      undo: window.paint.store.undoStack.length,
      rect: window.paint.store.doc.screens
        .flatMap((screen) => screen.nodes)
        .find((node) => node.id === "guide-a")?.rect,
    }));
    resizeResult = { duringResize, ...afterResize };
  }
  check(
    "resizing a node shows guides that disappear on release and commits one undo step",
    Boolean(handle) &&
      resizeResult !== null &&
      resizeResult.duringResize > 0 &&
      resizeResult.count === 0 &&
      resizeResult.undo === handle.undo + 1 &&
      Boolean(resizeResult.rect) &&
      resizeResult.rect.w > 40,
  );

  /* ----------------------------------------------------------- curve pen */

  await page.evaluate(() => window.setAppMode("paint"));
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });
  const curveSetup = await page.evaluate(() => {
    const button = document.querySelector('.brush[data-tool="curve"]');
    if (!button) return { ok: false };
    button.click();
    const bar = document.getElementById("curve-bar");
    return {
      ok: true,
      label: button.textContent.trim(),
      barHidden: bar ? bar.hidden : true,
      doneText: document.getElementById("curve-done")?.textContent.trim(),
      cancelText: document.getElementById("curve-cancel")?.textContent.trim(),
      doneDisabled: document.getElementById("curve-done")?.disabled,
      activeTool: window.paint.view.style.tool,
    };
  });
  check(
    "the Curve tool is in the dock with a Cancel/Done bar",
    curveSetup.ok &&
      curveSetup.label === "Curve" &&
      curveSetup.activeTool === "curve" &&
      curveSetup.barHidden === false &&
      curveSetup.doneText === "Done" &&
      curveSetup.cancelText === "Cancel" &&
      curveSetup.doneDisabled === true,
  );

  const curveDone = await page.evaluate(() => {
    const view = window.paint.view;
    const store = window.paint.store;
    const overlay = document.getElementById("overlay");
    const size = document.getElementById("size-slider");
    size.value = "22";
    size.dispatchEvent(new Event("input", { bubbles: true }));
    const opacity = document.getElementById("opacity-slider");
    opacity.value = "80";
    opacity.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('.swatch-option[data-color="#2f6f8f"]')?.click();
    document.querySelector('#pressure-seg [data-pressure="firm"]')?.click();
    const fire = (type, x, y, extra = {}) => {
      const rect = overlay.getBoundingClientRect();
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.4,
          ...extra,
        }),
      );
    };
    const before = store.doc.strokes.length;
    const undoBefore = store.undoStack.length;
    fire("pointerdown", 60, 90, { pressure: 0.4 });
    fire("pointerup", 60, 90, { pressure: 0.4 });
    fire("pointerdown", 180, 110, { pressure: 0.9 });
    fire("pointermove", 220, 80, { pressure: 0.9, buttons: 1 });
    fire("pointerup", 220, 80, { pressure: 0.9 });
    const anchorsBeforeDone = view.curveAnchorCount();
    document.getElementById("curve-done").click();
    const stroke = store.doc.strokes[store.doc.strokes.length - 1];
    const strokeCount = store.doc.strokes.length;
    const undoAfter = store.undoStack.length;
    store.undo();
    const afterUndo = store.doc.strokes.length;
    store.redo();
    const afterRedo = store.doc.strokes.length;

    fire("pointerdown", 50, 230, { pressure: 0.5 });
    fire("pointerup", 50, 230, { pressure: 0.5 });
    fire("pointerdown", 130, 240, { pressure: 0.5 });
    fire("pointerup", 130, 240, { pressure: 0.5 });
    fire("pointerdown", 180, 200, { pressure: 0.5 });
    fire("pointerup", 180, 200, { pressure: 0.5 });
    fire("pointerdown", 50, 230, { pressure: 0.5 });
    fire("pointerup", 50, 230, { pressure: 0.5 });
    const closedStroke = store.doc.strokes[store.doc.strokes.length - 1];
    return {
      before,
      strokeCount,
      anchorsBeforeDone,
      tool: stroke.tool,
      closed: stroke.closed,
      points: stroke.points.length,
      width: stroke.width,
      opacity: stroke.opacity,
      color: stroke.color,
      pressure: stroke.pressure,
      firstP: stroke.points[0].p,
      maxP: Math.max(...stroke.points.map((point) => point.p)),
      firstX: stroke.points[0].x,
      firstY: stroke.points[0].y,
      lastX: stroke.points[stroke.points.length - 1].x,
      lastY: stroke.points[stroke.points.length - 1].y,
      undoStep: undoAfter - undoBefore,
      afterUndo,
      afterRedo,
      closedCurve: {
        closed: closedStroke.closed,
        firstX: closedStroke.points[0].x,
        firstY: closedStroke.points[0].y,
        lastX: closedStroke.points[closedStroke.points.length - 1].x,
        lastY: closedStroke.points[closedStroke.points.length - 1].y,
        anchors: view.curveAnchorCount(),
      },
    };
  });
  check(
    "Done commits the curve as one undoable sampled pen stroke with the brush settings",
    curveDone.strokeCount === curveDone.before + 1 &&
      curveDone.anchorsBeforeDone === 2 &&
      curveDone.tool === "pen" &&
      curveDone.closed === true &&
      curveDone.points > 20 &&
      curveDone.width === 22 &&
      Math.abs(curveDone.opacity - 0.8) < 0.001 &&
      curveDone.color === "#2f6f8f" &&
      curveDone.pressure === 0.65 &&
      Math.abs(curveDone.firstP - 0.4) < 0.01 &&
      curveDone.maxP > 0.75 &&
      curveDone.firstX === 60 &&
      curveDone.firstY === 90 &&
      curveDone.lastX === curveDone.firstX &&
      curveDone.lastY === curveDone.firstY &&
      curveDone.undoStep === 1 &&
      curveDone.afterUndo === curveDone.before &&
      curveDone.afterRedo === curveDone.before + 1,
  );
  check(
    "tapping the first point closes the sampled curve",
    curveDone.closedCurve.closed === true &&
      curveDone.closedCurve.firstX === 50 &&
      curveDone.closedCurve.firstY === 230 &&
      curveDone.closedCurve.lastX === 50 &&
      curveDone.closedCurve.lastY === 230 &&
      curveDone.closedCurve.anchors === 0,
  );

  const curveModes = await page.evaluate(() => {
    const view = window.paint.view;
    const store = window.paint.store;
    const overlay = document.getElementById("overlay");
    const fire = (type, x, y, extra = {}) => {
      const rect = overlay.getBoundingClientRect();
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 78,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.5,
          ...extra,
        }),
      );
    };
    const strokesBefore = store.doc.strokes.length;

    fire("pointerdown", 90, 60);
    fire("pointerup", 90, 60);
    fire("pointerdown", 160, 70);
    fire("pointerup", 160, 70);
    const cancelBefore = view.curveAnchorCount();
    document.getElementById("curve-cancel").click();
    const cancelAfter = view.curveAnchorCount();
    const cancelStrokes = store.doc.strokes.length;

    fire("pointerdown", 90, 140);
    fire("pointerup", 90, 140);
    fire("pointerdown", 160, 150);
    fire("pointerup", 160, 150);
    const escapeBefore = view.curveAnchorCount();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const escapeAfter = view.curveAnchorCount();
    const escapeStrokes = store.doc.strokes.length;

    fire("pointerdown", 100, 200);
    fire("pointerup", 100, 200);
    fire("pointerdown", 170, 210);
    fire("pointerup", 170, 210);
    fire("pointerdown", 170, 210);
    fire("pointerup", 170, 210);
    const doubleStroke = store.doc.strokes[store.doc.strokes.length - 1];
    const doubleStrokes = store.doc.strokes.length;
    const doubleAnchors = view.curveAnchorCount();

    fire("pointerdown", 40, 40);
    fire("pointerup", 40, 40);
    const draftAnchors = view.curveAnchorCount();
    document.querySelector('.brush[data-tool="pen"]').click();
    const afterToolAnchors = view.curveAnchorCount();
    const barHiddenAfterTool = document.getElementById("curve-bar").hidden;
    return {
      cancelBefore,
      cancelAfter,
      cancelStrokes,
      escapeBefore,
      escapeAfter,
      escapeStrokes,
      doubleStroke: {
        closed: doubleStroke.closed,
        tool: doubleStroke.tool,
        points: doubleStroke.points.length,
      },
      doubleStrokes,
      doubleAnchors,
      draftAnchors,
      afterToolAnchors,
      barHiddenAfterTool,
      strokesBefore,
    };
  });
  check(
    "Cancel, Escape and switching tools discard the curve, while a double tap finishes it open",
    curveModes.cancelBefore === 2 &&
      curveModes.cancelAfter === 0 &&
      curveModes.cancelStrokes === curveModes.strokesBefore &&
      curveModes.escapeBefore === 2 &&
      curveModes.escapeAfter === 0 &&
      curveModes.escapeStrokes === curveModes.strokesBefore &&
      curveModes.doubleStrokes === curveModes.strokesBefore + 1 &&
      curveModes.doubleStroke.closed === false &&
      curveModes.doubleStroke.tool === "pen" &&
      curveModes.doubleStroke.points > 10 &&
      curveModes.doubleAnchors === 0 &&
      curveModes.draftAnchors === 1 &&
      curveModes.afterToolAnchors === 0 &&
      curveModes.barHiddenAfterTool === true,
  );

  /* --------------------------------------------------------- shape tools */

  const shapeTools = await page.evaluate(() => {
    const view = window.paint.view;
    const store = window.paint.store;
    const overlay = document.getElementById("overlay");
    const fire = (type, x, y, extra = {}) => {
      const rect = overlay.getBoundingClientRect();
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 81,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.4,
          ...extra,
        }),
      );
    };
    const setSlider = (id, value) => {
      const input = document.getElementById(id);
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    document.querySelector('.brush[data-tool="line"]').click();
    setSlider("size-slider", 12);
    setSlider("opacity-slider", 70);
    document.querySelector('.swatch-option[data-color="#c73e1d"]')?.click();
    document.querySelector('#pressure-seg [data-pressure="soft"]')?.click();
    const beforeLine = store.doc.strokes.length;
    const undoBefore = store.undoStack.length;
    fire("pointerdown", 30, 70, { pressure: 0.3 });
    fire("pointermove", 230, 110, { pressure: 0.8, buttons: 1 });
    const preview = view.shapePreviewStrokes()[0];
    const lineMid = {
      active: Boolean(view.shape && view.shape.moved),
      strokeCount: store.doc.strokes.length,
      previewWidth: preview?.width,
      previewColor: preview?.color,
      previewOpacity: preview?.opacity,
      previewPressure: preview?.pressure,
      previewPoints: preview?.points.length,
      previewClosed: preview?.closed,
    };
    fire("pointerup", 230, 110, { pressure: 0.8 });
    const lineStroke = store.doc.strokes[store.doc.strokes.length - 1];
    const line = {
      mid: lineMid,
      before: beforeLine,
      count: store.doc.strokes.length,
      undoStep: store.undoStack.length - undoBefore,
      tool: lineStroke.tool,
      closed: lineStroke.closed,
      points: lineStroke.points.length,
      width: lineStroke.width,
      opacity: lineStroke.opacity,
      color: lineStroke.color,
      pressure: lineStroke.pressure,
      first: lineStroke.points[0],
      last: lineStroke.points[lineStroke.points.length - 1],
      shapeAfter: Boolean(view.shape),
    };
    store.undo();
    line.afterUndo = store.doc.strokes.length;
    store.redo();
    line.afterRedo = store.doc.strokes.length;

    document.querySelector('.brush[data-tool="rectangle"]').click();
    setSlider("size-slider", 16);
    setSlider("opacity-slider", 85);
    document.querySelector('#pressure-seg [data-pressure="natural"]')?.click();
    const beforeRect = store.doc.strokes.length;
    const touch = (type, x, y, extra = {}) => fire(type, x, y, { pointerId: 82, pointerType: "touch", ...extra });
    touch("pointerdown", 40, 140);
    touch("pointermove", 140, 210, { buttons: 1 });
    const rectPreview = view.shapePreviewStrokes()[0];
    const rectMid = {
      kind: view.shape?.kind,
      points: rectPreview?.points.length,
      closed: rectPreview?.closed,
    };
    touch("pointerup", 140, 210);
    const rectStroke = store.doc.strokes[store.doc.strokes.length - 1];
    const rectXs = rectStroke.points.map((point) => point.x);
    const rectYs = rectStroke.points.map((point) => point.y);
    const rect = {
      mid: rectMid,
      before: beforeRect,
      count: store.doc.strokes.length,
      tool: rectStroke.tool,
      closed: rectStroke.closed,
      points: rectStroke.points.length,
      minX: Math.min(...rectXs),
      maxX: Math.max(...rectXs),
      minY: Math.min(...rectYs),
      maxY: Math.max(...rectYs),
      first: rectStroke.points[0],
      last: rectStroke.points[rectStroke.points.length - 1],
    };

    document.querySelector('.brush[data-tool="ellipse"]').click();
    const beforeEllipse = store.doc.strokes.length;
    fire("pointerdown", 160, 150, { pointerId: 83, pressure: 0.4 });
    fire("pointermove", 250, 230, { pointerId: 83, pressure: 0.9, buttons: 1 });
    fire("pointerup", 250, 230, { pointerId: 83, pressure: 0.9 });
    const ellipseStroke = store.doc.strokes[store.doc.strokes.length - 1];
    const ellipseXs = ellipseStroke.points.map((point) => point.x);
    const ellipseYs = ellipseStroke.points.map((point) => point.y);
    const ellipse = {
      before: beforeEllipse,
      count: store.doc.strokes.length,
      tool: ellipseStroke.tool,
      closed: ellipseStroke.closed,
      points: ellipseStroke.points.length,
      minX: Math.min(...ellipseXs),
      maxX: Math.max(...ellipseXs),
      minY: Math.min(...ellipseYs),
      maxY: Math.max(...ellipseYs),
      maxP: Math.max(...ellipseStroke.points.map((point) => point.p)),
      first: ellipseStroke.points[0],
      last: ellipseStroke.points[ellipseStroke.points.length - 1],
      shapeAfter: Boolean(view.shape),
    };
    return { line, rect, ellipse };
  });
  check(
    "Line drags preview with the brush and commit one open sampled pen stroke",
    shapeTools.line.mid.active === true &&
      shapeTools.line.mid.strokeCount === shapeTools.line.before &&
      shapeTools.line.mid.previewWidth === 12 &&
      shapeTools.line.mid.previewColor === "#c73e1d" &&
      Math.abs(shapeTools.line.mid.previewOpacity - 0.7) < 0.001 &&
      shapeTools.line.mid.previewPressure === 1.5 &&
      shapeTools.line.mid.previewPoints > 20 &&
      shapeTools.line.mid.previewClosed === false &&
      shapeTools.line.count === shapeTools.line.before + 1 &&
      shapeTools.line.undoStep === 1 &&
      shapeTools.line.tool === "pen" &&
      shapeTools.line.closed === false &&
      shapeTools.line.points > 20 &&
      shapeTools.line.width === 12 &&
      Math.abs(shapeTools.line.opacity - 0.7) < 0.001 &&
      shapeTools.line.color === "#c73e1d" &&
      shapeTools.line.pressure === 1.5 &&
      shapeTools.line.first.x === 30 &&
      shapeTools.line.first.y === 70 &&
      Math.abs(shapeTools.line.first.p - 0.3) < 0.01 &&
      shapeTools.line.last.x === 230 &&
      shapeTools.line.last.y === 110 &&
      Math.abs(shapeTools.line.last.p - 0.8) < 0.01 &&
      shapeTools.line.shapeAfter === false &&
      shapeTools.line.afterUndo === shapeTools.line.before &&
      shapeTools.line.afterRedo === shapeTools.line.before + 1,
  );
  check(
    "Rectangle and Ellipse drags preview and commit closed sampled pen strokes",
    shapeTools.rect.mid.kind === "rectangle" &&
      shapeTools.rect.mid.points > 20 &&
      shapeTools.rect.mid.closed === true &&
      shapeTools.rect.count === shapeTools.rect.before + 1 &&
      shapeTools.rect.tool === "pen" &&
      shapeTools.rect.closed === true &&
      shapeTools.rect.points > 20 &&
      shapeTools.rect.minX === 40 &&
      shapeTools.rect.maxX === 140 &&
      shapeTools.rect.minY === 140 &&
      shapeTools.rect.maxY === 210 &&
      shapeTools.rect.first.x === 40 &&
      shapeTools.rect.first.y === 140 &&
      shapeTools.rect.last.x === 40 &&
      shapeTools.rect.last.y === 140 &&
      shapeTools.ellipse.count === shapeTools.ellipse.before + 1 &&
      shapeTools.ellipse.tool === "pen" &&
      shapeTools.ellipse.closed === true &&
      shapeTools.ellipse.points > 20 &&
      shapeTools.ellipse.minX >= 159.5 &&
      shapeTools.ellipse.maxX <= 250.5 &&
      shapeTools.ellipse.minY >= 149.5 &&
      shapeTools.ellipse.maxY <= 230.5 &&
      shapeTools.ellipse.minX <= 165 &&
      shapeTools.ellipse.maxX >= 245 &&
      shapeTools.ellipse.minY <= 155 &&
      shapeTools.ellipse.maxY >= 225 &&
      shapeTools.ellipse.maxP > 0.85 &&
      shapeTools.ellipse.first.x === shapeTools.ellipse.last.x &&
      shapeTools.ellipse.first.y === shapeTools.ellipse.last.y &&
      shapeTools.ellipse.shapeAfter === false,
  );

  const shapeLocks = await page.evaluate(() => {
    const view = window.paint.view;
    const store = window.paint.store;
    const overlay = document.getElementById("overlay");
    const screenId = store.activeScreenId;
    window.uiAgent.add({
      type: "frame",
      screenId,
      id: "shape-lock-frame",
      name: "Shape lock",
      rect: { x: 0, y: 0, w: 100, h: 100 },
    });
    window.uiAgent.update({ id: "shape-lock-frame", locked: true });
    const fire = (type, x, y, extra = {}) => {
      const rect = overlay.getBoundingClientRect();
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 86,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.5,
          ...extra,
        }),
      );
    };
    document.querySelector('.brush[data-tool="line"]').click();
    const beforeLockedStart = store.doc.strokes.length;
    fire("pointerdown", 20, 20);
    fire("pointermove", 80, 60, { buttons: 1 });
    const lockedStartMid = Boolean(view.shape);
    fire("pointerup", 80, 60);
    const afterLockedStart = store.doc.strokes.length;

    const locked = window.paintAgent.createLayer({ name: "Locked shape layer", owner: "human" });
    store.change((doc) => {
      const layer = doc.layers.find((item) => item.id === locked.layerId);
      if (layer) layer.locked = true;
    });
    store.setActiveLayer(locked.layerId);
    const lockedBefore = store.doc.strokes.filter((stroke) => stroke.layerId === locked.layerId).length;
    const totalBefore = store.doc.strokes.length;
    document.querySelector('.brush[data-tool="rectangle"]').click();
    fire("pointerdown", 150, 30);
    fire("pointermove", 220, 90, { buttons: 1 });
    fire("pointerup", 220, 90);
    const layerAfter = store.doc.layers.find((item) => item.id === locked.layerId);
    const lastStroke = store.doc.strokes[store.doc.strokes.length - 1];
    return {
      beforeLockedStart,
      lockedStartMid,
      afterLockedStart,
      lockedId: locked.layerId,
      lockedStill: layerAfter?.locked === true,
      lockedBefore,
      lockedAfter: store.doc.strokes.filter((stroke) => stroke.layerId === locked.layerId).length,
      totalBefore,
      totalAfter: store.doc.strokes.length,
      lastLayerId: lastStroke?.layerId || null,
    };
  });
  check(
    "shape drags respect locked UI frames and never draw on a locked layer",
    shapeLocks.lockedStartMid === false &&
      shapeLocks.afterLockedStart === shapeLocks.beforeLockedStart &&
      shapeLocks.lockedStill === true &&
      shapeLocks.lockedAfter === shapeLocks.lockedBefore &&
      shapeLocks.totalAfter === shapeLocks.totalBefore + 1 &&
      shapeLocks.lastLayerId !== shapeLocks.lockedId,
  );

  /* ------------------------------------------------------- row reorder */

  const reorderSetup = await page.evaluate(() => {
    const a = window.paintAgent.createLayer({ name: "Order A", owner: "human" });
    const b = window.paintAgent.createLayer({ name: "Order B", owner: "human" });
    window.uiAgent.screen({ name: "Order Screen B" });
    window.uiAgent.screen({ name: "Order Screen C" });
    return {
      layerA: a.layerId,
      layerB: b.layerId,
      layers: window.paint.store.doc.layers.map((layer) => layer.id),
      screens: window.paint.store.doc.screens.map((screen) => screen.id),
    };
  });
  await page.click("#btn-layers");
  await page.waitForSelector("#sheet-layers.open #layer-list .layer-row", { timeout: 4000 });

  const layerReorder = await page.evaluate(({ layerA, layerB }) => {
    const list = document.getElementById("layer-list");
    const rowA = list.querySelector(`[data-layer-id="${layerA}"]`);
    const rowB = list.querySelector(`[data-layer-id="${layerB}"]`);
    if (!rowA || !rowB) return { ok: false };
    const undoBefore = window.paint.store.undoStack.length;
    const orderBefore = window.paint.store.doc.layers.map((layer) => layer.id);
    const aRect = rowA.getBoundingClientRect();
    const bRect = rowB.getBoundingClientRect();
    const startX = aRect.left + 12;
    const startY = aRect.top + aRect.height / 2;
    const targetY = bRect.top + 2;
    const pointer = (type, y, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
        clientX: startX,
        clientY: y,
      });
    rowA.dispatchEvent(pointer("pointerdown", startY, 1));
    window.dispatchEvent(pointer("pointermove", targetY, 1));
    const indicator = list.querySelector(".layer-drop-indicator");
    const during = {
      dragging: rowA.classList.contains("is-dragging"),
      indicator: Boolean(indicator && !indicator.hidden),
      top: indicator ? indicator.style.top : "",
    };
    window.dispatchEvent(pointer("pointerup", targetY, 0));
    const orderAfter = window.paint.store.doc.layers.map((layer) => layer.id);
    const undoAfter = window.paint.store.undoStack.length;
    const rows = [...list.querySelectorAll("[data-layer-id]")];
    const displayIndexA = rows.findIndex((row) => row.dataset.layerId === layerA);
    const displayIndexB = rows.findIndex((row) => row.dataset.layerId === layerB);
    const indicatorAfter = Boolean(list.querySelector(".layer-drop-indicator"));
    window.paint.store.undo();
    const orderUndo = window.paint.store.doc.layers.map((layer) => layer.id);
    window.paint.store.redo();
    const orderRedo = window.paint.store.doc.layers.map((layer) => layer.id);
    return {
      ok: true,
      undoBefore,
      undoAfter,
      orderBefore,
      orderAfter,
      orderUndo,
      orderRedo,
      displayIndexA,
      displayIndexB,
      indicatorAfter,
      during,
      layerA,
      layerB,
    };
  }, reorderSetup);
  check(
    "dragging a paint layer row shows a drop indicator and reorders layers as one undo step",
    layerReorder.ok &&
      layerReorder.during.dragging === true &&
      layerReorder.during.indicator === true &&
      layerReorder.during.top !== "" &&
      layerReorder.indicatorAfter === false &&
      layerReorder.orderAfter.join("|") !== layerReorder.orderBefore.join("|") &&
      layerReorder.orderBefore.indexOf(layerReorder.layerA) < layerReorder.orderBefore.indexOf(layerReorder.layerB) &&
      layerReorder.orderAfter.indexOf(layerReorder.layerA) > layerReorder.orderAfter.indexOf(layerReorder.layerB) &&
      layerReorder.displayIndexA < layerReorder.displayIndexB &&
      layerReorder.undoAfter === layerReorder.undoBefore + 1 &&
      layerReorder.orderUndo.join("|") === layerReorder.orderBefore.join("|") &&
      layerReorder.orderRedo.join("|") === layerReorder.orderAfter.join("|"),
  );

  const lockedLayerReorder = await page.evaluate(({ layerB }) => {
    const store = window.paint.store;
    store.change((doc) => {
      const layer = doc.layers.find((item) => item.id === layerB);
      if (layer) layer.locked = true;
    });
    const list = document.getElementById("layer-list");
    const row = list.querySelector(`[data-layer-id="${layerB}"]`);
    if (!row) return { ok: false };
    const undoBefore = store.undoStack.length;
    const orderBefore = store.doc.layers.map((layer) => layer.id);
    const rect = row.getBoundingClientRect();
    const pointer = (type, y, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 92,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
        clientX: rect.left + 12,
        clientY: y,
      });
    row.dispatchEvent(pointer("pointerdown", rect.top + rect.height / 2, 1));
    window.dispatchEvent(pointer("pointermove", rect.top - 40, 1));
    const indicator = Boolean(list.querySelector(".layer-drop-indicator"));
    window.dispatchEvent(pointer("pointerup", rect.top - 40, 0));
    return {
      ok: true,
      reorderable: row.dataset.reorderable,
      undoBefore,
      undoAfter: store.undoStack.length,
      orderBefore,
      orderAfter: store.doc.layers.map((layer) => layer.id),
      indicator,
    };
  }, reorderSetup);
  check(
    "a locked paint layer row refuses to move",
    lockedLayerReorder.ok &&
      lockedLayerReorder.reorderable === "false" &&
      lockedLayerReorder.indicator === false &&
      lockedLayerReorder.undoAfter === lockedLayerReorder.undoBefore &&
      lockedLayerReorder.orderAfter.join("|") === lockedLayerReorder.orderBefore.join("|"),
  );

  const screenReorder = await page.evaluate(() => {
    const store = window.paint.store;
    const list = document.getElementById("page-layer-list");
    const screenRows = () => [...list.querySelectorAll('.page-layer-row[data-kind="screen"]')];
    const firstId = store.doc.screens[0].id;
    const row = screenRows().find((item) => item.dataset.uiLayer === firstId);
    if (!row) return { ok: false };
    const targets = screenRows().filter((item) => item !== row);
    if (!targets.length) return { ok: false };
    const last = targets[targets.length - 1];
    const undoBefore = store.undoStack.length;
    const orderBefore = store.doc.screens.map((screen) => screen.id);
    const rect = row.getBoundingClientRect();
    const lastRect = last.getBoundingClientRect();
    const startX = rect.left + 12;
    const startY = rect.top + rect.height / 2;
    const targetY = lastRect.bottom - 2;
    const pointer = (type, y, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 93,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
        clientX: startX,
        clientY: y,
      });
    row.dispatchEvent(pointer("pointerdown", startY, 1));
    window.dispatchEvent(pointer("pointermove", targetY, 1));
    const indicator = list.querySelector(".layer-drop-indicator");
    const during = {
      dragging: row.classList.contains("is-dragging"),
      indicator: Boolean(indicator && !indicator.hidden),
    };
    window.dispatchEvent(pointer("pointerup", targetY, 0));
    const orderAfter = store.doc.screens.map((screen) => screen.id);
    const undoAfter = store.undoStack.length;
    const indicatorAfter = Boolean(list.querySelector(".layer-drop-indicator"));
    store.undo();
    const orderUndo = store.doc.screens.map((screen) => screen.id);
    store.redo();
    const orderRedo = store.doc.screens.map((screen) => screen.id);
    return {
      ok: true,
      undoBefore,
      undoAfter,
      orderBefore,
      orderAfter,
      orderUndo,
      orderRedo,
      during,
      indicatorAfter,
      movedId: firstId,
    };
  });
  check(
    "dragging a screen row shows a drop indicator and reorders screens as one undo step",
    screenReorder.ok &&
      screenReorder.during.dragging === true &&
      screenReorder.during.indicator === true &&
      screenReorder.indicatorAfter === false &&
      screenReorder.orderAfter.join("|") !== screenReorder.orderBefore.join("|") &&
      screenReorder.orderAfter[screenReorder.orderAfter.length - 1] === screenReorder.movedId &&
      screenReorder.undoAfter === screenReorder.undoBefore + 1 &&
      screenReorder.orderUndo.join("|") === screenReorder.orderBefore.join("|") &&
      screenReorder.orderRedo.join("|") === screenReorder.orderAfter.join("|"),
  );

  const lockedScreenReorder = await page.evaluate(() => {
    const store = window.paint.store;
    const list = document.getElementById("page-layer-list");
    const firstId = store.doc.screens[0].id;
    store.change((doc) => {
      const screen = doc.screens.find((item) => item.id === firstId);
      if (screen) screen.locked = true;
    });
    const row = list.querySelector(`.page-layer-row[data-kind="screen"][data-ui-layer="${firstId}"]`);
    if (!row) return { ok: false };
    const orderBefore = store.doc.screens.map((screen) => screen.id);
    const undoBefore = store.undoStack.length;
    const rect = row.getBoundingClientRect();
    const pointer = (type, y, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 94,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
        clientX: rect.left + 12,
        clientY: y,
      });
    row.dispatchEvent(pointer("pointerdown", rect.top + rect.height / 2, 1));
    window.dispatchEvent(pointer("pointermove", rect.bottom + 80, 1));
    const indicator = Boolean(list.querySelector(".layer-drop-indicator"));
    window.dispatchEvent(pointer("pointerup", rect.bottom + 80, 0));
    return {
      ok: true,
      reorderable: row.dataset.reorderable,
      orderBefore,
      orderAfter: store.doc.screens.map((screen) => screen.id),
      undoBefore,
      undoAfter: store.undoStack.length,
      indicator,
    };
  });
  check(
    "a locked screen row refuses to move",
    lockedScreenReorder.ok &&
      lockedScreenReorder.reorderable === "false" &&
      lockedScreenReorder.indicator === false &&
      lockedScreenReorder.undoAfter === lockedScreenReorder.undoBefore &&
      lockedScreenReorder.orderAfter.join("|") === lockedScreenReorder.orderBefore.join("|"),
  );

  await page.evaluate(() => window.setAppMode("builder"));
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 4000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 4000 });
  const boardOrder = await page.evaluate(() => ({
    board: [...document.querySelectorAll("#builder-board .ui-board")].map((board) => board.dataset.screenId),
    doc: window.paint.store.doc.screens.filter((screen) => screen.visible !== false).map((screen) => screen.id),
  }));
  check(
    "reordering screens changes the Screens board order",
    boardOrder.board.join("|") === boardOrder.doc.join("|") &&
      boardOrder.doc[0] === screenReorder.orderAfter[0],
  );

  /* ------------------------------------------------------- presentation */

  await page.evaluate(() => {
    const sheet = document.getElementById("sheet-layers");
    if (sheet && sheet.classList.contains("open")) sheet.querySelector("[data-close]")?.click();
  });
  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 4000 });

  const presentSetup = await page.evaluate(() => {
    const store = window.paint.store;
    let visible = store.doc.screens.filter((screen) => screen.visible !== false);
    if (visible.length < 2) {
      window.uiAgent.screen({ name: "Present Screen B" });
      window.uiAgent.screen({ name: "Present Screen C" });
      visible = store.doc.screens.filter((screen) => screen.visible !== false);
    }
    const activeId = store.activeScreenId;
    const activeVisible = visible.some((screen) => screen.id === activeId);
    const expected = activeVisible ? visible.find((screen) => screen.id === activeId) : visible[0];
    return {
      activeId,
      visibleIds: visible.map((screen) => screen.id),
      visibleNames: visible.map((screen) => screen.name),
      expectedId: expected.id,
      expectedName: expected.name,
      expectedIndex: visible.findIndex((screen) => screen.id === expected.id),
      count: visible.length,
      canvas: { w: store.doc.canvas.width, h: store.doc.canvas.height },
    };
  });

  await page.click("#ui-btn-menu");
  await page.waitForSelector("#sheet-ui-menu.open", { timeout: 4000 });
  await page.click("#ui-btn-present");
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });

  const presentOpen = await page.evaluate((setup) => {
    const store = window.paint.store;
    const presentation = window.paint.presentation;
    const root = document.getElementById("presentation");
    const counter = document.getElementById("presentation-counter");
    const nameEl = document.getElementById("presentation-screen-name");
    const prev = document.getElementById("presentation-prev");
    const next = document.getElementById("presentation-next");
    const topbar = document.querySelector(".topbar");
    const canvasEl = document.getElementById("presentation-canvas");
    const rect = canvasEl.getBoundingClientRect();
    const openState = {
      visible: !root.hidden,
      open: presentation.isOpen(),
      brandSeal: root.querySelector(".presentation-brand .seal")?.textContent.trim(),
      brandWordmark: root.querySelector(".presentation-brand .wordmark")?.textContent.trim(),
      mode: document.body.dataset.mode,
      bodyClass: document.body.classList.contains("presentation-open"),
      topbarHidden: getComputedStyle(topbar).visibility === "hidden",
      sheetClosed: !document.getElementById("sheet-ui-menu").classList.contains("open"),
      screenId: presentation.getScreenId(),
      screenName: nameEl.textContent,
      counter: counter.textContent.trim(),
      index: presentation.getIndex(),
      prevDisabled: prev.disabled,
      nextDisabled: next.disabled,
      pillVisible: getComputedStyle(document.getElementById("presentation-pill")).display !== "none",
      canvasW: canvasEl.width,
      canvasH: canvasEl.height,
      canvasCssW: Math.round(rect.width),
      canvasCssH: Math.round(rect.height),
      canvasData: canvasEl.toDataURL("image/png").length,
      activeBefore: store.activeScreenId,
      undoBefore: store.undoStack.length,
      ratio: canvasEl.width / canvasEl.height,
      docRatio: setup.canvas.w / setup.canvas.h,
    };

    const key = (k) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    for (let i = 0; i < setup.expectedIndex; i += 1) key("ArrowLeft");
    const atFirst = {
      index: presentation.getIndex(),
      screenId: presentation.getScreenId(),
      counter: counter.textContent.trim(),
      prevDisabled: prev.disabled,
      nextDisabled: next.disabled,
    };
    key("ArrowLeft");
    const stuckFirst = presentation.getIndex();
    key("ArrowRight");
    const second = {
      index: presentation.getIndex(),
      screenId: presentation.getScreenId(),
      screenName: nameEl.textContent,
      counter: counter.textContent.trim(),
      prevDisabled: prev.disabled,
    };
    document.getElementById("presentation-prev").click();
    const backFirst = presentation.getIndex();
    const swipe = (fromX, toX) => {
      root.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: "touch",
          isPrimary: true,
          clientX: fromX,
          clientY: 300,
        }),
      );
      root.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: "touch",
          isPrimary: true,
          clientX: toX,
          clientY: 304,
        }),
      );
    };
    swipe(260, 140);
    const afterSwipeLeft = presentation.getIndex();
    swipe(140, 260);
    const afterSwipeRight = presentation.getIndex();
    document.getElementById("presentation-next").click();
    const afterNext = { index: presentation.getIndex(), counter: counter.textContent.trim() };

    return {
      openState,
      atFirst,
      stuckFirst,
      second,
      backFirst,
      afterSwipeLeft,
      afterSwipeRight,
      afterNext,
      activeAfter: store.activeScreenId,
      undoAfter: store.undoStack.length,
      modeAfter: document.body.dataset.mode,
    };
  }, presentSetup);

  check(
    "Present opens from Screens as a full-screen viewer with brand, screen name and counter",
    presentOpen.openState.visible &&
      presentOpen.openState.open &&
      presentOpen.openState.brandSeal === "P" &&
      presentOpen.openState.brandWordmark === "ProgrammArtist" &&
      presentOpen.openState.mode === "builder" &&
      presentOpen.openState.bodyClass &&
      presentOpen.openState.topbarHidden &&
      presentOpen.openState.sheetClosed &&
      presentOpen.openState.screenId === presentSetup.expectedId &&
      presentOpen.openState.screenName === presentSetup.expectedName &&
      presentOpen.openState.counter === `${presentSetup.expectedIndex + 1} of ${presentSetup.count}` &&
      presentOpen.openState.index === presentSetup.expectedIndex &&
      presentOpen.openState.prevDisabled === (presentSetup.expectedIndex === 0) &&
      presentOpen.openState.nextDisabled === (presentSetup.expectedIndex >= presentSetup.count - 1),
  );
  check(
    "Present fits the combined canvas at its aspect ratio and draws the page",
    presentOpen.openState.canvasW > 0 &&
      presentOpen.openState.canvasH > 0 &&
      presentOpen.openState.canvasCssW > 0 &&
      presentOpen.openState.canvasCssH > 0 &&
      presentOpen.openState.canvasData > 500 &&
      presentOpen.openState.pillVisible &&
      Math.abs(presentOpen.openState.ratio - presentOpen.openState.docRatio) < 0.02,
  );
  check(
    "arrow keys, the pill buttons and horizontal swipes move through visible screens",
    presentOpen.atFirst.index === 0 &&
      presentOpen.atFirst.screenId === presentSetup.visibleIds[0] &&
      presentOpen.atFirst.counter === `1 of ${presentSetup.count}` &&
      presentOpen.atFirst.prevDisabled === true &&
      presentOpen.stuckFirst === 0 &&
      presentOpen.second.index === 1 &&
      presentOpen.second.screenId === presentSetup.visibleIds[1] &&
      presentOpen.second.screenName === presentSetup.visibleNames[1] &&
      presentOpen.second.counter === `2 of ${presentSetup.count}` &&
      presentOpen.second.prevDisabled === false &&
      presentOpen.backFirst === 0 &&
      presentOpen.afterSwipeLeft === 1 &&
      presentOpen.afterSwipeRight === 0 &&
      presentOpen.afterNext.index === 1 &&
      presentOpen.afterNext.counter === `2 of ${presentSetup.count}`,
  );
  check(
    "presenting never changes the active screen, the undo stack or the mode",
    presentOpen.activeAfter === presentSetup.activeId &&
      presentOpen.openState.activeBefore === presentSetup.activeId &&
      presentOpen.undoAfter === presentOpen.openState.undoBefore &&
      presentOpen.modeAfter === "builder",
  );

  const presentClosed = await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const root = document.getElementById("presentation");
    const topbar = document.querySelector(".topbar");
    return {
      hidden: root.hidden,
      open: window.paint.presentation.isOpen(),
      bodyClass: document.body.classList.contains("presentation-open"),
      mode: document.body.dataset.mode,
      topbarVisible: getComputedStyle(topbar).visibility !== "hidden",
    };
  });
  check(
    "Esc closes Present and returns to the mode it came from",
    presentClosed.hidden &&
      !presentClosed.open &&
      !presentClosed.bodyClass &&
      presentClosed.mode === "builder" &&
      presentClosed.topbarVisible,
  );

  await page.evaluate(() => window.setAppMode("paint"));
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });
  await page.click("#btn-menu");
  await page.waitForSelector("#sheet-menu.open", { timeout: 4000 });
  await page.click("#btn-present");
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
  const paintPresent = await page.evaluate(() => {
    const root = document.getElementById("presentation");
    const topbar = document.querySelector(".topbar");
    return {
      visible: !root.hidden,
      open: window.paint.presentation.isOpen(),
      mode: document.body.dataset.mode,
      bodyClass: document.body.classList.contains("presentation-open"),
      topbarHidden: getComputedStyle(topbar).visibility === "hidden",
      sheetClosed: !document.getElementById("sheet-menu").classList.contains("open"),
      counter: document.getElementById("presentation-counter").textContent.trim(),
      canvasData: document.getElementById("presentation-canvas").toDataURL("image/png").length,
    };
  });
  check(
    "Paint's Document menu opens Present over the painting with the same viewer",
    paintPresent.visible &&
      paintPresent.open &&
      paintPresent.mode === "paint" &&
      paintPresent.bodyClass &&
      paintPresent.topbarHidden &&
      paintPresent.sheetClosed &&
      paintPresent.counter.endsWith(`of ${presentSetup.count}`) &&
      paintPresent.canvasData > 500,
  );

  await page.click("#presentation-close");
  await page.waitForSelector("#presentation", { state: "hidden", timeout: 4000 });
  const paintPresentClosed = await page.evaluate(() => {
    const topbar = document.querySelector(".topbar");
    return {
      hidden: document.getElementById("presentation").hidden,
      open: window.paint.presentation.isOpen(),
      bodyClass: document.body.classList.contains("presentation-open"),
      mode: document.body.dataset.mode,
      topbarVisible: getComputedStyle(topbar).visibility !== "hidden",
      active: window.paint.store.activeScreenId,
    };
  });
  check(
    "Close returns to Paint with the page untouched",
    paintPresentClosed.hidden &&
      !paintPresentClosed.open &&
      !paintPresentClosed.bodyClass &&
      paintPresentClosed.mode === "paint" &&
      paintPresentClosed.topbarVisible &&
      paintPresentClosed.active === presentSetup.activeId,
  );

  /* ---------------------------------------------------- radial symmetry */

  await page.click("#btn-menu");
  await page.waitForSelector("#sheet-menu.open", { timeout: 4000 });
  await page.click("#btn-guides");
  await page.waitForSelector("#sheet-guides.open", { timeout: 4000 });

  const radialControls = await page.evaluate(() => {
    const symmetry = [...document.querySelectorAll("#guide-symmetry [data-symmetry]")].map((button) => button.dataset.symmetry);
    const repeats = [...document.querySelectorAll("#guide-repeats [data-repeats]")].map((button) => button.dataset.repeats);
    document.querySelector('#guide-symmetry [data-symmetry="radial"]')?.click();
    const selected = {
      symmetry: window.paint.view.guides.symmetry,
      radialOn: document.querySelector('#guide-symmetry [data-symmetry="radial"]')?.classList.contains("is-on"),
    };
    const chosen = [];
    for (const count of [4, 6, 8]) {
      document.querySelector(`#guide-repeats [data-repeats="${count}"]`)?.click();
      chosen.push({
        count,
        value: window.paint.view.guides.repeats,
        on: document.querySelector(`#guide-repeats [data-repeats="${count}"]`)?.classList.contains("is-on"),
      });
    }
    document.querySelector('#guide-repeats [data-repeats="4"]')?.click();
    return {
      symmetry,
      repeats,
      selected,
      chosen,
      finalRepeats: window.paint.view.guides.repeats,
      ops: window.paint.view.symmetryOpsForGuides(),
    };
  });
  check(
    "the Guides sheet offers Radial symmetry with 4, 6 or 8 repeats",
    radialControls.symmetry.join(",") === "none,vertical,horizontal,both,radial" &&
      radialControls.repeats.join(",") === "4,6,8" &&
      radialControls.selected.symmetry === "radial" &&
      radialControls.selected.radialOn === true &&
      radialControls.chosen.every((item) => item.value === item.count && item.on === true) &&
      radialControls.finalRepeats === 4 &&
      radialControls.ops.length === 3,
  );

  await page.click("#sheet-guides [data-close]");
  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 4000 });

  const radialBrush = await page.evaluate(() => {
    const store = window.paint.store;
    const view = window.paint.view;
    store.change((doc) => {
      const unlock = (nodes) => {
        for (const node of nodes || []) {
          node.locked = false;
          unlock(node.children);
        }
      };
      for (const screen of doc.screens || []) {
        screen.locked = false;
        unlock(screen.nodes);
      }
      for (const layer of doc.layers || []) layer.locked = false;
    });
    document.querySelector('.brush[data-tool="pen"]')?.click();
    view.guides.symmetry = "radial";
    view.guides.repeats = 4;
    view.fit();
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    const fire = (type, x, y, buttons = type === "pointerup" ? 0 : 1) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 120,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.6,
        }),
      );
    const doc = store.doc;
    const w = doc.canvas.width;
    const h = doc.canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const filterLayer = store.ensurePaintLayer();
    const before = store.doc.strokes.length;
    const undoBefore = store.undoStack.length;
    fire("pointerdown", cx + w * 0.08, cy - h * 0.04);
    fire("pointermove", cx + w * 0.22, cy - h * 0.12, 1);
    const previewTwins = view.twinStrokes.length;
    fire("pointerup", cx + w * 0.22, cy - h * 0.12, 0);
    const added = store.doc.strokes.slice(before);
    const undoAfter = store.undoStack.length;
    const rotate = (point, turns) => {
      const angle = turns * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const dx = point.x - w / 2;
      const dy = point.y - h / 2;
      return {
        x: Math.round((w / 2 + dx * cos - dy * sin) * 100) / 100,
        y: Math.round((h / 2 + dx * sin + dy * cos) * 100) / 100,
      };
    };
    const root = added[0];
    const geometryOk =
      added.length === 4 &&
      added.every((stroke, index) => {
        if (stroke.layerId !== filterLayer || stroke.tool !== "pen" || stroke.points.length !== root.points.length) {
          return false;
        }
        return stroke.points.every((point, pointIndex) => {
          const expected = rotate(root.points[pointIndex], index / 4);
          return (
            Math.abs(point.x - expected.x) < 0.06 &&
            Math.abs(point.y - expected.y) < 0.06 &&
            point.p === root.points[pointIndex].p
          );
        });
      });
    store.undo();
    const afterUndo = store.doc.strokes.length;
    store.redo();
    const afterRedo = store.doc.strokes.length;
    return {
      before,
      added: added.length,
      previewTwins,
      geometryOk,
      undoStep: undoAfter - undoBefore,
      afterUndo,
      afterRedo,
    };
  });
  check(
    "a brush stroke with Radial symmetry previews and commits four petals as one undo step on one layer",
    radialBrush.previewTwins === 3 &&
      radialBrush.added === 4 &&
      radialBrush.geometryOk &&
      radialBrush.undoStep === 1 &&
      radialBrush.afterUndo === radialBrush.before &&
      radialBrush.afterRedo === radialBrush.before + 4,
  );

  const radialGuides = await page.evaluate(() => {
    const view = window.paint.view;
    const doc = window.paint.store.doc;
    view.guides.symmetry = "radial";
    view.guides.repeats = 4;
    view.paint();
    const overlay = document.getElementById("overlay");
    const ctx = overlay.getContext("2d");
    const sampleMax = (docX, docY) => {
      const px = Math.round((view.panX + docX * view.zoom) * view.dpr);
      const py = Math.round((view.panY + docY * view.zoom) * view.dpr);
      let max = 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const x = Math.max(0, Math.min(overlay.width - 1, px + dx));
          const y = Math.max(0, Math.min(overlay.height - 1, py + dy));
          max = Math.max(max, ctx.getImageData(x, y, 1, 1).data[3]);
        }
      }
      return max;
    };
    return {
      centre: sampleMax(doc.canvas.width / 2, doc.canvas.height / 2),
      ray: sampleMax(doc.canvas.width * 0.75, doc.canvas.height / 2),
    };
  });
  check(
    "radial symmetry axes draw on the overlay as guide lines",
    radialGuides.centre > 16 && radialGuides.ray > 16,
  );

  const radialCurve = await page.evaluate(() => {
    const store = window.paint.store;
    const view = window.paint.view;
    view.guides.symmetry = "radial";
    view.guides.repeats = 6;
    document.querySelector('.brush[data-tool="curve"]')?.click();
    view.fit();
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    const fire = (type, x, y, buttons = type === "pointerup" ? 0 : 1, pressure = 0.6) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 121,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure,
        }),
      );
    const doc = store.doc;
    const w = doc.canvas.width;
    const h = doc.canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const before = store.doc.strokes.length;
    const undoBefore = store.undoStack.length;
    fire("pointerdown", cx - w * 0.28, cy - h * 0.1, 1, 0.5);
    fire("pointerup", cx - w * 0.28, cy - h * 0.1, 0, 0.5);
    fire("pointerdown", cx - w * 0.06, cy - h * 0.22, 1, 0.8);
    fire("pointermove", cx - w * 0.02, cy - h * 0.34, 1, 0.8);
    fire("pointerup", cx - w * 0.02, cy - h * 0.34, 0, 0.8);
    const previewStrokes = view.curvePreviewStrokes().length;
    document.getElementById("curve-done").click();
    const added = store.doc.strokes.slice(before);
    const undoAfter = store.undoStack.length;
    const rotate = (point, turns) => {
      const angle = turns * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const dx = point.x - w / 2;
      const dy = point.y - h / 2;
      return {
        x: Math.round((w / 2 + dx * cos - dy * sin) * 100) / 100,
        y: Math.round((h / 2 + dx * sin + dy * cos) * 100) / 100,
      };
    };
    const root = added[0];
    const geometryOk =
      added.length === 6 &&
      added.every((stroke, index) => {
        if (
          stroke.layerId !== root.layerId ||
          stroke.tool !== "pen" ||
          stroke.closed !== true ||
          stroke.points.length !== root.points.length
        ) {
          return false;
        }
        return stroke.points.every((point, pointIndex) => {
          const expected = rotate(root.points[pointIndex], index / 6);
          return Math.abs(point.x - expected.x) < 0.06 && Math.abs(point.y - expected.y) < 0.06;
        });
      });
    store.undo();
    const afterUndo = store.doc.strokes.length;
    store.redo();
    const afterRedo = store.doc.strokes.length;
    return {
      before,
      added: added.length,
      previewStrokes,
      geometryOk,
      undoStep: undoAfter - undoBefore,
      afterUndo,
      afterRedo,
    };
  });
  check(
    "the curve pen previews six radial petals and commits them together as one undo step",
    radialCurve.previewStrokes === 6 &&
      radialCurve.added === 6 &&
      radialCurve.geometryOk &&
      radialCurve.undoStep === 1 &&
      radialCurve.afterUndo === radialCurve.before &&
      radialCurve.afterRedo === radialCurve.before + 6,
  );

  const radialShape = await page.evaluate(() => {
    const store = window.paint.store;
    const view = window.paint.view;
    view.guides.symmetry = "radial";
    view.guides.repeats = 4;
    document.querySelector('.brush[data-tool="rectangle"]')?.click();
    view.fit();
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    const fire = (type, x, y, buttons = type === "pointerup" ? 0 : 1) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 122,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.6,
        }),
      );
    const doc = store.doc;
    const w = doc.canvas.width;
    const h = doc.canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const before = store.doc.strokes.length;
    const undoBefore = store.undoStack.length;
    fire("pointerdown", cx + w * 0.05, cy + h * 0.05);
    fire("pointermove", cx + w * 0.2, cy + h * 0.15, 1);
    const previewStrokes = view.shapePreviewStrokes().length;
    fire("pointerup", cx + w * 0.2, cy + h * 0.15, 0);
    const added = store.doc.strokes.slice(before);
    return {
      previewStrokes,
      added: added.length,
      closed: added.every((stroke) => stroke.closed === true),
      sameLayer: added.every((stroke) => stroke.layerId === added[0].layerId),
      undoStep: store.undoStack.length - undoBefore,
    };
  });
  check(
    "a shape drag with Radial symmetry previews and commits its petals on one layer",
    radialShape.previewStrokes === 4 &&
      radialShape.added === 4 &&
      radialShape.closed &&
      radialShape.sameLayer &&
      radialShape.undoStep === 1,
  );

  /* ---------------------------------------------- per-screen paint pages */

  await page.evaluate(() => window.setAppMode("builder"));
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 4000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 4000 });
  await page.click("#ui-btn-menu");
  await page.waitForSelector("#sheet-ui-menu.open", { timeout: 4000 });

  const paintPageSetup = await page.evaluate(() => {
    const store = window.paint.store;
    let visible = store.doc.screens.filter((item) => item.visible !== false);
    if (visible.length < 2) {
      window.uiAgent.screen({ name: "Paint Page Test" });
      visible = store.doc.screens.filter((item) => item.visible !== false);
    }
    const screen = visible.find((item) => item.id === store.activeScreenId) || visible[0];
    if (screen && store.activeScreenId !== screen.id) store.setActiveScreen(screen.id);
    return {
      screenId: screen.id,
      sharedStrokes: store.doc.strokes.length,
      pagesBefore: (store.doc.paintPages || []).length,
      selectValue: document.getElementById("ui-paint-page-select")?.value || "",
      options: [...document.querySelectorAll("#ui-paint-page-select option")].map((option) => option.value),
      note: document.getElementById("ui-paint-page-note")?.textContent || "",
      otherScreenId: visible.find((item) => item.id !== screen.id)?.id || null,
    };
  });
  check(
    "the Screens menu lets a screen reuse the shared paint page or pick another",
    paintPageSetup.selectValue === "shared" &&
      paintPageSetup.options.includes("shared") &&
      /shared/i.test(paintPageSetup.note) &&
      paintPageSetup.sharedStrokes > 0 &&
      paintPageSetup.otherScreenId !== null,
  );

  await page.click("#ui-paint-page-new");
  const uniquePaintPage = await page.evaluate((setup) => {
    const store = window.paint.store;
    const doc = store.doc;
    const screen = doc.screens.find((item) => item.id === setup.screenId);
    const page = (doc.paintPages || [])[doc.paintPages.length - 1];
    return {
      pagesAfter: (doc.paintPages || []).length,
      pageId: page ? page.id : null,
      screenPaintPageId: screen ? screen.paintPageId : null,
      clonedStrokes: page ? page.strokes.length : -1,
      sharedStrokes: doc.strokes.length,
      selectValue: document.getElementById("ui-paint-page-select")?.value || "",
      options: [...document.querySelectorAll("#ui-paint-page-select option")].map((option) => option.value),
      note: document.getElementById("ui-paint-page-note")?.textContent || "",
    };
  }, paintPageSetup);
  check(
    "giving a screen its own paint page copies its painting and leaves the shared page alone",
    uniquePaintPage.pagesAfter === paintPageSetup.pagesBefore + 1 &&
      uniquePaintPage.pageId &&
      uniquePaintPage.screenPaintPageId === uniquePaintPage.pageId &&
      uniquePaintPage.clonedStrokes === paintPageSetup.sharedStrokes &&
      uniquePaintPage.sharedStrokes === paintPageSetup.sharedStrokes &&
      uniquePaintPage.selectValue === uniquePaintPage.pageId &&
      uniquePaintPage.options.includes(uniquePaintPage.pageId) &&
      /own paint page/i.test(uniquePaintPage.note),
  );

  await page.click("#sheet-ui-menu [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 4000 });
  await page.evaluate(() => window.setAppMode("paint"));
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });

  const uniquePaintStroke = await page.evaluate(({ screenId, pageId }) => {
    const store = window.paint.store;
    const view = window.paint.view;
    view.guides.symmetry = "none";
    window.setAppMode("paint");
    document.querySelector('.brush[data-tool="pen"]')?.click();
    view.fit();
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    const fire = (type, x, y, buttons) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 133,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.6,
        }),
      );
    const paint = store.paintPage(screenId);
    const w = paint.canvas.width;
    const h = paint.canvas.height;
    const sharedBefore = store.doc.strokes.length;
    const pageBefore = paint.strokes.length;
    fire("pointerdown", w * 0.2, h * 0.3, 1);
    fire("pointermove", w * 0.7, h * 0.6, 1);
    fire("pointerup", w * 0.7, h * 0.6, 0);
    const pageAfter = store.paintPage(screenId);
    return {
      activePageId: paint.id,
      sharedBefore,
      sharedAfter: store.doc.strokes.length,
      pageBefore,
      pageAfter: pageAfter.strokes.length,
      paintDocStrokes: store.paintDoc(screenId).strokes.length,
      pageId,
    };
  }, { screenId: paintPageSetup.screenId, pageId: uniquePaintPage.pageId });
  check(
    "painting in Paint mode lands on the active screen's unique paint page, not the shared one",
    uniquePaintStroke.activePageId === uniquePaintStroke.pageId &&
      uniquePaintStroke.pageAfter === uniquePaintStroke.pageBefore + 1 &&
      uniquePaintStroke.sharedAfter === uniquePaintStroke.sharedBefore &&
      uniquePaintStroke.paintDocStrokes === uniquePaintStroke.pageAfter,
  );

  await page.evaluate(() => window.setAppMode("builder"));
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 4000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 4000 });
  const boardPaintPages = await page.evaluate(({ screenId, otherScreenId }) => {
    const uniqueBoard = document.querySelector(`#builder-board .ui-board[data-screen-id="${screenId}"]`);
    const sharedBoard = document.querySelector(`#builder-board .ui-board[data-screen-id="${otherScreenId}"]`);
    const uniqueBackdrop = uniqueBoard ? uniqueBoard.querySelector("canvas.ui-paint-backdrop") : null;
    const sharedBackdrop = sharedBoard ? sharedBoard.querySelector("canvas.ui-paint-backdrop") : null;
    if (!uniqueBackdrop || !sharedBackdrop) return { ok: false };
    return {
      ok: true,
      unique: uniqueBackdrop.toDataURL(),
      shared: sharedBackdrop.toDataURL(),
    };
  }, { screenId: paintPageSetup.screenId, otherScreenId: paintPageSetup.otherScreenId });
  check(
    "the Screens board draws each screen with its own paint page behind the UI",
    boardPaintPages.ok && boardPaintPages.unique !== boardPaintPages.shared,
  );

  await page.click("#ui-btn-menu");
  await page.waitForSelector("#sheet-ui-menu.open", { timeout: 4000 });
  const reusePaintPage = await page.evaluate(({ otherScreenId, pageId, screenId }) => {
    const store = window.paint.store;
    store.setActiveScreen(otherScreenId);
    const select = document.getElementById("ui-paint-page-select");
    const beforeValue = select.value;
    select.value = pageId;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const reusedScreen = store.doc.screens.find((item) => item.id === otherScreenId);
    const samePainting =
      store.paintDoc(otherScreenId).strokes.length === store.paintDoc(screenId).strokes.length &&
      store.paintPage(otherScreenId).id === pageId;
    select.value = "shared";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const backToShared = store.paintPage(otherScreenId).id === "shared";
    const cleared = !store.doc.screens.find((item) => item.id === otherScreenId).paintPageId;
    return {
      beforeValue,
      reusedPageId: reusedScreen ? reusedScreen.paintPageId : null,
      afterReuseValue: select.value,
      samePainting,
      backToShared,
      cleared,
    };
  }, {
    otherScreenId: paintPageSetup.otherScreenId,
    pageId: uniquePaintPage.pageId,
    screenId: paintPageSetup.screenId,
  });
  check(
    "another screen can reuse the same paint page from the picker and switch back to shared",
    reusePaintPage.beforeValue === "shared" &&
      reusePaintPage.reusedPageId === uniquePaintPage.pageId &&
      reusePaintPage.samePainting &&
      reusePaintPage.backToShared &&
      reusePaintPage.cleared,
  );
  await page.click("#sheet-ui-menu [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 4000 });

  /* ---------------------------------------------- template designs tab */

  await page.evaluate(() => window.setAppMode("paint"));
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });
  await page.click("#btn-new-page");
  await page.waitForSelector("#start-screen:not([hidden])", { timeout: 4000 });
  const designTabState = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll("#start-tabs [data-start-tab]")];
    document.getElementById("start-tab-designs")?.click();
    const cards = [...document.querySelectorAll("#start-designs .start-template")];
    return {
      tabs: tabs.map((tab) => tab.textContent.trim()),
      designsVisible: Boolean(document.getElementById("start-panel-designs") && !document.getElementById("start-panel-designs").hidden),
      sizesHidden: Boolean(document.getElementById("start-panel-sizes")?.hidden),
      names: cards.map((card) => card.querySelector(".start-card-name")?.textContent || ""),
      sizes: cards.map((card) => card.querySelector(".start-card-size")?.textContent || ""),
      previews: cards.every((card) => Boolean(card.querySelector("svg.start-thumb"))),
      selected: document.getElementById("start-tab-designs")?.getAttribute("aria-selected"),
    };
  });
  check(
    "the start screen has a separate Template designs tab of ready-made screens",
    designTabState.tabs.join(", ") === "Page sizes, Template designs" &&
      designTabState.designsVisible &&
      designTabState.sizesHidden &&
      designTabState.names.join(", ") === "Welcome screen, Desktop landing" &&
      designTabState.sizes.every((size) => /\d+ × \d+ px/.test(size)) &&
      designTabState.previews &&
      designTabState.selected === "true",
  );
  await page.click('#start-designs [data-template-id="welcome-screen"]');
  await page.waitForFunction(
    () => {
      const doc = window.paint.store.doc;
      const screen = document.getElementById("start-screen");
      return (
        Boolean(screen) &&
        screen.hidden === true &&
        doc.name === "Welcome screen" &&
        doc.screens[0]?.id === "screen-welcome" &&
        doc.screens[0]?.nodes.length > 0
      );
    },
    null,
    { timeout: 6000 },
  );
  await page.click("#btn-new-page");
  await page.waitForSelector("#start-screen:not([hidden])", { timeout: 4000 });
  const reopenedTabs = await page.evaluate(() => ({
    sizesVisible: Boolean(document.getElementById("start-panel-sizes") && !document.getElementById("start-panel-sizes").hidden),
    designsHidden: Boolean(document.getElementById("start-panel-designs")?.hidden),
    selected: [...document.querySelectorAll("#start-tabs [data-start-tab]")].find((tab) => tab.classList.contains("is-on"))?.textContent.trim(),
  }));
  check(
    "a Template designs card opens its filled design and the start screen returns to Page sizes",
    reopenedTabs.sizesVisible && reopenedTabs.designsHidden && reopenedTabs.selected === "Page sizes",
  );
  await page.click('#start-templates [data-template-id="desktop"]');
  await page.waitForFunction(
    () => {
      const doc = window.paint.store.doc;
      const screen = document.getElementById("start-screen");
      return (
        Boolean(screen) &&
        screen.hidden === true &&
        doc.name === "Desktop page" &&
        doc.canvas.width === 1440 &&
        doc.canvas.height === 900 &&
        doc.screens[0]?.nodes.length === 0
      );
    },
    null,
    { timeout: 6000 },
  );
  check("a desktop pixel-size template opens a blank desktop page", true);

  /* ---------------------------------------------------------- eyedropper */

  const eyedropperTool = await page.evaluate(() => {
    const button = document.querySelector('.brush[data-tool="eyedropper"]');
    if (!button) return { ok: false };
    button.click();
    const view = window.paint.view;
    view.fit();
    return {
      ok: true,
      label: button.querySelector(".brush-label")?.textContent.trim() || "",
      title: button.getAttribute("title") || "",
      pressed: button.getAttribute("aria-pressed"),
      tool: view.style.tool,
    };
  });
  check(
    "the Eyedropper sits in the Paint dock and becomes the active tool",
    eyedropperTool.ok &&
      eyedropperTool.label === "Eyedropper" &&
      eyedropperTool.title === "Eyedropper" &&
      eyedropperTool.pressed === "true" &&
      eyedropperTool.tool === "eyedropper",
  );

  const blankPick = await page.evaluate(() => {
    const store = window.paint.store;
    const view = window.paint.view;
    const overlay = document.getElementById("overlay");
    const doc = store.doc;
    view.fit();
    const rect = overlay.getBoundingClientRect();
    const x = doc.canvas.width * 0.5;
    const y = doc.canvas.height * 0.5;
    const beforeStrokes = doc.strokes.length;
    const beforeUndo = store.undoStack.length;
    const fire = (type) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 141,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerdown" ? 1 : 0,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.5,
        }),
      );
    fire("pointerdown");
    fire("pointerup");
    return {
      color: view.style.color,
      expected: doc.canvas.background.toLowerCase(),
      custom: document.getElementById("custom-color").value,
      toast: document.getElementById("toast").textContent,
      undoBefore: beforeUndo,
      undoAfter: store.undoStack.length,
      strokesBefore: beforeStrokes,
      strokesAfter: store.doc.strokes.length,
      tool: view.style.tool,
    };
  });
  check(
    "tapping blank paper with the Eyedropper picks the paper colour, updates the custom colour and adds no undo step",
    blankPick.color === blankPick.expected &&
      blankPick.custom === blankPick.expected &&
      blankPick.toast.toLowerCase().includes(blankPick.expected) &&
      blankPick.undoAfter === blankPick.undoBefore &&
      blankPick.strokesAfter === blankPick.strokesBefore &&
      blankPick.tool === "eyedropper",
  );

  const compositePick = await page.evaluate(() => {
    const store = window.paint.store;
    const view = window.paint.view;
    const overlay = document.getElementById("overlay");
    const rect = overlay.getBoundingClientRect();
    view.fit();
    window.paintAgent.shape({
      kind: "rect",
      rect: { x: 100, y: 100, w: 200, h: 200 },
      fill: "#c73e1d",
      width: 0,
      opacity: 1,
    });
    window.uiAgent.add({
      type: "rect",
      screenId: store.activeScreenId,
      id: "eyedropper-ui",
      rect: { x: 500, y: 200, w: 200, h: 160 },
      style: { fill: "#00aa00" },
    });
    const beforeUndo = store.undoStack.length;
    const beforeStrokes = store.doc.strokes.length;
    const fire = (x, y) => {
      const clientX = rect.left + view.panX + x * view.zoom;
      const clientY = rect.top + view.panY + y * view.zoom;
      for (const type of ["pointerdown", "pointerup"]) {
        overlay.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 142,
            pointerType: "pen",
            isPrimary: true,
            button: 0,
            buttons: type === "pointerdown" ? 1 : 0,
            clientX,
            clientY,
            pressure: 0.5,
          }),
        );
      }
    };
    fire(120, 120);
    const painting = view.style.color;
    const paintingToast = document.getElementById("toast").textContent;
    fire(600, 280);
    const layout = view.style.color;
    const layoutToast = document.getElementById("toast").textContent;
    return {
      painting,
      layout,
      paintingToast,
      layoutToast,
      custom: document.getElementById("custom-color").value,
      undoBefore: beforeUndo,
      undoAfter: store.undoStack.length,
      strokesBefore: beforeStrokes,
      strokesAfter: store.doc.strokes.length,
      tool: view.style.tool,
    };
  });
  check(
    "the Eyedropper reads the painting and the visible UI layout together without changing strokes or undo",
    compositePick.painting === "#c73e1d" &&
      compositePick.layout === "#00aa00" &&
      compositePick.custom === "#00aa00" &&
      compositePick.paintingToast.toLowerCase().includes("#c73e1d") &&
      compositePick.layoutToast.toLowerCase().includes("#00aa00") &&
      compositePick.undoAfter === compositePick.undoBefore &&
      compositePick.strokesAfter === compositePick.strokesBefore &&
      compositePick.tool === "eyedropper",
  );

  /* ------------------------------------------------------ recent colours */

  await page.click("#btn-color");
  await page.waitForSelector("#sheet-color.open", { timeout: 4000 });
  const recentRow = await page.evaluate(() => {
    const row = document.getElementById("recent-colors");
    const labels = [...document.querySelectorAll("#sheet-color .field-label")].map((el) => el.textContent.trim());
    return { exists: Boolean(row), label: labels.includes("Recent") };
  });
  check("the colour sheet has a Recent colours row", recentRow.exists && recentRow.label);

  const recentBehaviour = await page.evaluate(() => {
    const ui = window.paint.ui;
    const rowColors = () => [...document.querySelectorAll("#recent-colors .recent-swatch")].map((button) => button.dataset.color);
    for (let index = 1; index <= 10; index += 1) {
      ui.rememberRecentColor(`#0000${index.toString(16).padStart(2, "0")}`);
    }
    const afterTen = rowColors();
    ui.rememberRecentColor("#000005");
    const afterDuplicate = rowColors();
    document.querySelector('#palette .swatch-option[data-color="#2f6f8f"]').click();
    const afterPalette = rowColors();
    const custom = document.getElementById("custom-color");
    custom.value = "#abcdef";
    custom.dispatchEvent(new Event("input", { bubbles: true }));
    const afterCustom = rowColors();
    return {
      afterTen,
      afterDuplicate,
      afterPalette,
      afterCustom,
      stored: JSON.parse(localStorage.getItem("paint.recentColors") || "[]"),
      customValue: custom.value,
      color: window.paint.view.style.color,
    };
  });
  check(
    "the Recent row keeps eight colours newest first without duplicates and follows palette and custom changes",
    recentBehaviour.afterTen.length === 8 &&
      recentBehaviour.afterTen[0] === "#00000a" &&
      recentBehaviour.afterTen[7] === "#000003" &&
      recentBehaviour.afterDuplicate[0] === "#000005" &&
      new Set(recentBehaviour.afterDuplicate).size === 8 &&
      recentBehaviour.afterPalette[0] === "#2f6f8f" &&
      recentBehaviour.afterPalette.length === 8 &&
      recentBehaviour.afterCustom[0] === "#abcdef" &&
      recentBehaviour.customValue === "#abcdef" &&
      recentBehaviour.color === "#abcdef" &&
      recentBehaviour.stored.join("|") === recentBehaviour.afterCustom.join("|"),
  );

  const eyedropperRecent = await page.evaluate(() => {
    const view = window.paint.view;
    const overlay = document.getElementById("overlay");
    document.querySelector('.brush[data-tool="eyedropper"]').click();
    view.fit();
    const doc = window.paint.store.doc;
    const rect = overlay.getBoundingClientRect();
    const x = doc.canvas.width * 0.8;
    const y = doc.canvas.height * 0.8;
    for (const type of ["pointerdown", "pointerup"]) {
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 151,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerdown" ? 1 : 0,
          clientX: rect.left + view.panX + x * view.zoom,
          clientY: rect.top + view.panY + y * view.zoom,
          pressure: 0.5,
        }),
      );
    }
    const stored = JSON.parse(localStorage.getItem("paint.recentColors") || "[]");
    return {
      picked: view.style.color,
      expected: doc.canvas.background.toLowerCase(),
      first: document.querySelector("#recent-colors .recent-swatch")?.dataset.color || "",
      storedFirst: stored[0] || "",
    };
  });
  check(
    "an Eyedropper pick moves its colour to the front of the Recent row",
    eyedropperRecent.picked === eyedropperRecent.expected &&
      eyedropperRecent.first === eyedropperRecent.picked &&
      eyedropperRecent.storedFirst === eyedropperRecent.picked,
  );

  const paintedRecent = await page.evaluate(() => {
    const view = window.paint.view;
    const overlay = document.getElementById("overlay");
    view.fit();
    document.querySelector('.brush[data-tool="pen"]').click();
    view.style.color = "#fedcba";
    const doc = window.paint.store.doc;
    const rect = overlay.getBoundingClientRect();
    const startX = rect.left + view.panX + doc.canvas.width * 0.9 * view.zoom;
    const startY = rect.top + view.panY + doc.canvas.height * 0.8 * view.zoom;
    const endX = startX - 40;
    const endY = startY - 24;
    const fire = (type, x, y, buttons) =>
      overlay.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 152,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons,
          clientX: x,
          clientY: y,
          pressure: 0.5,
        }),
      );
    fire("pointerdown", startX, startY, 1);
    fire("pointermove", endX, endY, 1);
    fire("pointerup", endX, endY, 0);
    return {
      first: document.querySelector("#recent-colors .recent-swatch")?.dataset.color || "",
      stored: JSON.parse(localStorage.getItem("paint.recentColors") || "[]"),
    };
  });
  check(
    "a colour used to paint moves to the front of the Recent row",
    paintedRecent.first === "#fedcba" && paintedRecent.stored[0] === "#fedcba",
  );

  await page.waitForTimeout(1200);
  const recentBeforeReload = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("paint.recentColors") || "[]"),
  );
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  const recentAfterReload = await page.evaluate((expected) => {
    const buttons = [...document.querySelectorAll("#recent-colors .recent-swatch")];
    const colors = buttons.map((button) => button.dataset.color);
    if (buttons[1]) buttons[1].click();
    const clicked = buttons[1] ? buttons[1].dataset.color : "";
    return {
      expected,
      colors,
      clicked,
      currentColor: window.paint.view.style.color,
      custom: document.getElementById("custom-color").value,
      firstAfterClick: document.querySelector("#recent-colors .recent-swatch")?.dataset.color || "",
      stored: JSON.parse(localStorage.getItem("paint.recentColors") || "[]"),
    };
  }, recentBeforeReload);
  check(
    "recent colours persist across reloads and tapping a recent swatch makes it the current colour",
    recentBeforeReload.length === 8 &&
      recentBeforeReload[0] === "#fedcba" &&
      recentAfterReload.colors.join("|") === recentBeforeReload.join("|") &&
      recentAfterReload.clicked &&
      recentAfterReload.currentColor === recentAfterReload.clicked &&
      recentAfterReload.custom === recentAfterReload.clicked &&
      recentAfterReload.firstAfterClick === recentAfterReload.clicked &&
      recentAfterReload.stored[0] === recentAfterReload.clicked &&
      new Set(recentAfterReload.stored).size === recentAfterReload.stored.length,
  );

  /* --------------------------------------------------------- layer duplicate */

  await page.evaluate(() => {
    const start = document.getElementById("start-screen");
    if (start && !start.hidden) document.getElementById("start-continue")?.click();
    window.setAppMode("paint");
  });
  await page.waitForFunction(() => document.body.dataset.mode === "paint", null, { timeout: 4000 });
  const duplicateSetup = await page.evaluate(async () => {
    const store = window.paint.store;
    const agent = window.paintAgent;
    const TINY_PNG =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const created = agent.createLayer({ name: "Dup Me", opacity: 0.6, blend: "multiply", visible: true });
    const layerId = created.layerId;
    agent.stroke({ layerId, points: [[20, 20], [80, 80]], color: "#123456", width: 6, tool: "pen" });
    agent.shape({ layerId, kind: "rect", rect: { x: 10, y: 10, w: 30, h: 20 }, fill: "#f3b455", width: 0 });
    await agent.image({ layerId, png: TINY_PNG, rect: { x: 10, y: 10, w: 20, h: 20 } });
    store.change((doc) => {
      const layer = doc.layers.find((item) => item.id === layerId);
      if (layer) layer.visible = false;
    });
    store.setActiveLayer(layerId);
    const layer = store.activeLayer;
    const strokes = store.paintDoc().strokes.filter((stroke) => stroke.layerId === layerId);
    const images = store.paintDoc().images.filter((image) => image.layerId === layerId);
    return {
      layerId,
      name: layer.name,
      opacity: layer.opacity,
      blend: layer.blend,
      visible: layer.visible,
      owner: layer.owner,
      type: layer.type,
      layers: store.doc.layers.map((item) => item.id),
      strokeIds: strokes.map((stroke) => stroke.id),
      strokeSeeds: strokes.map((stroke) => stroke.seed),
      strokeZ: strokes.map((stroke) => stroke.z),
      imageIds: images.map((image) => image.id),
      imageZ: images.map((image) => image.z),
      strokeCount: strokes.length,
      imageCount: images.length,
      undoBefore: store.undoStack.length,
    };
  });
  await page.click("#btn-layers");
  await page.waitForSelector("#sheet-layers.open", { timeout: 4000 });
  const duplicateButton = await page.evaluate(() => {
    const button = document.getElementById("layer-duplicate");
    return { exists: Boolean(button), label: button ? button.textContent.trim() : "" };
  });
  check(
    "the paint layer editor has a Duplicate layer button",
    duplicateButton.exists && /duplicate/i.test(duplicateButton.label),
  );
  await page.click("#layer-duplicate");
  const duplicateResult = await page.evaluate((setup) => {
    const store = window.paint.store;
    const layers = store.doc.layers;
    const originalIndex = layers.findIndex((item) => item.id === setup.layerId);
    const source = layers[originalIndex];
    const copy = layers[originalIndex + 1];
    if (!source || !copy) return { ok: false };
    const strokes = store.paintDoc().strokes;
    const images = store.paintDoc().images;
    const sourceStrokes = strokes.filter((stroke) => stroke.layerId === source.id);
    const copyStrokes = strokes.filter((stroke) => stroke.layerId === copy.id);
    const sourceImages = images.filter((image) => image.layerId === source.id);
    const copyImages = images.filter((image) => image.layerId === copy.id);
    const activeLayerId = store.activeLayerId;
    const editorName = document.getElementById("layer-name").value;
    const rows = [...document.querySelectorAll("#layer-list .layer-row")].map((row) => row.dataset.layerId);
    const result = {
      ok: true,
      originalIndex,
      copyIndex: originalIndex + 1,
      copyId: copy.id,
      copyName: copy.name,
      copyOpacity: copy.opacity,
      copyBlend: copy.blend,
      copyVisible: copy.visible,
      copyOwner: copy.owner,
      copyType: copy.type,
      copyLocked: copy.locked,
      activeLayerId,
      editorName,
      rows,
      undoBefore: setup.undoBefore,
      undoAfter: store.undoStack.length,
      sourceStrokes: sourceStrokes.length,
      copyStrokes: copyStrokes.length,
      sourceImages: sourceImages.length,
      copyImages: copyImages.length,
      freshStrokeIds: copyStrokes.every((stroke) => !setup.strokeIds.includes(stroke.id) && !sourceStrokes.some((item) => item.id === stroke.id)),
      freshStrokeSeeds: copyStrokes.every((stroke) => !setup.strokeSeeds.includes(stroke.seed) && !sourceStrokes.some((item) => item.seed === stroke.seed)),
      sameStrokeZ: copyStrokes.map((stroke) => stroke.z).join("|") === setup.strokeZ.join("|"),
      sameStrokePoints:
        copyStrokes.length === sourceStrokes.length &&
        copyStrokes.every((stroke, index) => {
          const original = sourceStrokes[index];
          return (
            stroke.points !== original.points &&
            JSON.stringify(stroke.points) === JSON.stringify(original.points)
          );
        }),
      freshImageIds: copyImages.length === setup.imageCount && copyImages.every((image) => !setup.imageIds.includes(image.id) && !sourceImages.some((item) => item.id === image.id)),
      sameImageZ: copyImages.map((image) => image.z).join("|") === setup.imageZ.join("|"),
      sameImageRect:
        copyImages.length === sourceImages.length &&
        copyImages.every((image, index) => image.rect !== sourceImages[index].rect && JSON.stringify(image.rect) === JSON.stringify(sourceImages[index].rect)),
    };
    store.undo();
    result.afterUndoLayer = store.doc.layers.some((item) => item.id === copy.id);
    result.afterUndoStrokes = store.paintDoc().strokes.filter((stroke) => stroke.layerId === copy.id).length;
    result.afterUndoImages = store.paintDoc().images.filter((image) => image.layerId === copy.id).length;
    result.afterUndoOriginalStrokes = store.paintDoc().strokes.filter((stroke) => stroke.layerId === source.id).length;
    store.redo();
    result.afterRedoLayer = store.doc.layers.some((item) => item.id === copy.id);
    result.afterRedoStrokes = store.paintDoc().strokes.filter((stroke) => stroke.layerId === copy.id).length;
    result.afterRedoImages = store.paintDoc().images.filter((image) => image.layerId === copy.id).length;
    return result;
  }, duplicateSetup);
  check(
    "Duplicating a layer copies its properties, strokes and pictures directly above it as one undo step",
    duplicateResult.ok &&
      duplicateResult.copyIndex === duplicateResult.originalIndex + 1 &&
      duplicateResult.copyId !== duplicateSetup.layerId &&
      duplicateResult.copyName === "Dup Me copy" &&
      duplicateResult.copyOpacity === 0.6 &&
      duplicateResult.copyBlend === "multiply" &&
      duplicateResult.copyVisible === false &&
      duplicateResult.copyOwner === duplicateSetup.owner &&
      duplicateResult.copyType === duplicateSetup.type &&
      duplicateResult.copyLocked === false &&
      duplicateResult.activeLayerId === duplicateResult.copyId &&
      duplicateResult.editorName === "Dup Me copy" &&
      duplicateResult.rows[0] === duplicateResult.copyId &&
      duplicateResult.rows[1] === duplicateSetup.layerId &&
      duplicateResult.undoAfter === duplicateResult.undoBefore + 1 &&
      duplicateResult.sourceStrokes === 2 &&
      duplicateResult.copyStrokes === 2 &&
      duplicateResult.sourceImages === 1 &&
      duplicateResult.copyImages === 1 &&
      duplicateResult.freshStrokeIds &&
      duplicateResult.freshStrokeSeeds &&
      duplicateResult.sameStrokeZ &&
      duplicateResult.sameStrokePoints &&
      duplicateResult.freshImageIds &&
      duplicateResult.sameImageZ &&
      duplicateResult.sameImageRect &&
      duplicateResult.afterUndoLayer === false &&
      duplicateResult.afterUndoStrokes === 0 &&
      duplicateResult.afterUndoImages === 0 &&
      duplicateResult.afterUndoOriginalStrokes === 2 &&
      duplicateResult.afterRedoLayer === true &&
      duplicateResult.afterRedoStrokes === 2 &&
      duplicateResult.afterRedoImages === 1,
  );

  const lockedDuplicate = await page.evaluate(({ layerId, copyId }) => {
    const store = window.paint.store;
    store.change((doc) => {
      const layer = doc.layers.find((item) => item.id === layerId);
      if (layer) layer.locked = true;
    });
    store.setActiveLayer(layerId);
    const before = {
      layers: store.doc.layers.map((item) => item.id),
      undo: store.undoStack.length,
      strokes: store.paintDoc().strokes.length,
      images: store.paintDoc().images.length,
      active: store.activeLayerId,
    };
    document.getElementById("layer-duplicate").click();
    return {
      before,
      layers: store.doc.layers.map((item) => item.id),
      undo: store.undoStack.length,
      strokes: store.paintDoc().strokes.length,
      images: store.paintDoc().images.length,
      active: store.activeLayerId,
      toast: document.getElementById("toast").textContent,
      stillHasCopy: store.doc.layers.some((item) => item.id === copyId),
    };
  }, { layerId: duplicateSetup.layerId, copyId: duplicateResult.copyId });
  check(
    "a locked layer refuses to be duplicated",
    lockedDuplicate.layers.join("|") === lockedDuplicate.before.layers.join("|") &&
      lockedDuplicate.undo === lockedDuplicate.before.undo &&
      lockedDuplicate.strokes === lockedDuplicate.before.strokes &&
      lockedDuplicate.images === lockedDuplicate.before.images &&
      lockedDuplicate.active === lockedDuplicate.before.active &&
      /locked/i.test(lockedDuplicate.toast) &&
      lockedDuplicate.stillHasCopy,
  );

  /* ----------------------------------------------------------- node nudge */

  await page.click("#sheet-layers [data-close]");
  await page.waitForFunction(() => document.getElementById("scrim").hidden === true, null, { timeout: 4000 });
  await page.evaluate(() => window.setAppMode("builder"));
  await page.waitForFunction(() => document.body.dataset.mode === "builder", null, { timeout: 4000 });
  await page.waitForSelector("#builder-board .ui-board", { timeout: 4000 });
  await page.evaluate(() => {
    const store = window.paint.store;
    const screenId = store.activeScreenId;
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "nudge-node",
      name: "Nudge node",
      rect: { x: 100, y: 100, w: 50, h: 40 },
      style: { fill: "#f3b455" },
    });
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "nudge-locked",
      name: "Locked node",
      rect: { x: 20, y: 20, w: 30, h: 30 },
    });
    window.uiAgent.update({ id: "nudge-locked", locked: true });
    window.uiAgent.add({
      type: "frame",
      screenId,
      id: "nudge-lock-frame",
      name: "Locked frame",
      rect: { x: 200, y: 20, w: 80, h: 60 },
    });
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "nudge-lock-child",
      name: "Locked child",
      rect: { x: 10, y: 10, w: 20, h: 20 },
      parentId: "nudge-lock-frame",
    });
    window.uiAgent.update({ id: "nudge-lock-frame", locked: true });
    window.uiAgent.add({
      type: "stack",
      screenId,
      id: "nudge-stack",
      name: "Stack",
      rect: { x: 300, y: 20, w: 120, h: 80 },
    });
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "nudge-stack-child",
      name: "Stack child",
      rect: { x: 10, y: 10, w: 20, h: 20 },
      parentId: "nudge-stack",
    });
    window.uiAgent.add({
      type: "frame",
      screenId,
      id: "nudge-frame",
      name: "Frame",
      rect: { x: 450, y: 20, w: 100, h: 70 },
    });
    window.uiAgent.add({
      type: "rect",
      screenId,
      id: "nudge-frame-child",
      name: "Frame child",
      rect: { x: 12, y: 14, w: 20, h: 20 },
      parentId: "nudge-frame",
    });
  });
  await page.waitForSelector('#builder-board [data-node-id="nudge-node"]', { timeout: 4000 });
  await page.click('#builder-board [data-node-id="nudge-node"]');
  const nudgeState = await page.evaluate(() => {
    const store = window.paint.store;
    const nodeRect = (id) =>
      store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === id)?.rect ||
      store.doc.screens
        .flatMap((screen) => screen.nodes)
        .flatMap((node) => [node, ...(node.children || [])])
        .find((node) => node.id === id)?.rect;
    const call = (key, shiftKey = false) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    const element = document.querySelector('#builder-board [data-node-id="nudge-node"]');
    const select = document.querySelector("#builder-board .ui-select");
    const before = {
      rect: { ...nodeRect("nudge-node") },
      undo: store.undoStack.length,
      left: element ? element.style.left : "",
      selectLeft: select ? select.style.left : "",
      selVisible: !document.getElementById("builder-selbar").hidden,
      selName: document.getElementById("ui-sel-name").textContent,
    };
    call("ArrowRight");
    const right = {
      rect: { ...nodeRect("nudge-node") },
      undo: store.undoStack.length,
      left: document.querySelector('#builder-board [data-node-id="nudge-node"]')?.style.left || "",
      selectLeft: document.querySelector("#builder-board .ui-select")?.style.left || "",
      selName: document.getElementById("ui-sel-name").textContent,
    };
    call("ArrowDown", true);
    const shifted = { rect: { ...nodeRect("nudge-node") }, undo: store.undoStack.length };
    call("ArrowLeft");
    call("ArrowUp");
    const afterFour = { rect: { ...nodeRect("nudge-node") }, undo: store.undoStack.length };
    store.undo();
    const undoRect = { ...nodeRect("nudge-node") };
    store.redo();
    const redoRect = { ...nodeRect("nudge-node") };
    return { before, right, shifted, afterFour, undoRect, redoRect, nodeRect: nodeRect("nudge-node") };
  });
  check(
    "arrow keys nudge the selected node by one pixel (ten with Shift), update the board and selection, and undo in single steps",
    nudgeState.before.selVisible &&
      nudgeState.before.selName.includes("Nudge node") &&
      nudgeState.right.rect.x === 101 &&
      nudgeState.right.rect.y === 100 &&
      nudgeState.right.undo === nudgeState.before.undo + 1 &&
      nudgeState.right.left !== nudgeState.before.left &&
      nudgeState.right.selectLeft !== nudgeState.before.selectLeft &&
      nudgeState.right.selName.includes("Nudge node") &&
      nudgeState.shifted.rect.x === 101 &&
      nudgeState.shifted.rect.y === 110 &&
      nudgeState.shifted.undo === nudgeState.before.undo + 2 &&
      nudgeState.afterFour.rect.x === 100 &&
      nudgeState.afterFour.rect.y === 100 &&
      nudgeState.afterFour.undo === nudgeState.before.undo + 4 &&
      nudgeState.undoRect.x === 100 &&
      nudgeState.undoRect.y === 110 &&
      nudgeState.redoRect.x === 100 &&
      nudgeState.redoRect.y === 100,
  );

  await page.click('#builder-board [data-node-id="nudge-locked"]');
  const lockedNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const rectOf = (id) => {
      const screen = store.doc.screens.find((item) => item.id === store.activeScreenId);
      const walk = (nodes) => {
        for (const node of nodes || []) {
          if (node.id === id) return node.rect;
          const found = walk(node.children);
          if (found) return found;
        }
        return null;
      };
      return walk(screen.nodes);
    };
    const before = { rect: { ...rectOf("nudge-locked") }, undo: store.undoStack.length };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    return {
      before,
      rect: { ...rectOf("nudge-locked") },
      undo: store.undoStack.length,
      toast: document.getElementById("toast").textContent,
    };
  });
  check(
    "a locked node refuses arrow-key nudging",
    lockedNudge.rect.x === lockedNudge.before.rect.x &&
      lockedNudge.rect.y === lockedNudge.before.rect.y &&
      lockedNudge.undo === lockedNudge.before.undo &&
      /locked/i.test(lockedNudge.toast),
  );

  await page.click('#builder-board [data-node-id="nudge-lock-child"]');
  const lockedChildNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const parent = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-lock-frame");
    const child = parent?.children?.find((node) => node.id === "nudge-lock-child");
    const before = { rect: { ...child.rect }, undo: store.undoStack.length };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const afterParent = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-lock-frame");
    const afterChild = afterParent?.children?.find((node) => node.id === "nudge-lock-child");
    return { before, rect: { ...afterChild.rect }, undo: store.undoStack.length };
  });
  check(
    "a descendant of a locked frame refuses arrow-key nudging",
    lockedChildNudge.rect.x === lockedChildNudge.before.rect.x &&
      lockedChildNudge.rect.y === lockedChildNudge.before.rect.y &&
      lockedChildNudge.undo === lockedChildNudge.before.undo,
  );

  await page.click('#builder-board [data-node-id="nudge-stack-child"]');
  const stackChildNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const stack = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-stack");
    const child = stack?.children?.find((node) => node.id === "nudge-stack-child");
    const before = { rect: { ...child.rect }, undo: store.undoStack.length };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    const afterStack = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-stack");
    const afterChild = afterStack?.children?.find((node) => node.id === "nudge-stack-child");
    return { before, rect: { ...afterChild.rect }, undo: store.undoStack.length };
  });
  check(
    "a stack child is left to its stack when arrow keys are pressed",
    stackChildNudge.rect.x === stackChildNudge.before.rect.x &&
      stackChildNudge.rect.y === stackChildNudge.before.rect.y &&
      stackChildNudge.undo === stackChildNudge.before.undo,
  );

  await page.click('#builder-board [data-node-id="nudge-frame-child"]');
  const frameChildNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const frame = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-frame");
    const child = frame?.children?.find((node) => node.id === "nudge-frame-child");
    const before = { rect: { ...child.rect }, undo: store.undoStack.length };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    const afterFrame = store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-frame");
    const afterChild = afterFrame?.children?.find((node) => node.id === "nudge-frame-child");
    return { before, rect: { ...afterChild.rect }, undo: store.undoStack.length };
  });
  check(
    "an unlocked frame child nudges by one pixel as one undo step",
    frameChildNudge.rect.x === frameChildNudge.before.rect.x + 1 &&
      frameChildNudge.rect.y === frameChildNudge.before.rect.y &&
      frameChildNudge.undo === frameChildNudge.before.undo + 1,
  );

  await page.click('#builder-board [data-node-id="nudge-node"]');
  const blockedNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const rectOf = () =>
      store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-node")?.rect;
    const before = { rect: { ...rectOf() }, undo: store.undoStack.length };
    const input = document.createElement("input");
    input.type = "text";
    document.body.append(input);
    input.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    const typing = { rect: { ...rectOf() }, undo: store.undoStack.length };
    input.remove();
    document.getElementById("ui-btn-menu").click();
    return { before, typing };
  });
  await page.waitForSelector("#sheet-ui-menu.open", { timeout: 4000 });
  const sheetNudge = await page.evaluate(() => {
    const store = window.paint.store;
    const rectOf = () =>
      store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "nudge-node")?.rect;
    const before = { rect: { ...rectOf() }, undo: store.undoStack.length };
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    return { before, rect: { ...rectOf() }, undo: store.undoStack.length };
  });
  check(
    "arrow keys do not nudge while a text field has focus or a sheet is open",
    blockedNudge.typing.rect.x === blockedNudge.before.rect.x &&
      blockedNudge.typing.rect.y === blockedNudge.before.rect.y &&
      blockedNudge.typing.undo === blockedNudge.before.undo &&
      sheetNudge.rect.x === sheetNudge.before.rect.x &&
      sheetNudge.rect.y === sheetNudge.before.rect.y &&
      sheetNudge.undo === sheetNudge.before.undo,
  );
  await page.click("#sheet-ui-menu [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 4000 });

  /* ---------------------------------------------------------- screen links */

  const linkSetup = await page.evaluate(() => {
    const store = window.screens.store;
    const width = store.doc.canvas.width;
    const height = store.doc.canvas.height;
    store.change((draft) => {
      draft.screens.push(
        { id: "link-target-screen", name: "Link Target", width, height, background: "$color.canvas", nodes: [] },
        { id: "link-hidden-screen", name: "Link Hidden", width, height, background: "#000000", visible: false, nodes: [] },
        { id: "link-source-screen", name: "Link Source", width, height, background: "#ffffff", nodes: [] },
      );
    }, { screen: true });
    store.setActiveScreen("link-source-screen");
    const screenId = "link-source-screen";
    window.uiAgent.add({
      type: "frame",
      screenId,
      id: "link-frame",
      name: "Link frame",
      rect: { x: 20, y: 20, w: 140, h: 60 },
      style: { fill: "#ffffff" },
    });
    window.uiAgent.add({
      type: "button",
      screenId,
      id: "link-button",
      name: "Link button",
      text: "Go",
      rect: { x: 20, y: 100, w: 140, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    window.uiAgent.add({
      type: "button",
      screenId,
      id: "link-hidden-button",
      name: "Hidden link",
      text: "Hidden",
      rect: { x: 20, y: 160, w: 140, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    window.uiAgent.add({
      type: "button",
      screenId,
      id: "link-missing-button",
      name: "Missing link",
      text: "Missing",
      rect: { x: 180, y: 160, w: 100, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    store.change((draft) => {
      const screen = draft.screens.find((item) => item.id === screenId);
      screen.nodes.find((node) => node.id === "link-hidden-button").linkScreenId = "link-hidden-screen";
      screen.nodes.find((node) => node.id === "link-missing-button").linkScreenId = "no-such-screen";
    }, { link: true });
    return { screenId, width, height };
  });
  await page.waitForSelector('#builder-board [data-node-id="link-frame"]', { timeout: 5000 });
  await page.click('#builder-board [data-node-id="link-frame"]');
  await page.click("#ui-sel-edit");
  await page.waitForSelector("#sheet-ui-inspector.open #ui-link-select", { timeout: 5000 });
  const linkControl = await page.evaluate(() => {
    const select = document.getElementById("ui-link-select");
    const options = [...select.options].map((option) => ({ value: option.value, label: option.textContent }));
    return { value: select.value, options };
  });
  check(
    "a selected frame has a Link control listing other screens, with hidden targets marked",
    linkControl.value === "" &&
      linkControl.options.some((option) => option.value === "" && option.label === "No link") &&
      linkControl.options.some((option) => option.value === "link-target-screen") &&
      linkControl.options.some((option) => option.value === "link-hidden-screen" && /hidden/i.test(option.label)),
  );
  const linkSet = await page.evaluate(() => {
    const store = window.screens.store;
    const select = document.getElementById("ui-link-select");
    const before = store.undoStack.length;
    select.value = "link-target-screen";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const node = store.doc.screens
      .find((screen) => screen.id === "link-source-screen")
      .nodes.find((item) => item.id === "link-frame");
    const badge = document.querySelector('#builder-board [data-node-id="link-frame"] .ui-link-badge');
    return {
      linkScreenId: node?.linkScreenId || "",
      undoDelta: store.undoStack.length - before,
      badge: badge?.dataset.linkScreenId || "",
      rendered: Boolean(badge),
    };
  });
  check(
    "setting a link is one undo step and shows a badge on the board",
    linkSet.linkScreenId === "link-target-screen" &&
      linkSet.undoDelta === 1 &&
      linkSet.rendered &&
      linkSet.badge === "link-target-screen",
  );
  const linkClear = await page.evaluate(() => {
    const store = window.screens.store;
    const select = document.getElementById("ui-link-select");
    const before = store.undoStack.length;
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const node = store.doc.screens
      .find((screen) => screen.id === "link-source-screen")
      .nodes.find((item) => item.id === "link-frame");
    const badge = document.querySelector('#builder-board [data-node-id="link-frame"] .ui-link-badge');
    return {
      hasField: node ? "linkScreenId" in node : true,
      undoDelta: store.undoStack.length - before,
      badgeGone: !badge,
    };
  });
  check(
    "clearing a link removes it in one undo step and hides the badge",
    !linkClear.hasField && linkClear.undoDelta === 1 && linkClear.badgeGone,
  );
  await page.evaluate(() => {
    const select = document.getElementById("ui-link-select");
    select.value = "link-target-screen";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.click("#sheet-ui-inspector [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 3000 });

  await page.click('#builder-board [data-node-id="link-button"]');
  await page.click("#ui-sel-edit");
  await page.waitForSelector("#sheet-ui-inspector.open #ui-link-select", { timeout: 5000 });
  const buttonLink = await page.evaluate(() => {
    const store = window.screens.store;
    const select = document.getElementById("ui-link-select");
    const before = store.undoStack.length;
    select.value = "link-target-screen";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const node = store.doc.screens
      .find((screen) => screen.id === "link-source-screen")
      .nodes.find((item) => item.id === "link-button");
    const badge = document.querySelector('#builder-board [data-node-id="link-button"] .ui-link-badge');
    return {
      linkScreenId: node?.linkScreenId || "",
      undoDelta: store.undoStack.length - before,
      badge: badge?.dataset.linkScreenId || "",
    };
  });
  check(
    "a selected button can link to a screen as one undo step",
    buttonLink.linkScreenId === "link-target-screen" &&
      buttonLink.undoDelta === 1 &&
      buttonLink.badge === "link-target-screen",
  );
  await page.click("#sheet-ui-inspector [data-close]");
  await page.waitForFunction(() => document.getElementById("ui-scrim").hidden === true, null, { timeout: 3000 });

  await page.evaluate(() => window.paint.presentation.open());
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
  const linkTap = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const screen = store.doc.screens.find((item) => item.id === "link-source-screen");
    const canvas = document.getElementById("presentation-canvas");
    const rect = canvas.getBoundingClientRect();
    const pointFor = (nodeId) => {
      const node = screen.nodes.find((item) => item.id === nodeId);
      return {
        x: rect.left + ((node.rect.x + node.rect.w / 2) / screen.width) * rect.width,
        y: rect.top + ((node.rect.y + node.rect.h / 2) / screen.height) * rect.height,
      };
    };
    const tap = (point) => {
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId: 41,
        pointerType: "touch",
        isPrimary: true,
        clientX: point.x,
        clientY: point.y,
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", init));
      canvas.dispatchEvent(new PointerEvent("pointerup", init));
    };
    const startId = presentation.getScreenId();
    const undoBefore = store.undoStack.length;
    const activeBefore = store.activeScreenId;
    tap(pointFor("link-frame"));
    const afterFrame = presentation.getScreenId();
    presentation.close();
    presentation.open();
    const afterReopenFrame = presentation.getScreenId();
    tap(pointFor("link-button"));
    const afterButton = presentation.getScreenId();
    presentation.close();
    presentation.open();
    const afterReopenButton = presentation.getScreenId();
    tap(pointFor("link-hidden-button"));
    const afterHidden = presentation.getScreenId();
    tap(pointFor("link-missing-button"));
    const afterMissing = presentation.getScreenId();
    const undoAfter = store.undoStack.length;
    const activeAfter = store.activeScreenId;
    presentation.close();
    return {
      startId,
      afterFrame,
      afterReopenFrame,
      afterButton,
      afterReopenButton,
      afterHidden,
      afterMissing,
      undoBefore,
      undoAfter,
      activeBefore,
      activeAfter,
    };
  });
  check(
    "tapping a linked frame or button in Presentation jumps to its visible target screen without touching the document",
    linkTap.startId === "link-source-screen" &&
      linkTap.afterFrame === "link-target-screen" &&
      linkTap.afterReopenFrame === "link-source-screen" &&
      linkTap.afterButton === "link-target-screen" &&
      linkTap.afterReopenButton === "link-source-screen" &&
      linkTap.undoBefore === linkTap.undoAfter &&
      linkTap.activeBefore === "link-source-screen" &&
      linkTap.activeAfter === "link-source-screen",
  );
  check(
    "links to hidden or missing screens are ignored in Presentation",
    linkTap.afterHidden === "link-source-screen" && linkTap.afterMissing === "link-source-screen",
  );

  const historySetup = await page.evaluate(() => {
    const store = window.screens.store;
    const width = store.doc.canvas.width;
    const height = store.doc.canvas.height;
    store.change((draft) => {
      draft.screens.push(
        { id: "hist-a", name: "History A", width, height, background: "#ffffff", nodes: [] },
        { id: "hist-b", name: "History B", width, height, background: "#f5f5f5", nodes: [] },
        { id: "hist-c", name: "History C", width, height, background: "#eeeeee", nodes: [] },
      );
    }, { screen: true });
    store.setActiveScreen("hist-a");
    window.uiAgent.add({
      type: "frame",
      screenId: "hist-a",
      id: "hist-a-to-b",
      name: "Go to B",
      rect: { x: 20, y: 20, w: 140, h: 60 },
      style: { fill: "#ffffff" },
    });
    window.uiAgent.add({
      type: "button",
      screenId: "hist-a",
      id: "hist-a-self",
      name: "Self",
      text: "Self",
      rect: { x: 180, y: 20, w: 100, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    window.uiAgent.add({
      type: "button",
      screenId: "hist-a",
      id: "hist-a-hidden",
      name: "Hidden",
      text: "Hidden",
      rect: { x: 20, y: 100, w: 140, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    window.uiAgent.add({
      type: "button",
      screenId: "hist-a",
      id: "hist-a-missing",
      name: "Missing",
      text: "Missing",
      rect: { x: 180, y: 100, w: 100, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    window.uiAgent.add({
      type: "button",
      screenId: "hist-b",
      id: "hist-b-to-c",
      name: "Go to C",
      text: "Go",
      rect: { x: 20, y: 20, w: 140, h: 44 },
      style: { fill: "#ffffff", color: "#000000" },
    });
    store.change((draft) => {
      const a = draft.screens.find((screen) => screen.id === "hist-a");
      a.nodes.find((node) => node.id === "hist-a-to-b").linkScreenId = "hist-b";
      a.nodes.find((node) => node.id === "hist-a-self").linkScreenId = "hist-a";
      a.nodes.find((node) => node.id === "hist-a-hidden").linkScreenId = "link-hidden-screen";
      a.nodes.find((node) => node.id === "hist-a-missing").linkScreenId = "no-such-screen";
      const b = draft.screens.find((screen) => screen.id === "hist-b");
      b.nodes.find((node) => node.id === "hist-b-to-c").linkScreenId = "hist-c";
    }, { link: true });
    return { width, height };
  });

  await page.evaluate(() => window.paint.presentation.open());
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
  const historyNav = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const root = document.getElementById("presentation");
    const canvas = document.getElementById("presentation-canvas");
    const back = document.getElementById("presentation-back");
    const prev = document.getElementById("presentation-prev");
    const next = document.getElementById("presentation-next");
    const closeButton = document.getElementById("presentation-close");
    const nameEl = document.getElementById("presentation-screen-name");
    const counter = document.getElementById("presentation-counter");

    const pointFor = (screenId, nodeId) => {
      const screen = store.doc.screens.find((item) => item.id === screenId);
      const node = screen.nodes.find((item) => item.id === nodeId);
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + ((node.rect.x + node.rect.w / 2) / screen.width) * rect.width,
        y: rect.top + ((node.rect.y + node.rect.h / 2) / screen.height) * rect.height,
      };
    };
    const tap = (screenId, nodeId) => {
      const point = pointFor(screenId, nodeId);
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId: 61,
        pointerType: "touch",
        isPrimary: true,
        clientX: point.x,
        clientY: point.y,
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", init));
      canvas.dispatchEvent(new PointerEvent("pointerup", init));
    };
    const press = (key, init = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const swipe = (fromX, toX) => {
      root.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 62,
          pointerType: "touch",
          isPrimary: true,
          clientX: fromX,
          clientY: 300,
        }),
      );
      root.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 62,
          pointerType: "touch",
          isPrimary: true,
          clientX: toX,
          clientY: 304,
        }),
      );
    };
    const state = () => ({
      screenId: presentation.getScreenId(),
      index: presentation.getIndex(),
      counter: counter.textContent.trim(),
      name: nameEl.textContent,
      backDisabled: back.disabled,
      backLabel: back.textContent.trim(),
      backAria: back.getAttribute("aria-label") || "",
      backTitle: back.getAttribute("title") || "",
    });

    const initial = state();
    const backBeforePrev = back.parentElement === document.getElementById("presentation-pill") &&
      back.nextElementSibling === prev;
    const backVisible = getComputedStyle(back).display !== "none" && back.getBoundingClientRect().width > 0;
    const activeBefore = store.activeScreenId;
    const undoBefore = store.undoStack.length;
    const docBefore = JSON.stringify(store.doc.screens);

    tap("hist-a", "hist-a-hidden");
    const afterHiddenTap = state();
    tap("hist-a", "hist-a-missing");
    const afterMissingTap = state();
    tap("hist-a", "hist-a-self");
    const afterSelfTap = state();

    tap("hist-a", "hist-a-to-b");
    const afterAb = state();
    tap("hist-b", "hist-b-to-c");
    const afterBc = state();
    back.click();
    const afterBack1 = state();
    back.click();
    const afterBack2 = state();
    const activeAfter = store.activeScreenId;
    const undoAfter = store.undoStack.length;
    const docAfter = JSON.stringify(store.doc.screens);

    closeButton.focus({ preventScroll: true });
    tap("hist-a", "hist-a-to-b");
    tap("hist-b", "hist-b-to-c");
    const bsBefore = state();
    const bs1Prevented = press("Backspace");
    const bsAfter1 = state();
    const bs2Prevented = press("Backspace");
    const bsAfter2 = state();
    const bsEmptyPrevented = press("Backspace");
    const bsAfterEmpty = state();
    const bsOpenAfterEmpty = presentation.isOpen();

    tap("hist-a", "hist-a-to-b");
    const editableBefore = state();
    const input = document.createElement("input");
    input.type = "text";
    input.style.cssText = "position:fixed;left:0;top:0;opacity:0;pointer-events:none";
    root.appendChild(input);
    input.focus({ preventScroll: true });
    const editablePrevented = press("Backspace");
    const editableAfter = state();
    input.remove();
    closeButton.focus({ preventScroll: true });
    const afterEditBackPrevented = press("Backspace");
    const afterEditBack = state();

    tap("hist-a", "hist-a-to-b");
    const beforeNext = state();
    next.click();
    const afterNext = state();

    presentation.close();
    presentation.open();
    tap("hist-a", "hist-a-to-b");
    const closeBefore = state();
    presentation.close();
    presentation.open();
    const afterCloseOpen = state();

    tap("hist-a", "hist-a-to-b");
    const beforePrev = state();
    prev.click();
    const afterPrev = state();

    tap("hist-a", "hist-a-to-b");
    const arrowPrevented = press("ArrowRight");
    const afterArrow = state();

    presentation.close();
    presentation.open();
    tap("hist-a", "hist-a-to-b");
    const beforeSwipe = state();
    swipe(260, 140);
    const afterSwipe = state();

    presentation.close();
    presentation.open();
    tap("hist-a", "hist-a-to-b");
    tap("hist-b", "hist-b-to-c");
    const reorderBefore = state();
    store.change((draft) => {
      const list = draft.screens;
      const ai = list.findIndex((screen) => screen.id === "hist-a");
      const bi = list.findIndex((screen) => screen.id === "hist-b");
      [list[ai], list[bi]] = [list[bi], list[ai]];
    }, { reorder: true });
    const reorderAfterSwap = state();
    back.click();
    const reorderBack1 = state();
    back.click();
    const reorderBack2 = state();

    presentation.close();
    store.change((draft) => {
      const list = draft.screens;
      const ai = list.findIndex((screen) => screen.id === "hist-a");
      const bi = list.findIndex((screen) => screen.id === "hist-b");
      [list[ai], list[bi]] = [list[bi], list[ai]];
    }, { reorder: true });
    presentation.open();
    tap("hist-a", "hist-a-to-b");
    tap("hist-b", "hist-b-to-c");
    const hideBefore = state();
    store.change((draft) => {
      draft.screens.find((screen) => screen.id === "hist-b").visible = false;
    }, { screen: true });
    const hideAfter = state();
    back.click();
    const hideBack = state();
    store.change((draft) => {
      draft.screens.find((screen) => screen.id === "hist-b").visible = true;
    }, { screen: true });

    tap("hist-a", "hist-a-to-b");
    tap("hist-b", "hist-b-to-c");
    const currentBefore = state();
    store.change((draft) => {
      draft.screens.find((screen) => screen.id === "hist-c").visible = false;
    }, { screen: true });
    const currentAfterHide = state();
    back.click();
    const currentBack = state();
    store.change((draft) => {
      draft.screens.find((screen) => screen.id === "hist-c").visible = true;
    }, { screen: true });

    tap("hist-a", "hist-a-to-b");
    tap("hist-b", "hist-b-to-c");
    const removeBefore = state();
    store.change((draft) => {
      draft.screens = draft.screens.filter((screen) => screen.id !== "hist-b");
    }, { screen: true });
    const removeAfter = state();
    const docBeforeRemoveBack = JSON.stringify(store.doc.screens);
    back.click();
    const removeBack = state();
    const docAfterRemoveBack = JSON.stringify(store.doc.screens);
    presentation.close();

    return {
      initial,
      backBeforePrev,
      backVisible,
      activeBefore,
      activeAfter,
      undoBefore,
      undoAfter,
      docBefore,
      docAfter,
      afterHiddenTap,
      afterMissingTap,
      afterSelfTap,
      afterAb,
      afterBc,
      afterBack1,
      afterBack2,
      bsBefore,
      bs1Prevented,
      bsAfter1,
      bs2Prevented,
      bsAfter2,
      bsEmptyPrevented,
      bsAfterEmpty,
      bsOpenAfterEmpty,
      editableBefore,
      editablePrevented,
      editableAfter,
      afterEditBackPrevented,
      afterEditBack,
      beforeNext,
      afterNext,
      closeBefore,
      afterCloseOpen,
      beforePrev,
      afterPrev,
      arrowPrevented,
      afterArrow,
      beforeSwipe,
      afterSwipe,
      reorderBefore,
      reorderAfterSwap,
      reorderBack1,
      reorderBack2,
      hideBefore,
      hideAfter,
      hideBack,
      currentBefore,
      currentAfterHide,
      currentBack,
      removeBefore,
      removeAfter,
      removeBack,
      docBeforeRemoveBack,
      docAfterRemoveBack,
    };
  });
  check(
    "Presentation's Back button sits in the pill, starts disabled and ignores self, hidden and missing links",
    historyNav.backBeforePrev &&
      historyNav.backVisible &&
      historyNav.initial.backLabel === "Back" &&
      /back/i.test(historyNav.initial.backAria) &&
      /backspace/i.test(historyNav.initial.backTitle) &&
      historyNav.initial.screenId === "hist-a" &&
      historyNav.initial.backDisabled === true &&
      historyNav.afterHiddenTap.screenId === "hist-a" &&
      historyNav.afterHiddenTap.backDisabled === true &&
      historyNav.afterMissingTap.screenId === "hist-a" &&
      historyNav.afterMissingTap.backDisabled === true &&
      historyNav.afterSelfTap.screenId === "hist-a" &&
      historyNav.afterSelfTap.backDisabled === true,
  );
  check(
    "Back returns through several Presentation link destinations and stops disabled at the first",
    historyNav.afterAb.screenId === "hist-b" &&
      historyNav.afterAb.name === "History B" &&
      historyNav.afterAb.backDisabled === false &&
      historyNav.afterBc.screenId === "hist-c" &&
      historyNav.afterBc.name === "History C" &&
      historyNav.afterBc.backDisabled === false &&
      historyNav.afterBack1.screenId === "hist-b" &&
      historyNav.afterBack1.name === "History B" &&
      historyNav.afterBack1.backDisabled === false &&
      historyNav.afterBack1.counter === historyNav.afterAb.counter &&
      historyNav.afterBack2.screenId === "hist-a" &&
      historyNav.afterBack2.name === historyNav.initial.name &&
      historyNav.afterBack2.counter === historyNav.initial.counter &&
      historyNav.afterBack2.backDisabled === true,
  );
  check(
    "Back and link navigation never change the document, active screen or undo stack",
    historyNav.activeBefore === "hist-a" &&
      historyNav.activeAfter === "hist-a" &&
      historyNav.undoBefore === historyNav.undoAfter &&
      historyNav.docBefore === historyNav.docAfter,
  );
  check(
    "Backspace walks back through Presentation links and is consumed when the viewer has focus",
    historyNav.bsBefore.screenId === "hist-c" &&
      historyNav.bsBefore.backDisabled === false &&
      historyNav.bs1Prevented &&
      historyNav.bsAfter1.screenId === "hist-b" &&
      historyNav.bsAfter1.backDisabled === false &&
      historyNav.bs2Prevented &&
      historyNav.bsAfter2.screenId === "hist-a" &&
      historyNav.bsAfter2.backDisabled === true,
  );
  check(
    "Backspace does nothing with empty history and is ignored in editable fields",
    historyNav.bsEmptyPrevented &&
      historyNav.bsAfterEmpty.screenId === "hist-a" &&
      historyNav.bsAfterEmpty.backDisabled === true &&
      historyNav.bsOpenAfterEmpty &&
      historyNav.editableBefore.screenId === "hist-b" &&
      historyNav.editableBefore.backDisabled === false &&
      !historyNav.editablePrevented &&
      historyNav.editableAfter.screenId === "hist-b" &&
      historyNav.editableAfter.backDisabled === false &&
      historyNav.afterEditBackPrevented &&
      historyNav.afterEditBack.screenId === "hist-a" &&
      historyNav.afterEditBack.backDisabled === true,
  );
  check(
    "Previous/Next, arrow keys, swipes and close/reopen clear Presentation link history",
    historyNav.beforeNext.screenId === "hist-b" &&
      historyNav.beforeNext.backDisabled === false &&
      historyNav.afterNext.screenId === "hist-c" &&
      historyNav.afterNext.backDisabled === true &&
      historyNav.closeBefore.screenId === "hist-b" &&
      historyNav.closeBefore.backDisabled === false &&
      historyNav.afterCloseOpen.screenId === "hist-a" &&
      historyNav.afterCloseOpen.backDisabled === true &&
      historyNav.beforePrev.screenId === "hist-b" &&
      historyNav.beforePrev.backDisabled === false &&
      historyNav.afterPrev.screenId === "hist-a" &&
      historyNav.afterPrev.backDisabled === true &&
      historyNav.arrowPrevented &&
      historyNav.afterArrow.screenId === "hist-c" &&
      historyNav.afterArrow.backDisabled === true &&
      historyNav.beforeSwipe.screenId === "hist-b" &&
      historyNav.beforeSwipe.backDisabled === false &&
      historyNav.afterSwipe.screenId === "hist-c" &&
      historyNav.afterSwipe.backDisabled === true,
  );
  check(
    "Back history follows screen IDs after screens are reordered in Presentation",
    historyNav.reorderBefore.screenId === "hist-c" &&
      historyNav.reorderBefore.backDisabled === false &&
      historyNav.reorderAfterSwap.screenId === "hist-c" &&
      historyNav.reorderAfterSwap.backDisabled === false &&
      historyNav.reorderBack1.screenId === "hist-b" &&
      historyNav.reorderBack1.backDisabled === false &&
      historyNav.reorderBack2.screenId === "hist-a" &&
      historyNav.reorderBack2.backDisabled === true,
  );
  check(
    "Back skips entries that become hidden, current or missing",
    historyNav.hideBefore.screenId === "hist-c" &&
      historyNav.hideBefore.backDisabled === false &&
      historyNav.hideAfter.screenId === "hist-c" &&
      historyNav.hideAfter.backDisabled === false &&
      historyNav.hideBack.screenId === "hist-a" &&
      historyNav.hideBack.backDisabled === true &&
      historyNav.currentBefore.screenId === "hist-c" &&
      historyNav.currentBefore.backDisabled === false &&
      historyNav.currentAfterHide.screenId === "hist-b" &&
      historyNav.currentAfterHide.backDisabled === false &&
      historyNav.currentBack.screenId === "hist-a" &&
      historyNav.currentBack.backDisabled === true &&
      historyNav.removeBefore.screenId === "hist-c" &&
      historyNav.removeBefore.backDisabled === false &&
      historyNav.removeAfter.screenId === "hist-c" &&
      historyNav.removeAfter.backDisabled === false &&
      historyNav.removeBack.screenId === "hist-a" &&
      historyNav.removeBack.backDisabled === true &&
      historyNav.docBeforeRemoveBack === historyNav.docAfterRemoveBack,
  );

  /* ------------------------------------------------------- presentation zoom */

  await page.evaluate(() => {
    const store = window.screens.store;
    store.setActiveScreen("link-source-screen");
    window.paint.presentation.open();
  });
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
  const zoomNav = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const root = document.getElementById("presentation");
    const canvas = document.getElementById("presentation-canvas");
    const fitButton = document.getElementById("presentation-zoom-fit");
    const actualButton = document.getElementById("presentation-zoom-actual");
    const doubleButton = document.getElementById("presentation-zoom-double");
    const back = document.getElementById("presentation-back");
    const closeButton = document.getElementById("presentation-close");
    const zoomGroup = document.getElementById("presentation-zoom");

    const state = () => {
      const rect = canvas.getBoundingClientRect();
      return {
        screenId: presentation.getScreenId(),
        index: presentation.getIndex(),
        width: rect.width,
        height: rect.height,
        backingW: canvas.width,
        backingH: canvas.height,
        fitOn: fitButton.classList.contains("is-on"),
        actualOn: actualButton.classList.contains("is-on"),
        doubleOn: doubleButton.classList.contains("is-on"),
        fitPressed: fitButton.getAttribute("aria-pressed"),
        actualPressed: actualButton.getAttribute("aria-pressed"),
        doublePressed: doubleButton.getAttribute("aria-pressed"),
        backDisabled: back.disabled,
      };
    };
    const tapLink = () => {
      const screen = store.doc.screens.find((item) => item.id === "link-source-screen");
      const node = screen.nodes.find((item) => item.id === "link-frame");
      const rect = canvas.getBoundingClientRect();
      const x = rect.left + ((node.rect.x + node.rect.w / 2) / screen.width) * rect.width;
      const y = rect.top + ((node.rect.y + node.rect.h / 2) / screen.height) * rect.height;
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", init));
      canvas.dispatchEvent(new PointerEvent("pointerup", init));
    };
    const press = (key, init = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const pinch = (startDistance, endDistance) => {
      const firstId = 71;
      const secondId = 72;
      const event = (type, pointerId, clientX, target) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId,
            pointerType: "touch",
            isPrimary: pointerId === firstId,
            clientX,
            clientY: 300,
          }),
        );
      event("pointerdown", firstId, 300, root);
      event("pointerdown", secondId, 300 + startDistance, root);
      event("pointermove", secondId, 300 + endDistance, root);
      const during = state();
      event("pointerup", firstId, 300, root);
      event("pointerup", secondId, 300 + endDistance, root);
      return { during, after: state() };
    };

    const initial = state();
    const zoomVisible =
      getComputedStyle(zoomGroup).display !== "none" &&
      fitButton.getBoundingClientRect().width > 0 &&
      actualButton.getBoundingClientRect().width > 0 &&
      doubleButton.getBoundingClientRect().width > 0;
    const labels = {
      fit: fitButton.textContent.trim(),
      actual: actualButton.textContent.trim(),
      double: doubleButton.textContent.trim(),
    };
    const docWidth = store.doc.canvas.width;
    const docHeight = store.doc.canvas.height;
    const activeBefore = store.activeScreenId;
    const undoBefore = store.undoStack.length;
    const docBefore = JSON.stringify(store.doc.screens);

    tapLink();
    const afterLink = state();
    actualButton.click();
    const afterActual = state();
    doubleButton.click();
    const afterDouble = state();
    fitButton.click();
    const afterFit = state();

    closeButton.focus({ preventScroll: true });
    const plusPrevented = press("+", { shiftKey: true });
    const afterPlus = state();
    const minusPrevented = press("-");
    const afterMinus = state();

    fitButton.click();
    const beforePinch = state();
    const pinchResult = pinch(200, 300);
    const afterPinch = state();
    const activeAfterZoom = store.activeScreenId;
    const undoAfterZoom = store.undoStack.length;
    const docAfterZoom = JSON.stringify(store.doc.screens);

    back.click();
    const afterBack = state();

    doubleButton.click();
    const beforeReset = state();
    presentation.close();
    presentation.open();
    const afterReopen = state();
    presentation.close();

    return {
      initial,
      zoomVisible,
      labels,
      docWidth,
      docHeight,
      activeBefore,
      undoBefore,
      docBefore,
      afterLink,
      afterActual,
      afterDouble,
      afterFit,
      plusPrevented,
      afterPlus,
      minusPrevented,
      afterMinus,
      beforePinch,
      pinchResult,
      afterPinch,
      activeAfterZoom,
      undoAfterZoom,
      docAfterZoom,
      afterBack,
      beforeReset,
      afterReopen,
    };
  });
  check(
    "Presentation has Fit, 100% and 2× zoom controls and starts at Fit",
    zoomNav.zoomVisible &&
      zoomNav.labels.fit === "Fit" &&
      zoomNav.labels.actual === "100%" &&
      zoomNav.labels.double === "2×" &&
      zoomNav.initial.fitOn === true &&
      zoomNav.initial.fitPressed === "true" &&
      zoomNav.initial.actualOn === false &&
      zoomNav.initial.doubleOn === false &&
      zoomNav.initial.width > 0 &&
      zoomNav.initial.screenId === "link-source-screen",
  );
  check(
    "100% and 2× set the Presentation canvas to actual and double size, and Fit restores the fitted size",
    zoomNav.afterActual.actualOn === true &&
      zoomNav.afterActual.fitOn === false &&
      zoomNav.afterActual.doubleOn === false &&
      Math.abs(zoomNav.afterActual.width - zoomNav.docWidth) < 1.5 &&
      Math.abs(zoomNav.afterActual.height - zoomNav.docHeight) < 1.5 &&
      zoomNav.afterDouble.doubleOn === true &&
      zoomNav.afterDouble.actualOn === false &&
      Math.abs(zoomNav.afterDouble.width - zoomNav.docWidth * 2) < 2 &&
      Math.abs(zoomNav.afterDouble.height - zoomNav.docHeight * 2) < 2 &&
      zoomNav.afterFit.fitOn === true &&
      zoomNav.afterFit.actualOn === false &&
      zoomNav.afterFit.doubleOn === false &&
      Math.abs(zoomNav.afterFit.width - zoomNav.initial.width) < 1.5 &&
      Math.abs(zoomNav.afterFit.height - zoomNav.initial.height) < 1.5,
  );
  check(
    "+ and − step the Presentation zoom and are consumed by the viewer",
    zoomNav.plusPrevented &&
      zoomNav.afterPlus.width > zoomNav.afterFit.width + 1 &&
      zoomNav.afterPlus.fitOn === false &&
      zoomNav.afterPlus.actualOn === false &&
      zoomNav.afterPlus.doubleOn === false &&
      zoomNav.minusPrevented &&
      Math.abs(zoomNav.afterMinus.width - zoomNav.afterFit.width) < 2 &&
      zoomNav.afterMinus.screenId === zoomNav.afterLink.screenId,
  );
  check(
    "pinching two touch pointers zooms Presentation proportionally",
    zoomNav.beforePinch.fitOn === true &&
      zoomNav.pinchResult.during.width > zoomNav.beforePinch.width + 1 &&
      Math.abs(zoomNav.pinchResult.during.width - zoomNav.beforePinch.width * 1.5) < 3 &&
      zoomNav.pinchResult.during.fitOn === false &&
      zoomNav.pinchResult.during.actualOn === false &&
      zoomNav.pinchResult.during.doubleOn === false &&
      Math.abs(zoomNav.pinchResult.after.width - zoomNav.pinchResult.during.width) < 1.5 &&
      zoomNav.pinchResult.after.screenId === zoomNav.beforePinch.screenId &&
      zoomNav.pinchResult.after.backDisabled === false,
  );
  check(
    "zooming keeps the current screen, link history, document, active screen and undo stack",
    zoomNav.afterLink.screenId === "link-target-screen" &&
      zoomNav.afterActual.screenId === "link-target-screen" &&
      zoomNav.afterDouble.screenId === "link-target-screen" &&
      zoomNav.afterFit.screenId === "link-target-screen" &&
      zoomNav.afterBack.screenId === "link-source-screen" &&
      zoomNav.afterBack.backDisabled === true &&
      zoomNav.activeBefore === "link-source-screen" &&
      zoomNav.activeAfterZoom === "link-source-screen" &&
      zoomNav.undoBefore === zoomNav.undoAfterZoom &&
      zoomNav.docBefore === zoomNav.docAfterZoom,
  );
  check(
    "closing Presentation resets zoom to Fit",
    zoomNav.beforeReset.doubleOn === true &&
      Math.abs(zoomNav.beforeReset.width - zoomNav.docWidth * 2) < 2 &&
      zoomNav.afterReopen.fitOn === true &&
      zoomNav.afterReopen.fitPressed === "true" &&
      zoomNav.afterReopen.actualOn === false &&
      zoomNav.afterReopen.doubleOn === false &&
      Math.abs(zoomNav.afterReopen.width - zoomNav.initial.width) < 1.5 &&
      zoomNav.afterReopen.screenId === "link-source-screen",
  );

  /* ---------------------------------------------- presentation link focus */

  await page.evaluate(() => {
    const store = window.screens.store;
    store.setActiveScreen("link-source-screen");
    window.paint.presentation.open();
  });
  await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
  const linkFocus = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const root = document.getElementById("presentation");
    const stage = document.getElementById("presentation-stage");
    const canvas = document.getElementById("presentation-canvas");
    const closeButton = document.getElementById("presentation-close");
    const back = document.getElementById("presentation-back");
    const zoomDouble = document.getElementById("presentation-zoom-double");
    const layer = document.getElementById("presentation-link-targets");

    const targets = () => (layer ? [...layer.querySelectorAll(".presentation-link-target")] : []);
    const press = (key, init = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const activeState = () => {
      const active = document.activeElement;
      const link =
        active instanceof HTMLElement && active.classList.contains("presentation-link-target") ? active : null;
      const style = active instanceof HTMLElement ? getComputedStyle(active) : null;
      return {
        inside: Boolean(active && root.contains(active)),
        isClose: active === closeButton,
        isZoomDouble: active === zoomDouble,
        nodeId: link ? link.dataset.nodeId || "" : "",
        linkScreenId: link ? link.dataset.linkScreenId || "" : "",
        ringVisible: Boolean(
          style &&
            style.outlineStyle !== "none" &&
            parseFloat(style.outlineWidth) > 0 &&
            style.outlineColor !== "rgba(0, 0, 0, 0)" &&
            style.outlineColor !== "transparent",
        ),
        outlineWidth: style ? parseFloat(style.outlineWidth) || 0 : 0,
      };
    };
    const state = () => ({
      screenId: presentation.getScreenId(),
      backDisabled: back.disabled,
      targets: targets().length,
      active: activeState(),
    });

    const docBefore = JSON.stringify(store.doc.screens);
    const activeBefore = store.activeScreenId;
    const undoBefore = store.undoStack.length;
    const targetIds = targets().map((button) => button.dataset.nodeId || "");
    const targetLabels = targets().map((button) => button.getAttribute("aria-label") || "");
    const layerInsideStage = Boolean(stage && layer && stage.contains(layer));
    const overlayMode = Boolean(
      layer &&
        getComputedStyle(layer).position === "absolute" &&
        getComputedStyle(layer).pointerEvents === "none" &&
        targets().every((button) => getComputedStyle(button).pointerEvents === "none"),
    );

    closeButton.focus({ preventScroll: true });
    const initial = state();
    const tabFirstPrevented = press("Tab");
    const first = state();
    const firstButton = targets()[0];
    const canvasRect = canvas.getBoundingClientRect();
    const source = store.doc.screens.find((screen) => screen.id === "link-source-screen");
    const sourceNode = source.nodes.find((node) => node.id === "link-frame");
    const ringRect = firstButton.getBoundingClientRect();
    const expectedRect = {
      left: canvasRect.left + (sourceNode.rect.x / source.width) * canvasRect.width,
      top: canvasRect.top + (sourceNode.rect.y / source.height) * canvasRect.height,
      width: (sourceNode.rect.w / source.width) * canvasRect.width,
      height: (sourceNode.rect.h / source.height) * canvasRect.height,
    };
    const ringGeometry = {
      aligned:
        Math.abs(ringRect.left - expectedRect.left) < 2 &&
        Math.abs(ringRect.top - expectedRect.top) < 2 &&
        Math.abs(ringRect.width - expectedRect.width) < 2 &&
        Math.abs(ringRect.height - expectedRect.height) < 2,
      overCanvas:
        ringRect.width > 0 &&
        ringRect.height > 0 &&
        ringRect.left >= canvasRect.left - 1 &&
        ringRect.top >= canvasRect.top - 1 &&
        ringRect.right <= canvasRect.right + 1 &&
        ringRect.bottom <= canvasRect.bottom + 1,
    };

    const tabSecondPrevented = press("Tab");
    const second = state();
    const shiftTabPrevented = press("Tab", { shiftKey: true });
    const shiftBack = state();

    closeButton.focus({ preventScroll: true });
    const wrapBackPrevented = press("Tab", { shiftKey: true });
    const wrapBack = state();
    const wrapForwardPrevented = press("Tab");
    const wrapForward = state();

    const frameTarget = targets()[0];
    frameTarget.focus({ preventScroll: true });
    const frameRing = activeState().ringVisible;
    const enterPrevented = press("Enter");
    const afterEnter = state();
    const docAfterEnter = JSON.stringify(store.doc.screens);
    const activeAfterEnter = store.activeScreenId;
    const undoAfterEnter = store.undoStack.length;

    back.click();
    const afterBack = state();
    const buttonTarget = targets()[1];
    buttonTarget.focus({ preventScroll: true });
    const spacePrevented = press(" ");
    const afterSpace = state();
    back.click();

    const hiddenTarget = targets()[2];
    hiddenTarget.focus({ preventScroll: true });
    const hiddenRing = activeState().ringVisible;
    const hiddenEnterPrevented = press("Enter");
    const afterHiddenEnter = state();
    const tabAfterHiddenPrevented = press("Tab");
    const afterTabHidden = state();
    const missingEnterPrevented = press("Enter");
    const afterMissingEnter = state();

    const docAfter = JSON.stringify(store.doc.screens);
    const activeAfter = store.activeScreenId;
    const undoAfter = store.undoStack.length;
    presentation.close();

    return {
      targetIds,
      targetLabels,
      layerInsideStage,
      overlayMode,
      initial,
      tabFirstPrevented,
      first,
      ringGeometry,
      tabSecondPrevented,
      second,
      shiftTabPrevented,
      shiftBack,
      wrapBackPrevented,
      wrapBack,
      wrapForwardPrevented,
      wrapForward,
      frameRing,
      enterPrevented,
      afterEnter,
      spacePrevented,
      afterSpace,
      afterBack,
      hiddenRing,
      hiddenEnterPrevented,
      afterHiddenEnter,
      tabAfterHiddenPrevented,
      afterTabHidden,
      missingEnterPrevented,
      afterMissingEnter,
      docBefore,
      docAfterEnter,
      docAfter,
      activeBefore,
      activeAfterEnter,
      activeAfter,
      undoBefore,
      undoAfterEnter,
      undoAfter,
    };
  });
  check(
    "Presentation puts linked frames and buttons in the keyboard order with a ring over the canvas",
    linkFocus.layerInsideStage &&
      linkFocus.overlayMode &&
      linkFocus.targetIds.join(",") === "link-frame,link-button,link-hidden-button,link-missing-button" &&
      linkFocus.targetLabels.every((label) => /link/i.test(label)) &&
      linkFocus.initial.targets === 4 &&
      linkFocus.initial.active.isClose === true &&
      linkFocus.tabFirstPrevented &&
      linkFocus.first.active.nodeId === "link-frame" &&
      linkFocus.first.active.linkScreenId === "link-target-screen" &&
      linkFocus.first.active.inside === true &&
      linkFocus.first.active.ringVisible === true &&
      linkFocus.first.active.outlineWidth >= 3 &&
      linkFocus.ringGeometry.aligned &&
      linkFocus.ringGeometry.overCanvas &&
      linkFocus.tabSecondPrevented &&
      linkFocus.second.active.nodeId === "link-button" &&
      linkFocus.second.active.ringVisible === true &&
      linkFocus.shiftTabPrevented &&
      linkFocus.shiftBack.active.nodeId === "link-frame",
  );
  check(
    "Tab and Shift+Tab wrap inside the Presentation viewer",
    linkFocus.wrapBackPrevented &&
      linkFocus.wrapBack.active.isZoomDouble === true &&
      linkFocus.wrapBack.active.inside === true &&
      linkFocus.wrapForwardPrevented &&
      linkFocus.wrapForward.active.isClose === true &&
      linkFocus.wrapForward.active.inside === true,
  );
  check(
    "Enter and Space follow a focused link, and focus stays inside the viewer",
    linkFocus.frameRing === true &&
      linkFocus.enterPrevented &&
      linkFocus.afterEnter.screenId === "link-target-screen" &&
      linkFocus.afterEnter.backDisabled === false &&
      linkFocus.afterEnter.targets === 0 &&
      linkFocus.afterEnter.active.inside === true &&
      linkFocus.afterEnter.active.isClose === true &&
      linkFocus.spacePrevented &&
      linkFocus.afterSpace.screenId === "link-target-screen" &&
      linkFocus.afterSpace.backDisabled === false &&
      linkFocus.afterSpace.active.inside === true &&
      linkFocus.afterSpace.active.isClose === true &&
      linkFocus.afterBack.screenId === "link-source-screen" &&
      linkFocus.afterBack.backDisabled === true &&
      linkFocus.afterBack.active.inside === true,
  );
  check(
    "focused links to hidden or missing screens stay put, while Tab skips to the next link",
    linkFocus.hiddenRing === true &&
      linkFocus.hiddenEnterPrevented &&
      linkFocus.afterHiddenEnter.screenId === "link-source-screen" &&
      linkFocus.afterHiddenEnter.backDisabled === true &&
      linkFocus.afterHiddenEnter.active.nodeId === "link-hidden-button" &&
      linkFocus.afterHiddenEnter.active.ringVisible === true &&
      linkFocus.tabAfterHiddenPrevented &&
      linkFocus.afterTabHidden.active.nodeId === "link-missing-button" &&
      linkFocus.missingEnterPrevented &&
      linkFocus.afterMissingEnter.screenId === "link-source-screen" &&
      linkFocus.afterMissingEnter.backDisabled === true &&
      linkFocus.afterMissingEnter.active.nodeId === "link-missing-button" &&
      linkFocus.afterMissingEnter.active.inside === true,
  );
  check(
    "keyboard focus never changes the document, active screen or undo stack",
    linkFocus.docBefore === linkFocus.docAfterEnter &&
      linkFocus.docBefore === linkFocus.docAfter &&
      linkFocus.activeBefore === linkFocus.activeAfterEnter &&
      linkFocus.activeBefore === linkFocus.activeAfter &&
      linkFocus.undoBefore === linkFocus.undoAfterEnter &&
      linkFocus.undoBefore === linkFocus.undoAfter,
  );

  /* -------------------------------------------- swipe-down closes Present */

  const swipeClose = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const root = document.getElementById("presentation");
    const stage = document.getElementById("presentation-stage");
    const canvas = document.getElementById("presentation-canvas");
    const footer = document.querySelector(".presentation-foot");
    const back = document.getElementById("presentation-back");
    const closeButton = document.getElementById("presentation-close");
    const zoomDouble = document.getElementById("presentation-zoom-double");
    const topbar = document.querySelector(".topbar");

    const state = () => ({
      open: presentation.isOpen(),
      hidden: root.hidden,
      screenId: presentation.getScreenId(),
      index: presentation.getIndex(),
      backDisabled: back.disabled,
      mode: document.body.dataset.mode,
      bodyClass: document.body.classList.contains("presentation-open"),
      topbarVisible: getComputedStyle(topbar).visibility !== "hidden",
      doubleOn: zoomDouble.classList.contains("is-on"),
    });
    const swipe = (target, fromX, fromY, toX, toY, pointerId) => {
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId,
        pointerType: "touch",
        isPrimary: true,
        clientX: fromX,
        clientY: fromY,
      };
      target.dispatchEvent(new PointerEvent("pointerdown", init));
      target.dispatchEvent(new PointerEvent("pointerup", { ...init, clientX: toX, clientY: toY }));
    };
    const tapLink = () => {
      const screen = store.doc.screens.find((item) => item.id === "link-source-screen");
      const node = screen.nodes.find((item) => item.id === "link-frame");
      const rect = canvas.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        pointerId: 93,
        pointerType: "touch",
        isPrimary: true,
        clientX: rect.left + ((node.rect.x + node.rect.w / 2) / screen.width) * rect.width,
        clientY: rect.top + ((node.rect.y + node.rect.h / 2) / screen.height) * rect.height,
      };
      canvas.dispatchEvent(new PointerEvent("pointerdown", init));
      canvas.dispatchEvent(new PointerEvent("pointerup", init));
    };

    store.setActiveScreen("link-source-screen");
    presentation.open();
    const opened = state();
    const activeBefore = store.activeScreenId;
    const undoBefore = store.undoStack.length;
    const docBefore = JSON.stringify(store.doc.screens);
    tapLink();
    const afterLink = state();

    swipe(stage, 220, 120, 220, 240, 95);
    const afterDown = state();
    const activeAfter = store.activeScreenId;
    const undoAfter = store.undoStack.length;
    const docAfter = JSON.stringify(store.doc.screens);

    store.setActiveScreen("link-target-screen");
    presentation.open();
    const reopenedOnTarget = state();
    presentation.close();
    store.setActiveScreen("link-source-screen");

    presentation.open();
    const beforeHorizontal = state();
    swipe(stage, 260, 180, 140, 185, 96);
    const afterHorizontal = state();
    swipe(stage, 220, 240, 220, 120, 97);
    const afterUp = state();
    swipe(footer, 220, 120, 220, 240, 98);
    const afterFooter = state();
    zoomDouble.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        pointerId: 99,
        pointerType: "touch",
        isPrimary: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    zoomDouble.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        pointerId: 99,
        pointerType: "touch",
        isPrimary: true,
        clientX: 10,
        clientY: 12,
      }),
    );
    const afterButtonPointer = state();
    zoomDouble.click();
    const afterButton = state();
    closeButton.click();
    const closed = state();

    return {
      opened,
      afterLink,
      afterDown,
      activeBefore,
      activeAfter,
      undoBefore,
      undoAfter,
      docBefore,
      docAfter,
      reopenedOnTarget,
      beforeHorizontal,
      afterHorizontal,
      afterUp,
      afterFooter,
      afterButtonPointer,
      afterButton,
      closed,
    };
  });
  check(
    "a vertical swipe down on the Presentation stage closes the viewer and returns to the mode it came from",
    swipeClose.opened.open &&
      swipeClose.afterLink.screenId === "link-target-screen" &&
      swipeClose.afterLink.backDisabled === false &&
      swipeClose.afterDown.open === false &&
      swipeClose.afterDown.hidden === true &&
      swipeClose.afterDown.bodyClass === false &&
      swipeClose.afterDown.topbarVisible === true &&
      swipeClose.afterDown.mode === swipeClose.opened.mode,
  );
  check(
    "closing by a swipe down clears link history and leaves the page untouched",
    swipeClose.reopenedOnTarget.open === true &&
      swipeClose.reopenedOnTarget.screenId === "link-target-screen" &&
      swipeClose.reopenedOnTarget.backDisabled === true &&
      swipeClose.activeBefore === swipeClose.activeAfter &&
      swipeClose.undoBefore === swipeClose.undoAfter &&
      swipeClose.docBefore === swipeClose.docAfter,
  );
  check(
    "horizontal swipes still move between screens, while vertical up and footer swipes do not close",
    swipeClose.beforeHorizontal.open === true &&
      swipeClose.afterHorizontal.open === true &&
      swipeClose.afterHorizontal.hidden === false &&
      swipeClose.afterHorizontal.index !== swipeClose.beforeHorizontal.index &&
      swipeClose.afterHorizontal.screenId !== swipeClose.beforeHorizontal.screenId &&
      swipeClose.afterUp.open === true &&
      swipeClose.afterUp.index === swipeClose.afterHorizontal.index &&
      swipeClose.afterUp.screenId === swipeClose.afterHorizontal.screenId &&
      swipeClose.afterFooter.open === true &&
      swipeClose.afterFooter.index === swipeClose.afterHorizontal.index &&
      swipeClose.afterFooter.screenId === swipeClose.afterHorizontal.screenId,
  );
  check(
    "tapping a Presentation button still clicks without starting a swipe",
    swipeClose.afterButtonPointer.open === true &&
      swipeClose.afterButtonPointer.screenId === swipeClose.afterFooter.screenId &&
      swipeClose.afterButtonPointer.doubleOn === false &&
      swipeClose.afterButton.open === true &&
      swipeClose.afterButton.screenId === swipeClose.afterFooter.screenId &&
      swipeClose.afterButton.doubleOn === true &&
      swipeClose.closed.open === false &&
      swipeClose.closed.hidden === true,
  );

  /* -------------------------------------------- Presentation link labels */

  const linkHint = await page.evaluate(() => {
    const presentation = window.paint.presentation;
    const store = window.screens.store;
    const root = document.getElementById("presentation");
    const stage = document.getElementById("presentation-stage");
    const canvas = document.getElementById("presentation-canvas");
    const header = document.querySelector(".presentation-head");
    const closeButton = document.getElementById("presentation-close");
    const hint = document.getElementById("presentation-link-hint");
    const layer = document.getElementById("presentation-link-targets");

    const targets = () => (layer ? [...layer.querySelectorAll(".presentation-link-target")] : []);
    const targetFor = (nodeId) => targets().find((button) => button.dataset.nodeId === nodeId) || null;
    const move = (target, clientX, clientY) => {
      target.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 120,
          pointerType: "mouse",
          isPrimary: true,
          clientX,
          clientY,
        }),
      );
    };
    const hoverNode = (nodeId) => {
      const button = targetFor(nodeId);
      const rect = button.getBoundingClientRect();
      move(canvas, rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    };
    const hintState = () => {
      const rect = hint ? hint.getBoundingClientRect() : null;
      const stageRect = stage.getBoundingClientRect();
      const style = hint ? getComputedStyle(hint) : null;
      return {
        hidden: hint ? hint.hidden : true,
        text: hint ? hint.textContent : "",
        insideStage: Boolean(stage && hint && stage.contains(hint)),
        inStageRect: Boolean(
          rect &&
            rect.left >= stageRect.left - 0.5 &&
            rect.top >= stageRect.top - 0.5 &&
            rect.right <= stageRect.right + 0.5 &&
            rect.bottom <= stageRect.bottom + 0.5,
        ),
        pointerEvents: style ? style.pointerEvents : "",
        position: style ? style.position : "",
        width: rect ? rect.width : 0,
        height: rect ? rect.height : 0,
        top: rect ? rect.top : 0,
        bottom: rect ? rect.bottom : 0,
        ariaHidden: hint ? hint.getAttribute("aria-hidden") || "" : "",
      };
    };
    const activeNodeId = () => {
      const active = document.activeElement;
      return active instanceof HTMLElement ? active.dataset.nodeId || "" : "";
    };

    store.setActiveScreen("link-source-screen");
    presentation.open();
    const docBefore = JSON.stringify(store.doc.screens);
    const activeBefore = store.activeScreenId;
    const undoBefore = store.undoStack.length;
    closeButton.focus({ preventScroll: true });
    const initial = hintState();
    const overlayMode = Boolean(
      hint &&
        stage &&
        stage.contains(hint) &&
        getComputedStyle(hint).position === "absolute" &&
        getComputedStyle(hint).pointerEvents === "none" &&
        hint.getAttribute("aria-hidden") === "true",
    );

    const visibleRect = hoverNode("link-frame");
    const hoverVisible = hintState();
    hoverNode("link-hidden-button");
    const hoverHidden = hintState();
    hoverNode("link-missing-button");
    const hoverMissing = hintState();
    move(header, 2, 2);
    const hoverOutside = hintState();

    const frameButton = targetFor("link-frame");
    frameButton.focus({ preventScroll: true });
    const focusVisible = hintState();
    const focusVisibleNode = activeNodeId();
    const hiddenButton = targetFor("link-hidden-button");
    hiddenButton.focus({ preventScroll: true });
    const focusHidden = hintState();
    const missingButton = targetFor("link-missing-button");
    missingButton.focus({ preventScroll: true });
    const focusMissing = hintState();
    closeButton.focus({ preventScroll: true });
    const focusClose = hintState();

    frameButton.focus({ preventScroll: true });
    hoverNode("link-hidden-button");
    const focusOverHover = hintState();
    move(header, 2, 2);
    const focusAfterLeave = hintState();
    closeButton.focus({ preventScroll: true });
    const afterBlur = hintState();

    const docAfter = JSON.stringify(store.doc.screens);
    const activeAfter = store.activeScreenId;
    const undoAfter = store.undoStack.length;
    const closedHint = (() => {
      presentation.close();
      return hintState();
    })();
    return {
      overlayMode,
      initial,
      visibleRect,
      hoverVisible,
      hoverHidden,
      hoverMissing,
      hoverOutside,
      focusVisible,
      focusVisibleNode,
      focusHidden,
      focusMissing,
      focusClose,
      focusOverHover,
      focusAfterLeave,
      afterBlur,
      closedHint,
      docBefore,
      docAfter,
      activeBefore,
      activeAfter,
      undoBefore,
      undoAfter,
    };
  });
  check(
    "hovering a linked frame or button shows a small overlay naming the destination screen",
    linkHint.overlayMode &&
      linkHint.initial.hidden === true &&
      linkHint.hoverVisible.hidden === false &&
      linkHint.hoverVisible.text === "Link Target" &&
      linkHint.hoverVisible.insideStage === true &&
      linkHint.hoverVisible.inStageRect === true &&
      linkHint.hoverVisible.width > 0 &&
      linkHint.hoverVisible.height > 0 &&
      (linkHint.hoverVisible.bottom <= linkHint.visibleRect.top + 1 ||
        linkHint.hoverVisible.top >= linkHint.visibleRect.bottom - 1) &&
      linkHint.hoverOutside.hidden === true,
  );
  check(
    "hidden destinations are labelled hidden, missing destinations show no label, and leaving hides it",
    linkHint.hoverHidden.hidden === false &&
      linkHint.hoverHidden.text === "Hidden" &&
      linkHint.hoverMissing.hidden === true &&
      linkHint.hoverMissing.text === "" &&
      linkHint.hoverOutside.hidden === true,
  );
  check(
    "keyboard focus shows the same label without changing the document, active screen or undo stack",
    linkHint.focusVisible.hidden === false &&
      linkHint.focusVisible.text === "Link Target" &&
      linkHint.focusVisibleNode === "link-frame" &&
      linkHint.focusHidden.hidden === false &&
      linkHint.focusHidden.text === "Hidden" &&
      linkHint.focusMissing.hidden === true &&
      linkHint.focusClose.hidden === true &&
      linkHint.focusOverHover.hidden === false &&
      linkHint.focusOverHover.text === "Link Target" &&
      linkHint.focusAfterLeave.hidden === false &&
      linkHint.focusAfterLeave.text === "Link Target" &&
      linkHint.afterBlur.hidden === true &&
      linkHint.closedHint.hidden === true &&
      linkHint.docBefore === linkHint.docAfter &&
      linkHint.activeBefore === linkHint.activeAfter &&
      linkHint.undoBefore === linkHint.undoAfter,
  );

  /* ------------------------------------------------- collaboration links */

  await page.evaluate(() => window.setAppMode("paint"));
  await page.evaluate(() => window.paint.room.open());
  await page.waitForFunction(
    () => location.hash.includes("room=") && document.getElementById("share-link-input")?.value.includes("#room="),
    null,
    { timeout: 6000 },
  );
  const shareLinkValue = await page.evaluate(() => document.getElementById("share-link-input").value);
  const ownerRoom = await page.evaluate(() => ({
    roomId: window.paint.room.current(),
    active: window.paint.live.isActive(),
    name: window.paint.live.getPresence ? "owner" : "",
  }));
  check(
    "creating a share link puts the room in the address and offers the full link to copy",
    Boolean(ownerRoom.roomId) && shareLinkValue.includes(`#room=${encodeURIComponent(ownerRoom.roomId)}`) && ownerRoom.active,
  );

  const secondContext = await browser.newContext();
  const secondPage = await secondContext.newPage();
  const secondErrors = [];
  secondPage.on("pageerror", (error) => secondErrors.push(error.message));
  secondPage.on("console", (message) => {
    if (message.type() === "error") secondErrors.push(message.text());
  });
  await secondPage.goto(shareLinkValue, { waitUntil: "load" });
  await secondPage.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await secondPage.waitForSelector("#join-dialog.open", { timeout: 6000 });
  const joinOnTop = await secondPage.evaluate(() => {
    const dialog = document.getElementById("join-dialog");
    const start = document.getElementById("start-screen");
    const title = dialog.querySelector(".sheet-title");
    const rect = title.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      startHidden: Boolean(start && start.hidden),
      hitInsideDialog: Boolean(hit && dialog.contains(hit)),
    };
  });
  check(
    "a room link skips the start screen and puts the join dialog on top",
    joinOnTop.startHidden && joinOnTop.hitInsideDialog,
  );
  await secondPage.fill("#join-name-input", "Rae");
  await secondPage.click('#join-form button[type="submit"]');
  await secondPage.waitForFunction(
    () => window.paint.room.current() && window.paint.live.isActive(),
    null,
    { timeout: 8000 },
  );
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".presence-line")].some(
        (el) => !el.hidden && /owner and Rae/.test(el.textContent),
      ),
    null,
    { timeout: 10000 },
  );
  const ownerLive = await page.evaluate(() => window.paint.live.isActive());
  const joinedState = await secondPage.evaluate(() => ({
    roomId: window.paint.room.current(),
    liveActive: window.paint.live.isActive(),
    paintName: localStorage.getItem("paint.painterName"),
    dialogHidden: document.getElementById("join-dialog").getAttribute("aria-hidden"),
  }));
  check(
    "opening the link asks for a name, joins the same page, connects live and shows owner and Rae",
    joinedState.roomId === ownerRoom.roomId &&
      joinedState.liveActive &&
      ownerLive &&
      joinedState.paintName === "Rae" &&
      joinedState.dialogHidden === "true",
  );

  const strokeBefore = await secondPage.evaluate(() => window.paint.store.doc.strokes.length);
  await page.evaluate(() => {
    window.paintAgent.stroke({
      points: [
        [120, 120],
        [260, 260],
      ],
      color: "#c73e1d",
      width: 14,
    });
  });
  await secondPage.waitForFunction(
    (before) => window.paint.store.doc.strokes.length > before,
    strokeBefore,
    { timeout: 8000 },
  );
  check(
    "a paint stroke made by the owner arrives live on the joined page",
    (await secondPage.evaluate(() => window.paint.store.doc.strokes.length)) > strokeBefore,
  );

  await secondPage.evaluate(() => {
    window.setAppMode("builder");
    const screenId = window.paint.store.activeScreenId;
    window.uiAgent.add({
      type: "text",
      screenId,
      id: "live-node",
      name: "Live node",
      text: "Live",
      rect: { x: 10, y: 10, w: 100, h: 30 },
      style: { color: "$color.ink" },
    });
    window.paint.store.change((doc) => {
      const screen = doc.screens.find((item) => item.id === screenId);
      const node = screen && screen.nodes.find((item) => item.id === "live-node");
      if (node) node.rect.x = 70;
    });
  });
  await page.waitForFunction(
    () => window.paint.store.doc.screens.flatMap((screen) => screen.nodes).some((node) => node.id === "live-node" && node.rect.x === 70),
    null,
    { timeout: 8000 },
  );
  const nodeFromOwner = await page.evaluate(() => {
    const node = window.paint.store.doc.screens.flatMap((screen) => screen.nodes).find((item) => item.id === "live-node");
    return node ? node.rect.x : -1;
  });
  check("a node moved in Screens by Rae arrives live on the owner's page", nodeFromOwner === 70);

  const beforeUndo = await page.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    undo: window.paint.store.undoStack.length,
  }));
  await page.evaluate(() => window.paint.store.undo());
  await page.waitForFunction(
    (before) => window.paint.store.doc.strokes.length < before,
    beforeUndo.strokes,
    { timeout: 8000 },
  );
  const afterUndo = await page.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    nodeX: window.paint.store.doc.screens.flatMap((screen) => screen.nodes).find((node) => node.id === "live-node")?.rect.x,
  }));
  check(
    "the owner's undo takes back only the owner's stroke, not Rae's node",
    afterUndo.strokes < beforeUndo.strokes && afterUndo.nodeX === 70,
  );

  const beforeReload = await secondPage.evaluate(() => localStorage.getItem("paint.painterName"));
  await secondPage.reload({ waitUntil: "load" });
  await secondPage.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await secondPage.waitForSelector("#join-dialog.open", { timeout: 6000 });
  const rememberedName = await secondPage.inputValue("#join-name-input");
  await secondPage.click('#join-form button[type="submit"]');
  await secondPage.waitForFunction(
    () => window.paint.room.current() && window.paint.live.isActive(),
    null,
    { timeout: 8000 },
  );
  check(
    "reloading the link offers the remembered name and rejoins as Rae",
    beforeReload === "Rae" && rememberedName === "Rae",
  );

  await secondContext.close();
  for (const error of secondErrors) pageErrors.push(error);

  /* ------------------------------------------------- view-only share links */

  await page.evaluate(() => window.paint.room.leave());
  await page.waitForFunction(() => !window.paint.room.current(), null, { timeout: 6000 });
  await page.click("#paint-share-btn");
  await page.waitForSelector("#sheet-share.open", { timeout: 6000 });
  const shareChoices = await page.evaluate(() => {
    const select = document.getElementById("share-access");
    const panel = document.getElementById("share-create-panel");
    return {
      createVisible: Boolean(panel && !panel.hidden),
      options: select ? [...select.options].map((option) => option.value) : [],
    };
  });
  check(
    "the Share sheet offers an edit link and a view-only link before a room exists",
    shareChoices.createVisible &&
      shareChoices.options.includes("edit") &&
      shareChoices.options.includes("view"),
  );
  await page.selectOption("#share-access", "view");
  await page.click("#share-create-page");
  await page.waitForFunction(
    () => {
      const input = document.getElementById("share-link-input");
      const id = window.paint.room.current();
      return Boolean(
        id &&
          input &&
          input.value.includes("#room=") &&
          !input.value.includes(`#room=${encodeURIComponent(id)}`),
      );
    },
    null,
    { timeout: 8000 },
  );
  const viewShare = await page.evaluate(() => ({
    editId: window.paint.room.current(),
    hash: location.hash,
    link: document.getElementById("share-link-input").value,
    status: document.getElementById("share-status")?.textContent || "",
    note: document.getElementById("share-note")?.textContent || "",
    access: window.paint.room.access(),
    readOnly: window.paint.isReadOnly(),
    liveActive: window.paint.live.isActive(),
  }));
  const viewId = decodeURIComponent((viewShare.link.split("#room=")[1] || "").split("&")[0]);

  check(
    "choosing view-only makes a separate view link while the owner keeps the edit capability",
    Boolean(viewShare.editId) &&
      viewId.length >= 20 &&
      viewId !== viewShare.editId &&
      viewShare.hash.includes(`#room=${encodeURIComponent(viewShare.editId)}`) &&
      viewShare.link.includes(`#room=${encodeURIComponent(viewId)}`) &&
      viewShare.access === "view" &&
      !viewShare.readOnly &&
      viewShare.liveActive &&
      /view/i.test(viewShare.status) &&
      /view/i.test(viewShare.note),
  );

  const viewContext = await browser.newContext();
  const viewPage = await viewContext.newPage();
  const viewErrors = [];
  viewPage.on("pageerror", (error) => viewErrors.push(error.message));
  viewPage.on("console", (message) => {
    if (message.type() === "error") viewErrors.push(message.text());
  });
  await viewPage.goto(viewShare.link, { waitUntil: "load" });
  await viewPage.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await viewPage.waitForSelector("#join-dialog.open", { timeout: 6000 });
  const viewJoinDialog = await viewPage.evaluate(() => ({
    count: document.getElementById("join-room-count")?.textContent || "",
    button: document.querySelector('#join-form button[type="submit"]')?.textContent || "",
  }));
  check(
    "a view-only link says it is view only in the join dialog before joining",
    /view only/i.test(viewJoinDialog.count) && /^View the page$/i.test(viewJoinDialog.button),
  );
  await viewPage.fill("#join-name-input", "Vee");
  await viewPage.click('#join-form button[type="submit"]');
  await viewPage.waitForFunction(
    () =>
      window.paint.room.current() &&
      window.paint.live.isActive() &&
      window.paint.room.isReadOnly() &&
      window.paint.isReadOnly(),
    null,
    { timeout: 10000 },
  );
  await viewPage.waitForFunction(
    () => {
      const root = document.getElementById("presentation");
      return Boolean(
        root &&
          !root.hidden &&
          window.paint.presentation.isOpen() &&
          window.paint.presentation.isLocked(),
      );
    },
    null,
    { timeout: 8000 },
  );
  await viewPage.waitForFunction(
    () => {
      const presence = document.getElementById("presentation-presence");
      return Boolean(presence && !presence.hidden && /owner and Vee/.test(presence.textContent || ""));
    },
    null,
    { timeout: 10000 },
  );
  const viewState = await viewPage.evaluate(() => {
    const store = window.paint.store;
    const presentation = window.paint.presentation;
    const closeButton = document.getElementById("presentation-close");
    const presence = document.getElementById("presentation-presence");
    const dock = document.querySelector(".paint-dock");
    const actions = document.querySelector(".topbar-actions");
    const beforeName = store.doc.name;
    let errorText = "";
    try {
      store.change((doc) => {
        doc.name = "Viewer edit";
      });
    } catch (error) {
      errorText = error.message || "";
    }
    return {
      roomId: window.paint.room.current(),
      roomReadOnly: window.paint.room.isReadOnly(),
      paintReadOnly: window.paint.isReadOnly(),
      liveReadOnly: window.paint.live.isReadOnly(),
      storeReadOnly: store.readOnly,
      bodyReadOnly: document.body.dataset.readOnly || "",
      readOnlyClass: document.body.classList.contains("read-only-room"),
      presentationOpen: presentation.isOpen(),
      presentationLocked: presentation.isLocked(),
      closeHidden: Boolean(closeButton && closeButton.hidden),
      presenceText: presence ? presence.textContent : "",
      dockHidden: Boolean(dock && getComputedStyle(dock).display === "none"),
      actionsHidden: Boolean(actions && getComputedStyle(actions).display === "none"),
      docUnchanged: store.doc.name === beforeName,
      errorText,
    };
  });
  check(
    "a visitor opening the view link joins read-only, lands in the locked Presentation viewer and cannot change the page",
    viewState.roomId === viewId &&
      viewState.roomReadOnly &&
      viewState.paintReadOnly &&
      viewState.liveReadOnly &&
      viewState.storeReadOnly &&
      viewState.bodyReadOnly === "true" &&
      viewState.readOnlyClass &&
      viewState.presentationOpen &&
      viewState.presentationLocked &&
      viewState.closeHidden &&
      /owner and Vee/.test(viewState.presenceText) &&
      viewState.dockHidden &&
      viewState.actionsHidden &&
      viewState.docUnchanged &&
      /view-only/i.test(viewState.errorText),
  );

  await viewPage.keyboard.press("Escape");
  const viewAfterEscape = await viewPage.evaluate(() => ({
    open: window.paint.presentation.isOpen(),
    locked: window.paint.presentation.isLocked(),
  }));
  check(
    "Escape leaves the locked view-only Presentation viewer open",
    viewAfterEscape.open && viewAfterEscape.locked,
  );

  const viewStrokeBefore = await viewPage.evaluate(() => window.paint.store.doc.strokes.length);
  await page.evaluate(() => {
    window.paintAgent.stroke({
      points: [
        [180, 180],
        [320, 320],
      ],
      color: "#1e4f8a",
      width: 12,
    });
  });
  await viewPage.waitForFunction(
    (before) => window.paint.store.doc.strokes.length > before,
    viewStrokeBefore,
    { timeout: 8000 },
  );
  check(
    "a stroke from the owner still arrives live in the view-only viewer",
    (await viewPage.evaluate(() => window.paint.store.doc.strokes.length)) > viewStrokeBefore,
  );

  /* ------------------------------------------------- revoke and expiry */

  const expiryState = await page.evaluate(() => {
    const expiry = document.getElementById("share-expiry");
    return {
      sheetOpen: document.getElementById("sheet-share").classList.contains("open"),
      expiryText: expiry ? expiry.textContent : "",
      expiryHidden: Boolean(expiry && expiry.hidden),
      revokeButton: Boolean(document.getElementById("share-revoke")),
      roomId: window.paint.room.current(),
    };
  });
  check(
    "the Share sheet shows when the link will expire and offers Revoke link",
    expiryState.sheetOpen &&
      expiryState.revokeButton &&
      !expiryState.expiryHidden &&
      /expires/i.test(expiryState.expiryText) &&
      Boolean(expiryState.roomId),
  );

  const ownerId = expiryState.roomId;
  const cancelDialog = new Promise((resolve) => {
    page.once("dialog", (dialog) => {
      const message = dialog.message();
      dialog.dismiss().then(() => resolve(message), () => resolve(message));
    });
  });
  await page.click("#share-revoke");
  const cancelPrompt = await cancelDialog;
  const afterCancel = await page.evaluate(async (id) => {
    const response = await fetch(`/api/rooms/${encodeURIComponent(id)}`, { cache: "no-store" });
    return {
      status: response.status,
      roomId: window.paint.room.current(),
      sheetOpen: document.getElementById("sheet-share").classList.contains("open"),
      liveActive: window.paint.live.isActive(),
    };
  }, ownerId);
  check(
    "cancelling the revoke confirmation keeps the room and its stream",
    /revoke/i.test(cancelPrompt) &&
      afterCancel.status === 200 &&
      afterCancel.roomId === ownerId &&
      afterCancel.sheetOpen &&
      afterCancel.liveActive,
  );

  const ownerBeforeRevoke = await page.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    name: window.paint.store.doc.name,
  }));
  const viewBeforeRevoke = await viewPage.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    name: window.paint.store.doc.name,
  }));
  const revokeDialog = new Promise((resolve) => {
    page.once("dialog", (dialog) => {
      const message = dialog.message();
      dialog.accept().then(() => resolve(message), () => resolve(message));
    });
  });
  await page.click("#share-revoke");
  const revokePrompt = await revokeDialog;
  await page.waitForFunction(
    () => !window.paint.room.current() && !window.paint.live.isActive(),
    null,
    { timeout: 8000 },
  );
  const ownerAfterRevoke = await page.evaluate(async (ids) => {
    const statuses = {};
    for (const [key, id] of Object.entries(ids)) {
      const response = await fetch(`/api/rooms/${encodeURIComponent(id)}`, { cache: "no-store" });
      statuses[key] = response.status;
    }
    return {
      roomId: window.paint.room.current(),
      liveActive: window.paint.live.isActive(),
      readOnly: window.paint.isReadOnly(),
      hash: location.hash,
      sheetOpen: document.getElementById("sheet-share").classList.contains("open"),
      strokes: window.paint.store.doc.strokes.length,
      name: window.paint.store.doc.name,
      statuses,
    };
  }, { edit: ownerId, view: viewId });
  check(
    "revoking deletes the room, closes the share sheet and keeps the owner's local page",
    /revoke/i.test(revokePrompt) &&
      !ownerAfterRevoke.roomId &&
      !ownerAfterRevoke.liveActive &&
      !ownerAfterRevoke.readOnly &&
      !ownerAfterRevoke.hash.includes("room=") &&
      !ownerAfterRevoke.sheetOpen &&
      ownerAfterRevoke.strokes === ownerBeforeRevoke.strokes &&
      ownerAfterRevoke.name === ownerBeforeRevoke.name &&
      ownerAfterRevoke.statuses.edit === 404 &&
      ownerAfterRevoke.statuses.view === 404,
  );

  await viewPage.waitForFunction(
    () =>
      !window.paint.room.current() &&
      !window.paint.presentation.isOpen() &&
      !window.paint.isReadOnly() &&
      !window.paint.room.isReadOnly(),
    null,
    { timeout: 8000 },
  );
  const viewAfterRevoke = await viewPage.evaluate(() => ({
    roomId: window.paint.room.current(),
    liveActive: window.paint.live.isActive(),
    liveReadOnly: window.paint.live.isReadOnly(),
    paintReadOnly: window.paint.isReadOnly(),
    roomReadOnly: window.paint.room.isReadOnly(),
    storeReadOnly: window.paint.store.readOnly,
    presentationOpen: window.paint.presentation.isOpen(),
    presentationLocked: window.paint.presentation.isLocked(),
    bodyReadOnly: document.body.dataset.readOnly || "",
    hash: location.hash,
    strokes: window.paint.store.doc.strokes.length,
    name: window.paint.store.doc.name,
  }));
  check(
    "revoking ends an open stream and returns the view-only viewer to an unlocked local page",
    !viewAfterRevoke.roomId &&
      !viewAfterRevoke.liveActive &&
      !viewAfterRevoke.liveReadOnly &&
      !viewAfterRevoke.paintReadOnly &&
      !viewAfterRevoke.roomReadOnly &&
      !viewAfterRevoke.storeReadOnly &&
      !viewAfterRevoke.presentationOpen &&
      !viewAfterRevoke.presentationLocked &&
      viewAfterRevoke.bodyReadOnly === "" &&
      !viewAfterRevoke.hash.includes("room=") &&
      viewAfterRevoke.strokes === viewBeforeRevoke.strokes &&
      viewAfterRevoke.name === viewBeforeRevoke.name,
  );

  await viewContext.close();
  for (const error of viewErrors) pageErrors.push(error);

  /* --------------------------------------------- passphrase-protected rooms */

  await page.evaluate(() => {
    document.getElementById("paint-share-btn").click();
    document.getElementById("share-passphrase").value = "studio secret";
  });
  await page.click("#share-create-page");
  await page.waitForFunction(
    () => {
      const panel = document.getElementById("share-room-panel");
      return panel && panel.hidden === false && document.getElementById("share-link-input").value.includes("#room=");
    },
    null,
    { timeout: 10000 },
  );
  const ownerKey = await page.evaluate(() => ({
    link: document.getElementById("share-link-input").value,
    room: window.paint.room.current(),
    note: document.getElementById("share-status").textContent,
    hash: location.hash,
    stored: JSON.stringify({ ...localStorage }),
    docName: window.paint.store.doc.name,
  }));
  check(
    "the Share sheet creates a passphrase-protected room without the secret ever reaching the link or storage",
    ownerKey.room &&
      !ownerKey.link.includes("studio secret") &&
      !ownerKey.hash.includes("studio secret") &&
      !ownerKey.stored.includes("studio secret") &&
      /passphrase/i.test(ownerKey.note),
  );

  const keyContext = await browser.newContext();
  const keyPage = await keyContext.newPage();
  const keyErrors = [];
  keyPage.on("pageerror", (error) => keyErrors.push(error.message));
  keyPage.on("console", (message) => {
    if (message.type() === "error") keyErrors.push(message.text());
  });
  await keyPage.goto(ownerKey.link, { waitUntil: "load" });
  await keyPage.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await keyPage.waitForSelector("#join-dialog.open", { timeout: 6000 });
  const joinPrompt = await keyPage.evaluate(() => ({
    title: document.getElementById("join-room-name").textContent,
    fieldVisible: document.getElementById("join-passphrase-field").hidden === false,
    hash: location.hash,
  }));
  check(
    "a protected link asks for the passphrase at the join prompt",
    joinPrompt.fieldVisible && !joinPrompt.hash.includes("studio secret") && /protected|passphrase/i.test(joinPrompt.title),
  );

  await keyPage.fill("#join-name-input", "Rae");
  await keyPage.fill("#join-passphrase", "wrong guess");
  await keyPage.click('#join-form button[type="submit"]');
  await keyPage.waitForFunction(
    () => /passphrase/i.test(document.getElementById("join-status").textContent || ""),
    null,
    { timeout: 8000 },
  );
  const refused = await keyPage.evaluate(() => ({
    status: document.getElementById("join-status").textContent,
    stillOpen: document.getElementById("join-dialog").classList.contains("open"),
    joined: window.paint.room.current(),
  }));
  check(
    "a wrong passphrase refuses the join in place with a clear message",
    refused.stillOpen && !refused.joined && /passphrase/i.test(refused.status),
  );

  await keyPage.fill("#join-passphrase", "studio secret");
  await keyPage.click('#join-form button[type="submit"]');
  await keyPage.waitForFunction(
    (id) =>
      window.paint.room.current() === id &&
      document.getElementById("join-dialog").getAttribute("aria-hidden") === "true",
    ownerKey.room,
    { timeout: 15000 },
  );
  const joinedKey = await keyPage.evaluate((id) => ({
    room: window.paint.room.current(),
    live: window.paint.live.isActive(),
    liveReadOnly: window.paint.live.isReadOnly(),
    readOnly: window.paint.isReadOnly(),
    hash: location.hash,
    stored: JSON.stringify({ ...localStorage }),
    name: window.paint.store.doc.name,
  }), ownerKey.room);
  check(
    "the right passphrase joins the protected room live and editable, and the secret stays out of storage",
    joinedKey.room === ownerKey.room &&
      joinedKey.live &&
      !joinedKey.liveReadOnly &&
      !joinedKey.readOnly &&
      !joinedKey.hash.includes("studio secret") &&
      !joinedKey.stored.includes("studio secret") &&
      joinedKey.name === ownerKey.docName,
  );

  const keyStrokeBefore = await keyPage.evaluate(() => window.paint.store.doc.strokes.length);
  await page.evaluate(() => {
    window.paintAgent.stroke({
      points: [
        [40, 40],
        [90, 90],
      ],
      size: 6,
      color: "#aa2244",
    });
  });
  await keyPage.waitForFunction(
    (before) => window.paint.store.doc.strokes.length > before,
    keyStrokeBefore,
    { timeout: 10000 },
  );
  await page.waitForFunction(
    () => {
      const line = document.querySelector(".presence-line");
      return line && !line.hidden && line.textContent.includes("Rae");
    },
    null,
    { timeout: 10000 },
  );
  const streamed = await keyPage.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    name: window.paint.store.doc.name,
  }));
  check(
    "a protected room streams the owner's strokes and presence to a keyed viewer",
    streamed.strokes > keyStrokeBefore && streamed.name === ownerKey.docName,
  );

  await keyPage.evaluate(() => window.paint.room.leave());
  await keyContext.close();
  for (const error of keyErrors) pageErrors.push(error);
  await page.evaluate(() => window.paint.room.leave());
  await page.waitForFunction(() => !window.paint.room.current(), null, { timeout: 8000 });

  /* ------------------------------------------------------- share link QR */

  await page.evaluate(() => {
    document.getElementById("paint-share-btn").click();
  });
  await page.click("#share-create-page");
  await page.waitForFunction(
    () => {
      const panel = document.getElementById("share-room-panel");
      return panel && panel.hidden === false && document.getElementById("share-link-input").value.includes("#room=");
    },
    null,
    { timeout: 10000 },
  );
  const qrFirstRoom = await page.evaluate(() => window.paint.room.current());
  const qrBefore = await page.evaluate(() => ({
    hidden: document.getElementById("share-qr-wrap").hidden,
    expanded: document.getElementById("share-qr-btn").getAttribute("aria-expanded"),
  }));
  check(
    "the Share sheet keeps the QR code out of the way until it is asked for",
    qrBefore.hidden === true && qrBefore.expanded === "false",
  );
  await page.click("#share-qr-btn");
  await page.waitForFunction(
    () => document.getElementById("share-qr-wrap").hidden === false,
    null,
    { timeout: 4000 },
  );
  const qrOne = await page.evaluate(() => {
    const canvas = document.getElementById("share-qr");
    return {
      url: canvas.toDataURL(),
      size: canvas.width,
      link: document.getElementById("share-link-input").value,
      expanded: document.getElementById("share-qr-btn").getAttribute("aria-expanded"),
      finderDark: canvas.getContext("2d").getImageData(22, 22, 1, 1).data[0],
      quietLight: canvas.getContext("2d").getImageData(2, 2, 1, 1).data[0],
    };
  });
  check(
    "tapping QR code draws this room's link as a canvas scannable from another screen",
    qrOne.expanded === "true" &&
      qrOne.size >= 145 &&
      qrOne.size <= 245 &&
      qrOne.link.includes(`room=${qrFirstRoom}`) &&
      qrOne.finderDark < 100 &&
      qrOne.quietLight > 200,
  );

  await page.evaluate(() => window.paint.room.leave());
  await page.evaluate(() => {
    document.getElementById("paint-share-btn").click();
  });
  await page.click("#share-create-page");
  await page.waitForFunction(
    () => {
      const panel = document.getElementById("share-room-panel");
      return panel && panel.hidden === false && document.getElementById("share-link-input").value.includes("#room=");
    },
    null,
    { timeout: 10000 },
  );
  const qrSecondRoom = await page.evaluate(() => window.paint.room.current());
  await page.click("#share-qr-btn");
  await page.waitForFunction(
    () => document.getElementById("share-qr-wrap").hidden === false,
    null,
    { timeout: 4000 },
  );
  const qrTwo = await page.evaluate(() => document.getElementById("share-qr").toDataURL());
  check(
    "a regenerated link redraws the QR code for the new room",
    qrSecondRoom !== qrFirstRoom && qrTwo !== qrOne.url,
  );
  await page.click("#share-qr-btn");
  const qrAfterToggle = await page.evaluate(() => document.getElementById("share-qr-wrap").hidden);
  check("tapping the button again hides the QR code", qrAfterToggle === true);
  await page.evaluate(() => window.paint.room.leave());

  /* --------------------------------------------------- clear Ask AI keys */

  const keysStroke = await page.evaluate(() => {
    window.paintAgent.stroke({
      points: [
        [60, 60],
        [90, 90],
      ],
      size: 8,
      color: "#2244aa",
    });
    return {
      strokes: window.paint.store.doc.strokes.length,
      undoDepth: window.paint.store.undoStack.length,
    };
  });

  const keyPanel = await page.evaluate(() => {
    localStorage.setItem("paint.key.google", "test-google-key");
    localStorage.setItem("paint.key.openai", "test-openai-key");
    localStorage.setItem("paint.recentColors", '["#123456"]');
    document.getElementById("btn-ai").click();
    return {
      open: document.getElementById("sheet-ai").getAttribute("aria-hidden") === "false",
      warning: document.getElementById("ai-key-storage").textContent,
      storedLine: document.getElementById("ai-keys-state").textContent,
      clearEnabled: !document.getElementById("ai-key-clear").disabled,
      keyValue: document.getElementById("ai-key").value,
      keyLine: document.getElementById("ai-key-state").textContent,
    };
  });
  check(
    "the Ask AI panel warns that keys live in localStorage, says how many are stored and offers Clear keys",
    keyPanel.open &&
      keyPanel.warning.includes("localStorage") &&
      keyPanel.warning.includes("scripts on this origin") &&
      keyPanel.storedLine.includes("2 provider keys stored") &&
      keyPanel.clearEnabled &&
      keyPanel.keyValue === "test-google-key" &&
      keyPanel.keyLine.includes("A key is saved for Google"),
  );

  const cleared = await page.evaluate(() => {
    document.getElementById("ai-key-clear").click();
    return {
      keysLeft: Object.keys(localStorage).filter((name) => name.startsWith("paint.key.")),
      recentLeft: localStorage.getItem("paint.recentColors"),
      storedLine: document.getElementById("ai-keys-state").textContent,
      clearDisabled: document.getElementById("ai-key-clear").disabled,
      keyValue: document.getElementById("ai-key").value,
      keyLine: document.getElementById("ai-key-state").textContent,
    };
  });
  check(
    "Clear keys removes every provider key, leaves other storage alone and disables itself",
    cleared.keysLeft.length === 0 &&
      cleared.recentLeft === '["#123456"]' &&
      cleared.storedLine.includes("No provider keys stored") &&
      cleared.clearDisabled &&
      cleared.keyValue === "" &&
      cleared.keyLine.includes("No key yet"),
  );

  const afterClear = await page.evaluate(() => ({
    strokes: window.paint.store.doc.strokes.length,
    undoDepth: window.paint.store.undoStack.length,
    canUndo: window.paint.store.canUndo,
  }));
  check(
    "clearing keys never touches the page or its undo stack",
    afterClear.strokes === keysStroke.strokes &&
      afterClear.undoDepth === keysStroke.undoDepth &&
      afterClear.canUndo === (keysStroke.undoDepth > 0),
  );

  /* ---------------------------------------- follow controls and comments */

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await page.evaluate(() => window.paint.room.open());
  await page.waitForFunction(
    () =>
      document.getElementById("share-room-panel")?.hidden === false &&
      document.getElementById("share-link-input")?.value.includes("#room="),
    null,
    { timeout: 8000 },
  );
  const followLink = await page.evaluate(() => document.getElementById("share-link-input").value);
  const followContext = await browser.newContext();
  const followPage = await followContext.newPage();
  const followErrors = [];
  followPage.on("pageerror", (error) => followErrors.push(error.message));
  followPage.on("console", (message) => {
    if (message.type() === "error") followErrors.push(message.text());
  });
  await followPage.goto(followLink, { waitUntil: "load" });
  await followPage.waitForFunction(() => window.paintReady === true, null, { timeout: 20000 });
  await followPage.waitForSelector("#join-dialog.open", { timeout: 6000 });
  await followPage.fill("#join-name-input", "Rae");
  await followPage.click('#join-form button[type="submit"]');
  await followPage.waitForFunction(
    () => window.paint.room.current() && window.paint.live.isActive(),
    null,
    { timeout: 8000 },
  );
  await page.waitForFunction(
    () => {
      const line = document.getElementById("paint-presence");
      return line && !line.hidden && /Rae/.test(line.textContent || "");
    },
    null,
    { timeout: 10000 },
  );
  await page.evaluate(() => document.getElementById("paint-presence").click());
  await page.waitForFunction(
    () => {
      const pop = document.querySelector(".presence-pop");
      return pop && !pop.hidden && [...pop.querySelectorAll(".follow-btn")].some((button) => /Follow/.test(button.textContent));
    },
    null,
    { timeout: 6000 },
  );
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".presence-pop-row")].find((item) => /Rae/.test(item.textContent || ""));
    row?.querySelector(".follow-btn")?.click();
  });
  await page.waitForFunction(
    () => {
      const chip = document.querySelector(".follow-chip");
      return chip && !chip.hidden && /Following Rae/.test(chip.textContent || "") && window.paint.follow.isFollowing();
    },
    null,
    { timeout: 6000 },
  );
  const followedChip = await page.evaluate(() => ({
    following: window.paint.follow.isFollowing(),
    actor: window.paint.follow.followedActor(),
    name: window.paint.follow.followedName(),
    label: document.querySelector(".follow-chip-label")?.textContent || "",
  }));
  check(
    "Follow in the painters list shows the Following Rae chip",
    followedChip.following && followedChip.name === "Rae" && followedChip.label === "Following Rae" && Boolean(followedChip.actor),
  );
  await page.evaluate(() => document.querySelector(".follow-chip-stop")?.click());
  await page.waitForFunction(
    () => {
      const chip = document.querySelector(".follow-chip");
      return chip && chip.hidden && !window.paint.follow.isFollowing();
    },
    null,
    { timeout: 6000 },
  );
  const stoppedFollow = await page.evaluate(() => ({
    following: window.paint.follow.isFollowing(),
    chipHidden: document.querySelector(".follow-chip")?.hidden === true,
  }));
  check("the Stop button on the following chip ends following", !stoppedFollow.following && stoppedFollow.chipHidden);

  const followOwnerScreen = await page.evaluate(() => window.paint.store.activeScreenId);
  await page.evaluate(() => window.paint.presentation.open());
  await page.waitForFunction(() => window.paint.presentation.isOpen());
  await followPage.waitForFunction(
    (screenId) => {
      const entries = window.paint.live.getPresence();
      return entries.some(
        (entry) =>
          entry.name === "owner" &&
          entry.viewport &&
          entry.viewport.screenId === screenId &&
          entry.viewport.zoom === undefined,
      );
    },
    followOwnerScreen,
    { timeout: 10000 },
  );
  check("opening Presentation publishes the presented screen to the live room", true);
  await page.evaluate(() => window.paint.presentation.close());
  await page.waitForFunction(() => !window.paint.presentation.isOpen());
  await followPage.waitForFunction(
    (screenId) => {
      const entries = window.paint.live.getPresence();
      return entries.some(
        (entry) =>
          entry.name === "owner" &&
          entry.viewport &&
          entry.viewport.screenId === screenId &&
          typeof entry.viewport.zoom === "number",
      );
    },
    followOwnerScreen,
    { timeout: 10000 },
  );
  check("closing Presentation publishes the studio viewport again", true);

  await followPage.evaluate(() => window.paint.room.leave());
  await followContext.close();
  for (const error of followErrors) pageErrors.push(error);

  await page.evaluate(() => {
    document.getElementById("share-qr-btn").click();
  });
  await page.waitForFunction(() => document.getElementById("share-qr-wrap").hidden === false, null, { timeout: 4000 });
  await page.evaluate(() => window.paint.room.leave());
  await page.waitForFunction(() => !window.paint.room.current(), null, { timeout: 8000 });
  await page.evaluate(() => window.paint.room.open());
  await page.waitForFunction(
    () => {
      const panel = document.getElementById("share-room-panel");
      return panel && panel.hidden === false && document.getElementById("share-link-input").value.includes("#room=");
    },
    null,
    { timeout: 8000 },
  );
  const qrAfterNewRoom = await page.evaluate(() => ({
    hidden: document.getElementById("share-qr-wrap").hidden,
    expanded: document.getElementById("share-qr-btn").getAttribute("aria-expanded"),
  }));
  check(
    "a new room's Share sheet starts with the QR code closed",
    qrAfterNewRoom.hidden === true && qrAfterNewRoom.expanded === "false",
  );
  await page.evaluate(() => window.paint.room.leave());
  await page.waitForFunction(() => !window.paint.room.current(), null, { timeout: 8000 });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  await page.evaluate(() => window.setAppMode("builder"));
  const commentScreen = await page.evaluate(() => window.paint.store.activeScreenId);
  await page.evaluate((screenId) => {
    window.uiAgent.add({
      type: "text",
      screenId,
      id: "pin-select-node",
      name: "Pin select node",
      text: "Note",
      rect: { x: 24, y: 24, w: 120, h: 36 },
      style: { color: "$color.ink" },
    });
    window.screens.builder.closeSheet();
  }, commentScreen);
  await page.waitForSelector('#builder-board [data-node-id="pin-select-node"]', { timeout: 6000 });
  await page.evaluate(() => document.getElementById("ui-btn-comments").click());
  await page.waitForSelector("#sheet-comments.open", { timeout: 6000 });
  await page.evaluate(() => document.getElementById("btn-add-comment").click());
  const commentPlace = await page.evaluate((screenId) => {
    const shell = document.querySelector(`.ui-board[data-screen-id="${screenId}"]`);
    if (!shell) return null;
    const rect = shell.getBoundingClientRect();
    const scale = Number(shell.dataset.scale) || 1;
    return { x: rect.left + 76 * scale, y: rect.top + 140 * scale };
  }, commentScreen);
  await page.mouse.click(commentPlace.x, commentPlace.y);
  await page.waitForFunction(() => document.getElementById("comment-composer").hidden === false, null, { timeout: 6000 });
  const commentComposerState = await page.evaluate(() => ({
    selectionKept: Boolean(document.querySelector("#builder-board .ui-select")),
    place: document.getElementById("comment-place").textContent,
    as: document.getElementById("comment-as").textContent,
  }));
  check(
    "placing a comment pin keeps the selected node selected",
    commentComposerState.selectionKept && /On /.test(commentComposerState.place),
  );
  await page.fill("#comment-text", "Check this edge");
  await page.click("#comment-add");
  await page.waitForSelector(`.ui-board[data-screen-id="${commentScreen}"] .comment-pin`, { timeout: 6000 });
  await page.click(`.ui-board[data-screen-id="${commentScreen}"] .comment-pin`);
  await page.waitForSelector("#sheet-comments.open", { timeout: 6000 });
  const pinSelection = await page.evaluate(() => ({
    selectionKept: Boolean(document.querySelector("#builder-board .ui-select")),
    rows: document.querySelectorAll("#comments-list .comment-row").length,
    text: document.querySelector("#comments-list .comment-text")?.textContent || "",
  }));
  check(
    "tapping a screen comment pin opens the Comments sheet without clearing the selection",
    pinSelection.selectionKept && pinSelection.rows >= 1 && pinSelection.text === "Check this edge",
  );
  await page.evaluate(() => document.querySelector('#sheet-comments [data-close]')?.click());
  await page.waitForFunction(() => !document.getElementById("sheet-comments").classList.contains("open"), null, { timeout: 4000 });
  await page.evaluate(() => window.paint.store.undo());
  await page.evaluate(() => window.setAppMode("paint"));

} catch (error) {
  failed += 1;
  console.log(`FAIL  the run stopped: ${error.message}`);
} finally {
  for (const error of pageErrors) console.log(`page error: ${error}`);
  failed += pageErrors.length;
  await browser.close();
  await base.close();
  console.log(failed ? `${failed} failure(s).` : "All checks passed.");
  process.exitCode = failed ? 1 : 0;
}
