// ProgrammArtist promo — footage capture.
//
// Drives the real app in headless Chromium (the same static server and
// Playwright the repo's tests use) and saves stills and frame sequences to
// promo/build/footage/. Every capture is best-effort: a step that fails logs a
// warning and the render falls back for that shot, so the workflow still
// produces a complete video.

import { chromium } from "playwright";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../../tools/static-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const outDir = path.join(repoRoot, "promo/build/footage");

const manifest = { stills: {}, sequences: {}, warnings: [] };

function warn(message) {
  manifest.warnings.push(message);
  console.warn(`capture: ${message}`);
}

const settle = async (page, ms = 60) => {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
      }),
  );
  if (ms > 0) await page.waitForTimeout(ms);
};

const shot = async (page, name) => {
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, type: "jpeg", quality: 86 });
  return name;
};

async function main() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const server = await startServer(repoRoot, 0);
  const browser = await chromium.launch({
    args: ["--force-color-profile=srgb", "--disable-lcd-text"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.25,
    locale: "en-US",
    colorScheme: "dark",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept().catch(() => {}));

  try {
    await page.goto(`${server.url}/index.html`, { waitUntil: "load" });
    await page.waitForFunction(() => window.paintReady === true, null, { timeout: 30000 });

    /* ------------------------------------------------- start screen */
    try {
      await page.waitForSelector("#start-screen:not([hidden])", { timeout: 6000 });
      await settle(page, 200);
      await shot(page, "start.jpg");
      await page.evaluate(() => document.getElementById("start-tab-designs")?.click());
      await settle(page, 150);
      manifest.stills.designs = await shot(page, "designs.jpg");

      await page.evaluate(() =>
        document.querySelector('#start-designs [data-template-id="welcome-screen"]')?.click(),
      );
      await page.waitForFunction(
        () => {
          const screen = document.getElementById("start-screen");
          return Boolean(screen && screen.hidden && window.paint.store.doc.name === "Welcome screen");
        },
        null,
        { timeout: 8000 },
      );
    } catch (error) {
      warn(`start screen capture: ${error.message}`);
      // Fall through with whatever page the app is showing.
    }

    /* ------------------------------------------------- paint replay */
    try {
      await settle(page, 300);
      // Hide the UI layout under the strokes first, so the painting is the star
      // of every Paint shot (the Screens half still composites in Screens).
      await page.evaluate(() => {
        const quick = document.getElementById("btn-quick-visibility");
        const label = `${quick?.getAttribute("title") || ""} ${quick?.getAttribute("aria-label") || ""}`;
        if (quick && /hide/i.test(label)) quick.click();
      });
      await settle(page, 120);
      await page.evaluate(() => document.getElementById("btn-menu")?.click());
      await page.waitForTimeout(250);
      await page.evaluate(() => document.getElementById("btn-demo")?.click());
      await page.waitForTimeout(120);
      // Pause the automatic replay and step through it deterministically.
      await page.evaluate(() => {
        const play = document.getElementById("scrub-play");
        if (play && play.textContent.trim() === "Pause") play.click();
      });
      const max = await page.evaluate(() => Number(document.getElementById("scrub-range").max || 0));
      if (!max) throw new Error("the example script did not load");
      const frames = 34;
      const names = [];
      for (let i = 1; i <= frames; i += 1) {
        const index = Math.round((max * i) / frames);
        await page.evaluate((value) => {
          const range = document.getElementById("scrub-range");
          range.value = String(value);
          range.dispatchEvent(new Event("input", { bubbles: true }));
        }, index);
        await settle(page, 28);
        names.push(await shot(page, `demo-${String(i).padStart(2, "0")}.jpg`));
      }
      manifest.sequences.paintDemo = names;
      await page.evaluate(() => document.getElementById("scrub-keep")?.click());
      await page.waitForFunction(() => document.getElementById("scrubber").hidden === true, null, {
        timeout: 5000,
      });
      await settle(page, 150);
      manifest.stills.paintFinal = await shot(page, "paint-final.jpg");
    } catch (error) {
      warn(`paint replay capture: ${error.message}`);
    }

    /* ------------------------------------------- watercolour stroke */
    try {
      await page.evaluate(() => {
        document.querySelector('.brush[data-tool="watercolor"]')?.click();
        const slider = document.getElementById("size-slider");
        if (slider) {
          slider.value = "46";
          slider.dispatchEvent(new Event("input", { bubbles: true }));
          slider.dispatchEvent(new Event("change", { bubbles: true }));
        }
        try {
          const style = window.paint.view.style;
          style.tool = "watercolor";
          style.color = "#b33a2b";
          style.size = 46;
          style.opacity = 0.85;
        } catch (error) {
          // The dock click above already selects watercolour.
        }
      });
      await settle(page, 120);
      const box = await page.locator("#paper").boundingBox();
      if (!box) throw new Error("no paper canvas");
      const steps = 18;
      const point = (u) => {
        // A loose S-curve across the lower-left of the sheet.
        const x = box.x + box.width * (0.16 + 0.5 * u);
        const y = box.y + box.height * (0.68 - 0.2 * Math.sin(u * Math.PI * 1.35));
        return { x, y };
      };
      const names = [];
      const first = point(0);
      await page.mouse.move(first.x, first.y);
      await page.mouse.down();
      for (let i = 1; i <= steps; i += 1) {
        const p = point(i / steps);
        await page.mouse.move(p.x, p.y, { steps: 3 });
        if (i === 3 || i === 6 || i === 9 || i === 12 || i === 14 || i === 16 || i === 18) {
          await settle(page, 30);
          names.push(await shot(page, `water-${String(names.length + 1).padStart(2, "0")}.jpg`));
        }
      }
      await page.mouse.up();
      await settle(page, 200);
      manifest.sequences.watercolor = names;
      manifest.stills.paintFinal = await shot(page, "paint-final.jpg");
    } catch (error) {
      warn(`watercolour capture: ${error.message}`);
    }

    /* ------------------------------------------------- agent stroke */
    try {
      await page.evaluate(() => document.getElementById("btn-ai")?.click());
      await page.waitForFunction(
        () => document.getElementById("sheet-ai")?.getAttribute("aria-hidden") === "false",
        null,
        { timeout: 5000 },
      );
      await page.evaluate(() => document.querySelector('#ai-tabs [data-tab="agent"]')?.click());
      await settle(page, 200);
      manifest.stills.agentPanel = await shot(page, "agent-panel.jpg");

      const agentResult = await page.evaluate(() => {
        try {
          window.paintAgent.createLayer({ name: "Agent arc", owner: "ai" });
          window.paintAgent.stroke({
            points: [
              [96, 300],
              [140, 232],
              [204, 214],
              [262, 258],
              [294, 342],
              [300, 430],
            ],
            color: "#4a6fa5",
            width: 16,
            tool: "pen",
            pressure: 1,
          });
          return "ok";
        } catch (error) {
          return error.message;
        }
      });
      if (agentResult !== "ok") warn(`agent stroke: ${agentResult}`);
      await settle(page, 220);
      manifest.stills.agentLog = await shot(page, "agent-log.jpg");

      await page.evaluate(() => document.querySelector("#sheet-ai [data-close]")?.click());
      await page.waitForFunction(
        () => document.getElementById("sheet-ai")?.getAttribute("aria-hidden") === "true",
        null,
        { timeout: 5000 },
      );
      await settle(page, 180);
      manifest.stills.agentArc = await shot(page, "agent-arc.jpg");

      await page.evaluate(() => window.paintAgent.undo());
      await settle(page, 180);
      manifest.stills.agentUndone = await shot(page, "agent-undone.jpg");
      await page.evaluate(() => window.paintAgent.redo());
      await settle(page, 180);
    } catch (error) {
      warn(`agent capture: ${error.message}`);
    }

    /* ------------------------------------------- Screens and Present */
    try {
      await page.evaluate(() => {
        const btn =
          document.querySelector('#pane-paint .mode-switch [data-mode="builder"]') ||
          document.querySelector('#pane-paint [data-mode="builder"]');
        btn?.click();
      });
      await page.waitForFunction(() => document.body.dataset.mode === "builder", null, {
        timeout: 5000,
      });
      await settle(page, 420);
      manifest.stills.screensPage = await shot(page, "screens-page.jpg");

      // Drag a node until it lines up with another node's edge and take the
      // shot while the smart guides are showing, before releasing the mouse.
      const nodes = await page.evaluate(() =>
        [...document.querySelectorAll("#builder-board [data-node-id]")]
          .map((node) => {
            const r = node.getBoundingClientRect();
            return { id: node.dataset.nodeId, x: r.x, y: r.y, w: r.width, h: r.height };
          })
          .filter(
            (n) =>
              n.w >= 24 &&
              n.h >= 14 &&
              n.x > 60 &&
              n.y > 60 &&
              n.x + n.w < window.innerWidth - 120 &&
              n.y + n.h < window.innerHeight - 120,
          ),
      );
      let guideDone = false;
      for (const cand of nodes.slice(0, 5)) {
        if (guideDone) break;
        const other = nodes.find(
          (n) => n.id !== cand.id && (Math.abs(n.x - cand.x) > 8 || Math.abs(n.y - cand.y) > 8),
        );
        const cx = cand.x + cand.w / 2;
        const cy = cand.y + cand.h / 2;
        let tx = cx;
        let ty = cy + 24;
        if (other) {
          const dx = other.x + other.w / 2 - cx;
          const dy = other.y - cand.y;
          if (Math.abs(dx) > 6 && Math.abs(dx) < 220) {
            tx = cx + dx;
            ty = cy + (Math.abs(dy) > 40 ? Math.sign(dy) * 22 : 22);
          }
        }
        if (tx < 80 || tx > 1440 - 400) continue;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(tx, ty, { steps: 14 });
        await settle(page, 110);
        const now = await page.evaluate((id) => {
          const el = document.querySelector(`#builder-board [data-node-id="${id}"]`);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y };
        }, cand.id);
        if (now && (Math.abs(now.x - cand.x) > 3 || Math.abs(now.y - cand.y) > 3)) {
          manifest.stills.screensGuide = await shot(page, "screens-guide.jpg");
          guideDone = true;
        }
        await page.mouse.up();
        await settle(page, 120);
      }
      if (!guideDone) {
        warn("no draggable node found in Screens");
        manifest.stills.screensGuide = manifest.stills.screensPage;
      }

      // Change the accent token; the screen repaints live.
      await page.evaluate(() => {
        try {
          window.uiAgent.token({ group: "color", name: "accent", value: "#2f6f5e" });
        } catch (error) {
          // Leave the document as it is if the token is not there.
        }
      });
      await settle(page, 220);
      manifest.stills.screensToken = await shot(page, "screens-token.jpg");

      // Layers sheet.
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll("#node-row button")].find((b) =>
          /layers/i.test(b.textContent || ""),
        );
        btn?.click();
      });
      await page.waitForFunction(
        () => document.getElementById("sheet-layers")?.getAttribute("aria-hidden") === "false",
        null,
        { timeout: 4000 },
      );
      await settle(page, 220);
      manifest.stills.layersSheet = await shot(page, "layers-sheet.jpg");
      await page.evaluate(() => document.querySelector("#sheet-layers [data-close]")?.click());
      await page.waitForTimeout(250);

      // Export sheet.
      await page.evaluate(() => document.getElementById("ui-btn-export")?.click());
      await page.waitForFunction(
        () => document.getElementById("sheet-ui-export")?.getAttribute("aria-hidden") === "false",
        null,
        { timeout: 4000 },
      );
      await settle(page, 220);
      manifest.stills.exportSheet = await shot(page, "export-sheet.jpg");
      await page.evaluate(() => document.querySelector("#sheet-ui-export [data-close]")?.click());
      await page.waitForTimeout(250);

      // Presentation mode.
      await page.evaluate(() => document.getElementById("ui-btn-present")?.click());
      await page.waitForSelector("#presentation:not([hidden])", { timeout: 4000 });
      await settle(page, 300);
      manifest.stills.presentation = await shot(page, "presentation.jpg");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    } catch (error) {
      warn(`Screens capture: ${error.message}`);
    }

    if (pageErrors.length) {
      warn(`page errors: ${pageErrors.slice(0, 4).join(" | ")}`);
    }
  } finally {
    await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }

  const stillCount = Object.keys(manifest.stills).length;
  console.log(
    `capture: ${stillCount} stills, ${manifest.sequences.paintDemo?.length || 0} demo frames, ` +
      `${manifest.sequences.watercolor?.length || 0} watercolour frames, ${manifest.warnings.length} warnings`,
  );
}

main().catch((error) => {
  console.error(`capture failed: ${error.stack || error.message}`);
  process.exit(1);
});
