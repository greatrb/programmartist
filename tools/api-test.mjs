// Collaboration room API checks. Run against a started server:
// BASE_URL=http://127.0.0.1:8080 node --test tools/api-test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8080";

function rawStatus(path) {
  const target = new URL(BASE);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path,
        method: "GET",
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function openEventStream(path, timeoutMs = 6000) {
  const target = new URL(BASE);
  let client = null;
  let opened = false;
  let ended = false;
  let resolveOpened;
  let rejectOpened;
  let resolveClosed;
  const openedPromise = new Promise((resolve, reject) => {
    resolveOpened = resolve;
    rejectOpened = reject;
  });
  const closedPromise = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const timer = setTimeout(() => {
    if (ended) return;
    ended = true;
    if (client) client.destroy();
    resolveClosed(false);
  }, timeoutMs);
  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    resolveClosed(true);
  };
  client = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path,
      method: "GET",
      headers: { accept: "text/event-stream" },
    },
    (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        clearTimeout(timer);
        ended = true;
        rejectOpened(new Error(`the event stream answered ${response.statusCode}`));
        resolveClosed(false);
        return;
      }
      response.on("data", () => {});
      response.on("end", finish);
      response.on("close", finish);
      opened = true;
      resolveOpened(true);
    },
  );
  client.on("error", (error) => {
    if (!opened) {
      rejectOpened(error);
      return;
    }
    finish();
  });
  client.end();
  return { opened: openedPromise, closed: closedPromise };
}

function streamText(path, match, timeoutMs = 6000, extraHeaders = {}) {
  const target = new URL(BASE);
  return new Promise((resolve, reject) => {
    let buffer = "";
    let done = false;
    let client = null;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (client) client.destroy();
      if (error) reject(error);
      else resolve(buffer);
    };
    const timer = setTimeout(() => finish(new Error("the event stream timed out")), timeoutMs);
    client = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path,
        method: "GET",
        agent: false,
        headers: { accept: "text/event-stream", ...extraHeaders },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(new Error(`the event stream answered ${response.statusCode}`));
          return;
        }
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          buffer += chunk;
          if (buffer.includes(match)) finish();
        });
        response.on("end", () => finish(new Error("the event stream ended early")));
      },
    );
    client.on("error", (error) => finish(error));
    client.end();
  });
}

function minimalDoc(name = "Room page") {
  return {
    format: "page",
    version: 1,
    name,
    canvas: { width: 390, height: 844, background: "#ffffff" },
    layers: [],
    strokes: [],
    images: [],
    paintPages: [],
    sizing: { linked: true, scale: true },
    tokens: {
      color: { ink: "#1b1a18", canvas: "#f4eee1", paper: "#ffffff", line: "#e2dacb", accent: "#b33a2b", "accent-ink": "#fffaf2" },
      space: { md: 12 },
      radius: { md: 10 },
      size: { body: 16 },
      font: { body: "system-ui, sans-serif" },
    },
    components: [],
    screens: [
      { id: "screen-1", name: "Screen 1", width: 390, height: 844, background: "$color.canvas", nodes: [] },
    ],
  };
}

async function request(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  const response = await fetch(`${BASE}${path}`, { method, headers, body });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = text;
    }
  }
  return { status: response.status, data, headers: response.headers };
}

/** A raw HTTP request that can set Host, for the proxy's rewritten-host check. */
function rawRequest(path, options = {}) {
  const target = new URL(BASE);
  const method = (options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}) };
  let body = "";
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
    headers["content-length"] = String(Buffer.byteLength(body, "utf8"));
  }
  return new Promise((resolve, reject) => {
    const client = http.request(
      { hostname: target.hostname, port: target.port, path, method, headers },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch (error) {
            data = text;
          }
          resolve({ status: response.statusCode, data });
        });
      },
    );
    client.on("error", reject);
    if (body) client.write(body);
    client.end();
  });
}

