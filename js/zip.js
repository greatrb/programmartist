// Paint — a tiny ZIP writer.
//
// The page bundle is one zip built in plain JavaScript with no dependencies:
// stored (uncompressed) entries, standard local headers, a central directory
// and an end-of-central-directory record. PNG is already compressed, and the
// text files are small, so storing them keeps the writer short and works in
// every browser.

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function toBytes(data) {
  if (typeof data === "string") return encoder.encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return encoder.encode(String(data ?? ""));
}

export function crc32(data) {
  const bytes = toBytes(data);
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    value = CRC_TABLE[(value ^ bytes[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const when = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, when.getFullYear());
  const time =
    ((when.getHours() & 0x1f) << 11) |
    ((when.getMinutes() & 0x3f) << 5) |
    (Math.floor(when.getSeconds() / 2) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((when.getMonth() + 1) & 0x0f) << 5) | (when.getDate() & 0x1f);
  return { time, day };
}

/**
 * Build a ZIP archive from `[{ name, data }]`, where data is a string or bytes.
 * Returns a Uint8Array.
 */
export function createZip(files, options = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error("A zip needs at least one file.");
  if (files.length > 0xffff) throw new Error("That is too many files for one zip.");
  const { time, day } = dosDateTime(options.date instanceof Date ? options.date : new Date());
  const chunks = [];
  let offset = 0;
  const push = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const version = 20;
  const flags = 0x0800;
  const entries = [];

  for (const file of files) {
    if (!file || typeof file.name !== "string" || !file.name.trim()) {
      throw new Error("Each zip entry needs a name.");
    }
    // An entry name is written into the archive verbatim, so one that walks
    // out of the folder (`../`), reaches a drive (`C:`) or hides a separator in
    // a backslash or a control character would unzip outside the target
    // directory. Every caller names entries itself, so a bad name is refused
    // rather than rewritten silently.
    const name = file.name.replace(/^\/+/, "");
    if (
      !name ||
      name.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(name) ||
      /^[a-zA-Z]:/.test(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      throw new Error("That zip entry name is not a safe file name.");
    }
    const nameBytes = encoder.encode(name);
    const data = toBytes(file.data);
    const checksum = crc32(data);
    const header = new Uint8Array(30);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, version, true);
    view.setUint16(6, flags, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, time, true);
    view.setUint16(12, day, true);
    view.setUint32(14, checksum, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    const localOffset = offset;
    push(header);
    push(nameBytes);
    push(data);
    entries.push({ nameBytes, checksum, size: data.length, localOffset });
  }

  const centralOffset = offset;
  for (const entry of entries) {
    const header = new Uint8Array(46);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, version, true);
    view.setUint16(6, version, true);
    view.setUint16(8, flags, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, time, true);
    view.setUint16(14, day, true);
    view.setUint32(16, entry.checksum, true);
    view.setUint32(20, entry.size, true);
    view.setUint32(24, entry.size, true);
    view.setUint16(28, entry.nameBytes.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, entry.localOffset, true);
    push(header);
    push(entry.nameBytes);
  }
  const centralSize = offset - centralOffset;

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, centralOffset, true);
  endView.setUint16(20, 0, true);
  push(end);

  const out = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
