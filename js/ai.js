// Paint — the Ask AI panel.
//
// A prompt goes out to a picture model with the person's own key, which stays in
// this browser and is never sent anywhere except that provider. The answer comes
// back as a PNG and is placed on an AI raster layer, so it can be moved, hidden,
// locked and undone like everything else.

// `browser: false` means the provider refuses requests from a web page (no CORS
// headers), so the panel disables it rather than letting a key be pasted into a
// dead end. The first entry is the default, so it is one that can answer.
export const PROVIDERS = [
  {
    id: "google",
    name: "Google",
    model: "gemini-2.5-flash-image",
    keyUrl: "https://aistudio.google.com/apikey",
    note: "Gemini's image model, quick at a sketch.",
    browser: true,
  },
  {
    id: "openai",
    name: "OpenAI",
    model: "gpt-image-1",
    keyUrl: "https://platform.openai.com/api-keys",
    note: "gpt-image-1 draws 1024 × 1536 for a portrait page.",
    browser: false,
  },
  {
    id: "stability",
    name: "Stability AI",
    model: "stable-image-core",
    keyUrl: "https://platform.stability.ai/account/keys",
    note: "Stable Image Core, 3:4.",
    browser: false,
  },
];

const KEY_PREFIX = "paint.key.";

export function providerById(id) {
  return PROVIDERS.find((provider) => provider.id === id) || PROVIDERS[0];
}

export function loadKey(providerId) {
  try {
    return localStorage.getItem(KEY_PREFIX + providerId) || "";
  } catch (error) {
    return "";
  }
}

export function saveKey(providerId, key) {
  try {
    if (key) localStorage.setItem(KEY_PREFIX + providerId, key);
    else localStorage.removeItem(KEY_PREFIX + providerId);
  } catch (error) {
    // Private browsing can refuse storage; the key simply will not persist.
  }
}

/** How many provider keys are stored under the key prefix. */
export function storedKeyCount() {
  try {
    let count = 0;
    for (let index = 0; index < localStorage.length; index += 1) {
      const name = localStorage.key(index);
      if (name && name.startsWith(KEY_PREFIX)) count += 1;
    }
    return count;
  } catch (error) {
    return 0;
  }
}

/**
 * Remove every provider key from localStorage. Only keys under the prefix go:
 * the page, its undo stack and the rest of this browser's storage are untouched.
 * Returns how many keys were removed.
 */
export function clearAllKeys() {
  try {
    const names = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const name = localStorage.key(index);
      if (name && name.startsWith(KEY_PREFIX)) names.push(name);
    }
    for (const name of names) localStorage.removeItem(name);
    return names.length;
  } catch (error) {
    return 0;
  }
}

function messageOf(json) {
  if (!json) return "";
  if (typeof json.error === "string") return json.error;
  if (json.error && typeof json.error.message === "string") return json.error.message;
  if (typeof json.message === "string") return json.message;
  return "";
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That picture could not be read."));
    reader.readAsDataURL(blob);
  });
}

async function openai({ key, prompt }) {
  const response = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: "gpt-image-1",
      prompt,
      n: 1,
      size: "1024x1536",
    }),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(messageOf(json) || `OpenAI answered ${response.status}.`);
  }
  const base64 = json && json.data && json.data[0] ? json.data[0].b64_json : null;
  if (!base64) throw new Error("OpenAI sent no picture back.");
  return `data:image/png;base64,${base64}`;
}

async function google({ key, prompt }) {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
      }),
    },
  );
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(messageOf(json) || `Google answered ${response.status}.`);
  }
  const parts =
    (json && json.candidates && json.candidates[0] && json.candidates[0].content
      ? json.candidates[0].content.parts
      : null) || [];
  const inline = parts.find((part) => part.inlineData || part.inline_data);
  const data = inline && (inline.inlineData ? inline.inlineData.data : inline.inline_data.data);
  const mime =
    (inline && (inline.inlineData ? inline.inlineData.mimeType : inline.inline_data.mime_type)) || "image/png";
  if (!data) throw new Error("Google sent no picture back (the prompt may have been refused).");
  return `data:${mime};base64,${data}`;
}

async function stability({ key, prompt }) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("output_format", "png");
  form.append("aspect_ratio", "3:4");
  const response = await fetch("https://api.stability.ai/v2beta/stable-image/generate/core", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      accept: "image/*",
    },
    body: form,
  });
  if (!response.ok) {
    const json = await response.json().catch(() => null);
    throw new Error(messageOf(json) || `Stability answered ${response.status}.`);
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error("Stability sent no picture back.");
  return blobToDataUrl(blob);
}

const CALLS = { openai, google, stability };

/**
 * Ask the provider for one picture.
 * Resolves { png, model }; throws an Error with something worth reading.
 */
export async function generateImage({ provider: providerId, key, prompt }) {
  const provider = providerById(providerId);
  if (!key || !key.trim()) {
    throw new Error(`Add your ${provider.name} API key first — it is kept in this browser.`);
  }
  if (!prompt || !prompt.trim()) {
    throw new Error("Describe the picture first.");
  }
  const call = CALLS[provider.id];
  if (!call) throw new Error(`No picture model is connected for ${provider.name}.`);
  if (provider.browser === false) {
    throw new Error(
      `${provider.name} does not accept requests from a web page, so it cannot paint here. Use Google, or paint from the Agent channel.`,
    );
  }
  try {
    const png = await call({ key: key.trim(), prompt: prompt.trim() });
    return { png, model: provider.model, provider: provider.id };
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        `${provider.name} could not be reached from this browser. Check the key, and that ${provider.name} allows requests from a web page (CORS).`,
      );
    }
    throw error;
  }
}
