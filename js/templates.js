// Paint — the start-screen page templates.
//
// A template is not a picture: it creates a real page document. Its size comes
// from the Screens builder's device presets or the studio's paper sizes, and
// the page is linked so Paint and Screens start at the same pixel size.

import { createPageDocument } from "./page.js";
import { SCREEN_DEVICES, createUiDocument, starterDesktopScreen } from "./ui-model.js";

export const PAGE_TEMPLATES = [
  {
    id: "blank",
    name: "Blank paper",
    width: 1500,
    height: 2000,
    starter: false,
  },
  {
    id: "phone",
    name: "Phone screen",
    width: SCREEN_DEVICES.phone.width,
    height: SCREEN_DEVICES.phone.height,
    starter: false,
  },
  {
    id: "desktop",
    name: "Desktop page",
    width: SCREEN_DEVICES.desktop.width,
    height: SCREEN_DEVICES.desktop.height,
    starter: false,
  },
  {
    id: "poster",
    name: "Poster",
    width: 1200,
    height: 1800,
    starter: false,
  },
  {
    id: "sketchbook",
    name: "Sketchbook",
    width: 1600,
    height: 1600,
    starter: false,
  },
];

export const DESIGN_TEMPLATES = [
  {
    id: "welcome-screen",
    kind: "design",
    name: "Welcome screen",
    width: SCREEN_DEVICES.phone.width,
    height: SCREEN_DEVICES.phone.height,
    preview: "phone",
    design: "welcome",
    starter: true,
  },
  {
    id: "desktop-landing",
    kind: "design",
    name: "Desktop landing",
    width: SCREEN_DEVICES.desktop.width,
    height: SCREEN_DEVICES.desktop.height,
    preview: "desktop",
    design: "desktop",
    starter: false,
  },
];

export function templateById(id) {
  return PAGE_TEMPLATES.find((template) => template.id === id) || DESIGN_TEMPLATES.find((template) => template.id === id) || null;
}

export function designTemplateById(id) {
  return DESIGN_TEMPLATES.find((template) => template.id === id) || null;
}

export function createPageFromTemplate(template) {
  const found = typeof template === "string" ? templateById(template) : template;
  if (!found) throw new Error("That template does not exist.");
  if (found.design === "desktop") {
    const uiDoc = createUiDocument({ name: found.name, screens: [starterDesktopScreen()] });
    return createPageDocument({
      name: found.name,
      width: found.width,
      height: found.height,
      starter: false,
      uiDoc,
    });
  }
  return createPageDocument({
    name: found.name,
    width: found.width,
    height: found.height,
    starter: found.starter === true,
  });
}
