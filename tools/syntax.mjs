// Paint — parse every module the site loads.
//
// A module with a syntax error is not a module: the browser refuses it, the
// import that names it fails, and the whole app is a blank page or a stale one.
// tests.html would have caught this only if it ran, and it cannot run if one of
// its imports is broken — so this check comes first and depends on nothing.
//
// Uses Node's own parser through `node --check`, which reads ES modules.

import { readdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

async function filesIn(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      found.push(...(await filesIn(full)));
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      found.push(full);
    }
  }
  return found;
}

export async function checkSyntax(root) {
  const site = await filesIn(path.join(root, "js"));
  const tools = await filesIn(path.join(root, "tools"));
  let server = [];
  try {
    server = await filesIn(path.join(root, "server"));
  } catch (error) {
    server = [];
  }
  const files = [...site, ...tools, ...server];
  const failures = [];
  for (const file of files) {
    try {
      const info = await stat(file);
      if (info.size === 0) throw new Error("the file is empty");
      // package.json says "type": "module", so --check parses these as ES
      // modules, exactly as a browser does.
      await run(process.execPath, ["--check", file]);
    } catch (error) {
      const message = String(error.stderr || error.message || "").trim().split("\n").join(" ").slice(0, 300);
      failures.push(`${path.relative(root, file)}: ${message}`);
    }
  }
  return { checked: files.length, failures };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await checkSyntax(process.cwd());
  for (const failure of result.failures) console.log(`FAIL  ${failure}`);
  console.log(
    result.failures.length
      ? `${result.failures.length} of ${result.checked} modules do not parse.`
      : `All ${result.checked} modules parse.`,
  );
  process.exitCode = result.failures.length ? 1 : 0;
}
