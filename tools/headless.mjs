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

  const before = await page.evaluate(() => document.getElementById("paper").toDataURL());
  // A fresh profile opens onto the example drawing, so count from where it starts.
  const startCount = await page.evaluate(() => window.paint.store.doc.strokes.length);
  check("a first run opens onto the example drawing", startCount > 40);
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
    if (!db) return false;
    return await new Promise((resolve) => {
      const tx = db.transaction("documents", "readonly");
      const get = tx.objectStore("documents").get("current");
      get.onsuccess = () => resolve(Boolean(get.result));
      get.onerror = () => resolve(false);
    });
  });
  check("the drawing is autosaved", saved);

  const pdf = await page.evaluate(async () => {
    const { exportDocument } = await import("./js/export.js");
    const result = await exportDocument(window.paint.store.doc, "pdf");
    return await result.blob.text();
  });
  check("the studio exports a whole PDF", pdf.startsWith("%PDF-1.7") && pdf.includes("%%EOF"));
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