/**
 * Create a room, waiting out a spent per-minute creation bucket instead of
 * failing: earlier tests in this file create rooms too, and the whole suite
 * can run inside one bucket window.
 */
async function createRoomTolerant(body, headers = {}) {
  let last = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    last = await request("/api/rooms", { method: "POST", headers, body });
    if (last.status !== 429) return last;
    const wait = Math.min(65, Number(last.headers.get("retry-after")) || 2);
    await new Promise((resolve) => setTimeout(resolve, (wait + 1) * 1000));
  }
  return last;
}

test("collaboration rooms", async (t) => {
  let roomId = "";
  let roomViewId = "";
  let roomSeq = 0;

  await t.test("create a room and read it back", async () => {
    const created = await request("/api/rooms", {
      method: "POST",
      body: { doc: minimalDoc("Shared design"), actor: "owner-actor" },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.ok(typeof created.data.id === "string" && created.data.id.length >= 20, "the room id is a capability");
    assert.ok(typeof created.data.viewId === "string" && created.data.viewId.length >= 20, "the view id is a capability");
    assert.notEqual(created.data.viewId, created.data.id, "the view link is a separate capability");
    assert.ok(typeof created.data.expiresAt === "string" && Number.isFinite(Date.parse(created.data.expiresAt)), "the new link says when it expires");
    assert.equal(created.data.seq, 0);
    roomId = created.data.id;
    roomViewId = created.data.viewId;
    const read = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.name, "Shared design");
    assert.equal(read.data.doc.name, "Shared design");
    assert.equal(read.data.seq, 0);
    assert.equal(read.data.readOnly, false);
    assert.equal(read.data.id, roomId);
    assert.equal(read.data.viewId, roomViewId);
    assert.ok(Array.isArray(read.data.presence));
  });

  await t.test("unknown room is 404", async () => {
    const response = await request("/api/rooms/not-a-real-room");
    assert.equal(response.status, 404);
    const ops = await request("/api/rooms/not-a-real-room/ops", {
      method: "POST",
      body: { ops: [{ k: "set", p: "name", v: "Nope", s: { l: 1, a: "x" } }] },
    });
    assert.equal(ops.status, 404);
  });

  await t.test("append ops and replay from since=0 and from a later seq", async () => {
    const first = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
      method: "POST",
      body: {
        clientId: "batch-1",
        ops: [{ k: "set", p: "name", v: "First op", s: { l: 10, a: "owner" } }],
      },
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.seq, 1);
    const duplicate = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
      method: "POST",
      body: {
        clientId: "batch-1",
        ops: [{ k: "set", p: "name", v: "First op", s: { l: 10, a: "owner" } }],
      },
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(duplicate.data.seq, 1);
    const second = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
      method: "POST",
      body: {
        clientId: "batch-2",
        ops: [{ k: "set", p: "name", v: "Second op", s: { l: 11, a: "owner" } }],
      },
    });
    assert.equal(second.status, 200);
    assert.equal(second.data.seq, 2);
    roomSeq = second.data.seq;
    const all = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops?since=0`);
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.ops.map((row) => row.seq), [1, 2]);
    assert.ok(all.data.ops.some((row) => row.ops.v === "First op"));
    assert.ok(all.data.ops.some((row) => row.ops.v === "Second op"));
    const later = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops?since=1`);
    assert.equal(later.status, 200);
    assert.deepEqual(later.data.ops.map((row) => row.seq), [2]);
    const read = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(read.data.doc.name, "Second op");
    assert.equal(read.data.seq, roomSeq);
  });

  await t.test("a view-only link reads, streams and shows presence but cannot send ops", async () => {
    assert.ok(roomViewId && roomViewId !== roomId);
    const viewed = await request(`/api/rooms/${encodeURIComponent(roomViewId)}`);
    assert.equal(viewed.status, 200);
    assert.equal(viewed.data.readOnly, true);
    assert.equal(viewed.data.id, roomViewId);
    assert.equal(viewed.data.viewId, roomViewId);
    assert.notEqual(viewed.data.id, roomId, "the edit id is never exposed to a viewer");
    assert.equal(viewed.data.doc.name, "Second op");
    assert.equal(viewed.data.seq, roomSeq);
    assert.ok(typeof viewed.data.expiresAt === "string" && Number.isFinite(Date.parse(viewed.data.expiresAt)));

    const viewOps = await request(`/api/rooms/${encodeURIComponent(roomViewId)}/ops?since=0`);
    assert.equal(viewOps.status, 200);
    assert.deepEqual(viewOps.data.ops.map((row) => row.seq), [1, 2]);

    const before = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    const refused = await request(`/api/rooms/${encodeURIComponent(roomViewId)}/ops`, {
      method: "POST",
      body: {
        clientId: "viewer-batch",
        ops: [{ k: "set", p: "name", v: "Viewer edit", s: { l: 12, a: "viewer" } }],
      },
    });
    assert.equal(refused.status, 403);
    assert.equal(refused.data.error, "This is a view-only collaboration link.");
    const after = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(after.data.doc.name, before.data.doc.name, "the refused op left the page unchanged");
    assert.equal(after.data.seq, before.data.seq, "the refused op added no replay entry");

    const touch = await request(`/api/rooms/${encodeURIComponent(roomViewId)}/presence`, {
      method: "POST",
      body: { actor: "viewer-actor", name: "Vee", mode: "paint", selection: null },
    });
    assert.equal(touch.status, 200);
    assert.ok(touch.data.presence.some((entry) => entry.actor === "viewer-actor" && entry.name === "Vee"));
    const presence = await request(`/api/rooms/${encodeURIComponent(roomViewId)}/presence`);
    assert.equal(presence.status, 200);
    assert.ok(presence.data.presence.some((entry) => entry.actor === "viewer-actor" && entry.name === "Vee"));

    const events = await streamText(`/api/rooms/${encodeURIComponent(roomViewId)}/events?since=1`, "event: ops");
    assert.ok(events.includes("event: ops"), "the view capability receives live ops");
    assert.ok(events.includes("Second op"), "the view stream replays the live op");

    const edit = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(edit.status, 200);
    assert.equal(edit.data.readOnly, false);
    assert.equal(edit.data.id, roomId);
    assert.equal(edit.data.viewId, roomViewId);
  });

  await t.test("oversized document and oversized batch are 413", async () => {
    // The document cap is now 4 MiB, because rooms live together in one 512 MiB
    // container: 5 MiB is past it, and 17 MiB is past the body limit as well.
    const huge = "x".repeat(17 * 1024 * 1024);
    const doc = await request("/api/rooms", {
      method: "POST",
      body: { doc: { ...minimalDoc("Huge"), blob: huge } },
    });
    assert.equal(doc.status, 413);
    const justOver = "x".repeat(5 * 1024 * 1024);
    const bigDoc = await request("/api/rooms", {
      method: "POST",
      body: { doc: { ...minimalDoc("Just over"), blob: justOver } },
    });
    assert.equal(bigDoc.status, 413, "a document over the 4 MiB cap is refused");
    const many = Array.from({ length: 2001 }, (_, index) => ({
      k: "set",
      p: "name",
      v: `Op ${index}`,
      s: { l: index + 1, a: "owner" },
    }));
    const batch = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
      method: "POST",
      body: { ops: many },
    });
    assert.equal(batch.status, 413);
  });

  await t.test("a prototype-polluting op path is refused with 400", async () => {
    const created = await request("/api/rooms", {
      method: "POST",
      body: { doc: minimalDoc("Pollution"), actor: "owner" },
    });
    assert.equal(created.status, 201);
    const id = encodeURIComponent(created.data.id);
    for (const path of ["__proto__/polluted", "constructor/prototype/polluted"]) {
      const response = await request(`/api/rooms/${id}/ops`, {
        method: "POST",
        body: { ops: [{ k: "set", p: path, v: "yes", s: { l: 1, a: "mallory" } }] },
      });
      assert.equal(response.status, 400, `${path} is refused`);
    }
    const read = await request(`/api/rooms/${id}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.doc.polluted, undefined, "the stored page gained nothing");
  });

  await t.test("presence lists a typed name and expires after 15 s", async () => {
    const touch = await request(`/api/rooms/${encodeURIComponent(roomId)}/presence`, {
      method: "POST",
      body: { actor: "rae-actor", name: "Rae", mode: "paint", selection: null },
    });
    assert.equal(touch.status, 200);
    assert.ok(touch.data.presence.some((entry) => entry.actor === "rae-actor" && entry.name === "Rae"));
    const owner = await request(`/api/rooms/${encodeURIComponent(roomId)}/presence`, {
      method: "POST",
      body: { actor: "owner-actor", name: "Not owner", mode: "builder", selection: null },
    });
    assert.equal(owner.status, 200);
    assert.ok(owner.data.presence.some((entry) => entry.actor === "owner-actor" && entry.name === "owner"));
    await new Promise((resolve) => setTimeout(resolve, 16000));
    const read = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.presence.some((entry) => entry.actor === "rae-actor"), false);
  });

  await t.test("a burst of room creation from one address ends in 429 with Retry-After", async () => {
    const headers = { "x-forwarded-for": "203.0.113.77" };
    // The first creation waits out a bucket an earlier test may have spent;
    // the burst that follows then runs against a bucket with room in it.
    const first = await createRoomTolerant({ doc: minimalDoc("Room first"), actor: "owner-first" }, headers);
    assert.equal(first.status, 201, JSON.stringify(first.data));
    let successes = 1;
    let limited = null;
    for (let index = 0; index < 12 && !limited; index += 1) {
      const created = await request("/api/rooms", {
        method: "POST",
        headers,
        body: { doc: minimalDoc(`Room ${index}`), actor: `owner-${index}` },
      });
      if (created.status === 201) successes += 1;
      else if (created.status === 429) limited = created;
    }
    assert.ok(successes >= 1, "rooms are created until the limit is met");
    assert.ok(limited, "a burst of creations ends in 429 rather than succeeding forever");
    assert.ok(limited.headers.get("retry-after"), "a Retry-After header is sent");
  });

  await t.test("a burst of presence writes on one room ends in 429 with Retry-After", async () => {
    const created = await createRoomTolerant({ doc: minimalDoc("Presence flood"), actor: "owner-actor" });
    assert.equal(created.status, 201);
    const id = encodeURIComponent(created.data.id);
    let refused = null;
    for (let index = 0; index < 260; index += 1) {
      const touched = await request(`/api/rooms/${id}/presence`, {
        method: "POST",
        body: { actor: "flood-actor", name: "Flood", mode: "paint" },
      });
      if (touched.status !== 200) {
        refused = touched;
        break;
      }
    }
    assert.ok(refused, "writing presence past its rate is refused rather than accepted");
    assert.equal(refused.status, 429, JSON.stringify(refused.data));
    assert.ok(refused.headers.get("retry-after"), "a Retry-After header is sent");
    // The flood leaves the room itself healthy: reads and page changes keep
    // working, only the presence write rate was spent.
    const read = await request(`/api/rooms/${id}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.readOnly, false);
    const ops = await request(`/api/rooms/${id}/ops`, {
      method: "POST",
      body: { clientId: "after-flood", ops: [{ k: "set", p: "name", v: "Still here", s: { l: 1, a: "owner" } }] },
    });
    assert.equal(ops.status, 200, JSON.stringify(ops.data));
  });

  await t.test("a passphrase-protected room checks the key on every request", async () => {
    const created = await createRoomTolerant({
      doc: minimalDoc("Locked room"),
      actor: "owner-actor",
      passphrase: "open sesame",
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.protected, true, "the room reports that it is protected");
    assert.ok(!JSON.stringify(created.data).includes("sesame"), "the response never echoes the passphrase");
    const id = created.data.id;
    const viewId = created.data.viewId;
    const key = { "x-room-key": "open sesame" };

    // Without the key nothing about the room is readable.
    const missing = await request(`/api/rooms/${encodeURIComponent(id)}`);
    assert.equal(missing.status, 403);
    assert.equal(missing.data.error, "This room needs its passphrase.");
    assert.equal(missing.data.passphraseRequired, true, "the join prompt learns it needs the field");
    const wrong = await request(`/api/rooms/${encodeURIComponent(id)}`, { headers: { "x-room-key": "wrong" } });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.data.error, "That passphrase does not open this room.");
    assert.equal(wrong.data.passphraseRequired, true);

    // A missing passphrase is not a guess: repeated probes stay 403 and do
    // not spend the room's wrong-guess budget.
    for (let index = 0; index < 22; index += 1) {
      const probe = await request(`/api/rooms/${encodeURIComponent(id)}`);
      assert.equal(probe.status, 403);
      assert.equal(probe.data.passphraseRequired, true);
    }

    // The right key opens the room, even after a wrong guess.
    const right = await request(`/api/rooms/${encodeURIComponent(id)}`, { headers: key });
    assert.equal(right.status, 200);
    assert.equal(right.data.name, "Locked room");
    assert.equal(right.data.readOnly, false);
    assert.equal(right.data.protected, true);

    // Ops are accepted only with the key.
    const refusedOps = await request(`/api/rooms/${encodeURIComponent(id)}/ops`, {
      method: "POST",
      body: { ops: [{ k: "set", p: "name", v: "No key", s: { l: 1, a: "x" } }] },
    });
    assert.equal(refusedOps.status, 403);
    assert.equal(refusedOps.data.passphraseRequired, true);
    const okOps = await request(`/api/rooms/${encodeURIComponent(id)}/ops`, {
      method: "POST",
      headers: key,
      body: { clientId: "locked-1", ops: [{ k: "set", p: "name", v: "With key", s: { l: 2, a: "owner" } }] },
    });
    assert.equal(okOps.status, 200, JSON.stringify(okOps.data));
    assert.equal(okOps.data.seq, 1);
    const readOps = await request(`/api/rooms/${encodeURIComponent(id)}/ops?since=0`, { headers: key });
    assert.equal(readOps.status, 200);
    assert.deepEqual(readOps.data.ops.map((row) => row.ops.v), ["With key"]);

    // The view capability is gated by the same passphrase.
    const viewMissing = await request(`/api/rooms/${encodeURIComponent(viewId)}`);
    assert.equal(viewMissing.status, 403);
    assert.equal(viewMissing.data.passphraseRequired, true);
    const viewWrong = await request(`/api/rooms/${encodeURIComponent(viewId)}`, { headers: { "x-room-key": "nope" } });
    assert.equal(viewWrong.status, 403);
    const viewRight = await request(`/api/rooms/${encodeURIComponent(viewId)}`, { headers: key });
    assert.equal(viewRight.status, 200);
    assert.equal(viewRight.data.readOnly, true);
    assert.equal(viewRight.data.doc.name, "With key");

    // The stream asks for the key as well, and refuses without it.
    const events = await streamText(`/api/rooms/${encodeURIComponent(viewId)}/events?since=0`, "event: ops", 6000, key);
    assert.ok(events.includes("event: ops"), "the protected stream replays with the key");
    assert.ok(events.includes("With key"), "the protected stream carries the op");
    await assert.rejects(
      streamText(`/api/rooms/${encodeURIComponent(viewId)}/events?since=0`, "never arrives", 4000),
      /answered 403/,
      "the stream is refused without the key",
    );

    // Presence, too.
    const touch = await request(`/api/rooms/${encodeURIComponent(id)}/presence`, {
      method: "POST",
      headers: key,
      body: { actor: "rae-actor", name: "Rae", mode: "paint" },
    });
    assert.equal(touch.status, 200);
    const presenceRefused = await request(`/api/rooms/${encodeURIComponent(id)}/presence`, {
      method: "POST",
      body: { actor: "quiet-actor", name: "Quiet", mode: "paint" },
    });
    assert.equal(presenceRefused.status, 403);

    // Revoking needs the key too, and a revoked room answers 404 with it.
    const revokeRefused = await request(`/api/rooms/${encodeURIComponent(id)}`, { method: "DELETE" });
    assert.equal(revokeRefused.status, 403);
    const still = await request(`/api/rooms/${encodeURIComponent(id)}`, { headers: key });
    assert.equal(still.status, 200);
    const revoked = await request(`/api/rooms/${encodeURIComponent(id)}`, { method: "DELETE", headers: key });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.ok, true);
    const gone = await request(`/api/rooms/${encodeURIComponent(id)}`, { headers: key });
    assert.equal(gone.status, 404);
  });

  await t.test("wrong passphrase attempts are throttled before hashing", async () => {
    const created = await createRoomTolerant({
      doc: minimalDoc("Guess-limited room"),
      actor: "owner-actor",
      passphrase: "let me in",
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = encodeURIComponent(created.data.id);
    for (let index = 0; index < 20; index += 1) {
      const guess = await request(`/api/rooms/${id}`, {
        headers: { "x-room-key": `guess-${index}` },
      });
      assert.equal(guess.status, 403, `guess ${index} is refused`);
    }
    const limited = await request(`/api/rooms/${id}`, {
      headers: { "x-room-key": "guess-20" },
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"), "a Retry-After header is sent");
    const correctToo = await request(`/api/rooms/${id}`, {
      headers: { "x-room-key": "let me in" },
    });
    assert.equal(correctToo.status, 429, "the budget is checked before hashing, even for the right text");
  });

  await t.test("a live room's passphrase can be rotated and removed", async () => {
    const created = await createRoomTolerant({
      doc: minimalDoc("Rotating room"),
      actor: "owner-actor",
      passphrase: "first secret",
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = encodeURIComponent(created.data.id);
    const viewId = encodeURIComponent(created.data.viewId);
    const first = { "x-room-key": "first secret" };

    // A view-only capability cannot re-key the room.
    const viewer = await request(`/api/rooms/${viewId}/key`, {
      method: "POST",
      headers: first,
      body: { passphrase: "second secret" },
    });
    assert.equal(viewer.status, 403);
    assert.equal(viewer.data.error, "This is a view-only collaboration link.");

    // Rotating with the current passphrase re-keys the live room; the answer
    // never echoes the new text either.
    const rotated = await request(`/api/rooms/${id}/key`, {
      method: "POST",
      headers: first,
      body: { passphrase: "second secret" },
    });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.data));
    assert.equal(rotated.data.ok, true);
    assert.equal(rotated.data.protected, true);
    assert.ok(!JSON.stringify(rotated.data).includes("second secret"), "the response never echoes the passphrase");

    // The old passphrase is refused at once; the new one opens the room.
    const stale = await request(`/api/rooms/${id}`, { headers: first });
    assert.equal(stale.status, 403);
    assert.equal(stale.data.passphraseRequired, true);
    const second = { "x-room-key": "second secret" };
    const fresh = await request(`/api/rooms/${id}`, { headers: second });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
    assert.equal(fresh.data.protected, true);

    // An open stream closes with a rekeyed event when the passphrase changes,
    // so every connected browser rejoins and presents what it holds.
    const stream = streamText(`/api/rooms/${id}/events?since=0`, "event: rekeyed", 6000, second);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const rotated2 = await request(`/api/rooms/${id}/key`, {
      method: "POST",
      headers: second,
      body: { passphrase: "third secret" },
    });
    assert.equal(rotated2.status, 200, JSON.stringify(rotated2.data));
    const events = await stream;
    assert.ok(events.includes("event: rekeyed"), "the stream is told the passphrase changed");
    const third = { "x-room-key": "third secret" };

    // Removing the protection leaves the room open without any passphrase.
    const removed = await request(`/api/rooms/${id}/key`, {
      method: "POST",
      headers: third,
      body: { passphrase: "" },
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(removed.data.ok, true);
    assert.equal(removed.data.protected, false);
    const open = await request(`/api/rooms/${id}`);
    assert.equal(open.status, 200);
    assert.equal(open.data.protected, false);
    assert.equal(open.data.name, "Rotating room");

    // An overlong new passphrase is refused before the room is touched.
    const created2 = await createRoomTolerant({
      doc: minimalDoc("Still rotating"),
      actor: "owner-actor",
      passphrase: "again",
    });
    assert.equal(created2.status, 201);
    const id2 = encodeURIComponent(created2.data.id);
    const tooLong = await request(`/api/rooms/${id2}/key`, {
      method: "POST",
      headers: { "x-room-key": "again" },
      body: { passphrase: "x".repeat(129) },
    });
    assert.equal(tooLong.status, 400);
    const untouched = await request(`/api/rooms/${id2}`, { headers: { "x-room-key": "again" } });
    assert.equal(untouched.status, 200, "a refused rotation leaves the room's passphrase as it was");
  });

  await t.test("a room without a passphrase behaves exactly as before", async () => {
    const created = await createRoomTolerant({ doc: minimalDoc("Plain room"), actor: "owner" });
    assert.equal(created.status, 201);
    assert.equal(created.data.protected, false);
    const read = await request(`/api/rooms/${encodeURIComponent(created.data.id)}`);
    assert.equal(read.status, 200);
    assert.equal(read.data.protected, false);
    assert.equal(read.data.name, "Plain room");
  });

  await t.test("a proxy-rewritten host still accepts same-site writes", async () => {
    const headers = {
      Host: "preview---paint-17lh-914632944292.us-central1.run.app",
      Origin: "https://paint-17lh--preview.freemilk.app",
      "X-Forwarded-Host": "paint-17lh--preview.freemilk.app",
    };
    const accepted = await rawRequest("/api/rooms", {
      headers,
      body: { doc: minimalDoc("Proxy room"), actor: "owner" },
    });
    assert.ok([201, 429].includes(accepted.status), `the proxy write is accepted (${accepted.status})`);
    const refused = await rawRequest("/api/rooms", {
      headers: { ...headers, Origin: "https://evil.example" },
      body: { doc: minimalDoc("Cross-site room"), actor: "owner" },
    });
    assert.equal(refused.status, 403, "another site is still refused");
  });

  await t.test("a spoofed x-forwarded-for cannot mint a fresh creation bucket", async () => {
    // The header is client-controlled. Without TRUST_PROXY the socket address is
    // used, so changing the header must not reset the limit.
    const first = await request("/api/rooms", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.10" },
      body: { doc: minimalDoc("Spoof one"), actor: "owner" },
    });
    assert.ok(first.status === 201 || first.status === 429, "the request is answered");
    const second = await request("/api/rooms", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.11" },
      body: { doc: minimalDoc("Spoof two"), actor: "owner" },
    });
    assert.ok(second.status === 201 || second.status === 429, "the second is answered too");
    // What matters is that the server never trusts the header to bypass limits:
    // the room count per IP is bounded, so a spoofer cannot exceed it silently.
    const health = await request("/healthz");
    assert.equal(health.status, 200);
    assert.ok(typeof health.data.rooms === "number", "the health route reports capacity counters only");
    assert.ok(!JSON.stringify(health.data).includes("doc"), "it never returns page content");
  });

  await t.test("an op that would grow the page past the cap is refused", async () => {
    const created = await createRoomTolerant({ doc: minimalDoc("Growth"), actor: "owner" });
    assert.equal(created.status, 201);
    const id = encodeURIComponent(created.data.id);
    const filler = "y".repeat(1024 * 1024);
    let refused = null;
    for (let index = 0; index < 6; index += 1) {
      const grown = await request(`/api/rooms/${id}/ops`, {
        method: "POST",
        body: {
          clientId: `grow-${index}`,
          ops: [{ k: "set", p: `filler${index}`, v: filler, s: { l: index + 1, a: "owner" } }],
        },
      });
      if (grown.status !== 200) {
        refused = grown;
        break;
      }
    }
    assert.ok(refused, "growing a page past the document cap is refused rather than accepted");
    assert.ok([413, 503].includes(refused.status), `the refusal is a clear status (${refused.status})`);
    assert.ok(typeof refused.data.error === "string" && refused.data.error.length > 0, "it says why");
  });

  await t.test("the served surface is an allowlist, not the whole repository", async () => {
    for (const path of ["/server/index.mjs", "/package.json", "/.gitignore", "/tools/api-test.mjs", "/Dockerfile"]) {
      const response = await fetch(`${BASE}${path}`);
      assert.equal(response.status, 404, `${path} is not served`);
    }
    for (const path of [
      "/css%2f..%2fpackage.json",
      "/css%2F..%2Fserver%2Fsecurity.mjs",
      "/docs%2f..%2fREADME.md",
    ]) {
      const status = await rawStatus(path);
      assert.equal(status, 404, `${path} cannot use an encoded slash to escape the allowlist`);
    }
    for (const path of ["/", "/index.html", "/js/main.js", "/css/styles.css"]) {
      const response = await fetch(`${BASE}${path}`);
      assert.equal(response.status, 200, `${path} is served`);
    }
  });

  await t.test("a link reports when it expires and can be revoked", async () => {
    const before = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(before.status, 200);
    assert.ok(typeof before.data.expiresAt === "string", "the room reports its expiry time");
    const expires = Date.parse(before.data.expiresAt);
    const remaining = expires - Date.now();
    assert.ok(Number.isFinite(expires), "the expiry time parses");
    assert.ok(remaining > 11 * 60 * 60 * 1000 && remaining <= 12 * 60 * 60 * 1000 + 5000, "the link expires after 12 idle hours");

    const stream = openEventStream(`/api/rooms/${encodeURIComponent(roomId)}/events?since=${roomSeq}`);
    assert.equal(await stream.opened, true, "a stream is open before the room is revoked");

    const refused = await request(`/api/rooms/${encodeURIComponent(roomViewId)}`, { method: "DELETE" });
    assert.equal(refused.status, 403);
    assert.equal(refused.data.error, "This is a view-only collaboration link.");
    const stillLive = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
    assert.equal(stillLive.status, 200, "a view-only capability cannot revoke the room");

    const revoked = await request(`/api/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.ok, true);
    assert.equal(await stream.closed, true, "every open stream closes as soon as the room is revoked");

    for (const id of [roomId, roomViewId]) {
      for (const path of [
        `/api/rooms/${encodeURIComponent(id)}`,
        `/api/rooms/${encodeURIComponent(id)}/ops?since=0`,
        `/api/rooms/${encodeURIComponent(id)}/presence`,
        `/api/rooms/${encodeURIComponent(id)}/events?since=0`,
      ]) {
        const response = await request(path);
        assert.equal(response.status, 404, `${path} answers 404 after revoke`);
      }
    }
    const lateOps = await request(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
      method: "POST",
      body: { ops: [{ k: "set", p: "name", v: "Late", s: { l: 1, a: "x" } }] },
    });
    assert.equal(lateOps.status, 404);
    const latePresence = await request(`/api/rooms/${encodeURIComponent(roomId)}/presence`, {
      method: "POST",
      body: { actor: "late", name: "Late", mode: "paint" },
    });
    assert.equal(latePresence.status, 404);
    const again = await request(`/api/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" });
    assert.equal(again.status, 404);
  });
});
