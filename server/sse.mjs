// Server-Sent Events for an in-memory collaboration room. Polls the room's log
// on a short interval and replays from Last-Event-ID / ?since=.
//
// A stream that cannot keep up is dropped rather than buffered: an unread
// response would otherwise hold every op it was sent until the process runs out
// of memory. The client reconnects with Last-Event-ID and replays from there.

import * as rooms from "./rooms.mjs";
import { json } from "./security.mjs";

const MAX_BUFFERED_BYTES = 512 * 1024;

export function eventStream(request, response, roomId, since, passphrase = "") {
  let closed = false;
  let timer = 0;
  let heartbeat = 0;
  let lastSeq = since;
  let lastPresence = -1;
  let polling = false;
  let close = () => {};
  const closer = (reason) => close(reason);
  if (!rooms.addRoomStream(roomId, closer, passphrase)) {
    json(response, 503, { error: "This collaboration room has too many open streams." });
    return;
  }
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  if (typeof response.flushHeaders === "function") response.flushHeaders();
  const send = (event, data, id) => {
    if (closed) return;
    if (response.writableLength > MAX_BUFFERED_BYTES) {
      // The reader has stopped reading; drop it and let it reconnect.
      close();
      return;
    }
    if (id != null) response.write(`id: ${id}\n`);
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  close = (reason) => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
    if (reason === "gone") {
      try {
        response.write(`event: gone\ndata: ${JSON.stringify({ error: "That collaboration link is no longer live." })}\n\n`);
      } catch (error) {
        // The client is already gone.
      }
    }
    if (reason === "rekeyed") {
      try {
        response.write(
          `event: rekeyed\ndata: ${JSON.stringify({ error: "This room's passphrase changed. Rejoin with the passphrase it now asks for." })}\n\n`,
        );
      } catch (error) {
        // The client is already gone.
      }
    }
    rooms.removeRoomStream(roomId, closer);
    try {
      response.end();
    } catch (error) {
      // The client already closed the stream.
    }
  };
  const tick = async () => {
    if (closed || polling) return;
    polling = true;
    try {
      // The passphrase was checked when this stream opened and a rekey or
      // revoke closes the stream, so the tick reads the room it was granted
      // without hashing the passphrase again on every tick.
      const result = rooms.listRoomStreamOps(roomId, lastSeq);
      if (result.resync) {
        lastSeq = result.resync.seq;
        send("resync", result.resync, result.resync.seq);
      } else {
        for (const row of result.ops) {
          lastSeq = Math.max(lastSeq, row.seq);
          send("ops", { ops: row.ops, seq: row.seq, actor: row.actor, rev: result.rev }, row.seq);
          if (closed) return;
        }
      }
      if (result.presenceVersion !== lastPresence) {
        lastPresence = result.presenceVersion;
        send("presence", { presence: rooms.roomStreamPresence(roomId) });
      }
    } catch (error) {
      if (error && error.status === 404) {
        send("error", { error: error.message });
        close();
        return;
      }
    } finally {
      polling = false;
      if (!closed) timer = setTimeout(tick, 300);
    }
  };
  heartbeat = setInterval(() => {
    if (closed) return;
    if (response.writableLength > MAX_BUFFERED_BYTES) {
      close();
      return;
    }
    response.write(": keep-alive\n\n");
  }, 15000);
  request.on("close", close);
  response.on("error", close);
  tick();
}
