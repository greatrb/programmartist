// Paint — a tiny QR code writer for the Share sheet.
//
// One collaboration link becomes one scannable QR matrix, drawn on a canvas
// with a quiet zone around it. No dependency and no network call: byte mode,
// error-correction level M, versions 1-6 — which holds a link of up to 106
// characters, more than any link this studio mints (the room id is 22
// characters and the passphrase is never part of the link). Reed-Solomon
// error correction keeps a scuffed or partly shadowed corner readable, and
// all eight data masks are scored so the quietest one is chosen.

// Reed-Solomon arithmetic over GF(256), polynomial 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    EXP[index] = value;
    LOG[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let index = 255; index < 512; index += 1) EXP[index] = EXP[index - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

// Generator polynomial coefficients, highest power first.
function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= gfMul(poly[j], EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, generator) {
  const result = new Array(generator.length - 1).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < generator.length - 1; i += 1) {
      result[i] ^= gfMul(generator[i + 1], factor);
    }
  }
  return result;
}

// Level M block structure per version: [ec codewords per block,
// [block count, data codewords per block], …].
const BLOCKS = [
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
];
// Alignment pattern centre coordinates; version 1 has none.
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];
// Byte-mode capacity in characters per version at level M.
const CAPACITY = [14, 26, 42, 62, 84, 106];

function sizeFor(version) {
  return 21 + (version - 1) * 4;
}

function dataCodewords(version) {
  return BLOCKS[version - 1].slice(1).reduce((sum, [count, size]) => sum + count * size, 0);
}

function versionFor(text) {
  const bytes = new TextEncoder().encode(String(text));
  for (let version = 1; version <= CAPACITY.length; version += 1) {
    if (bytes.length <= CAPACITY[version - 1]) return version;
  }
  throw new Error("This link is too long for a QR code.");
}

/** The message as data codewords: mode, length, bytes, terminator and pads. */
function dataCodewordsFor(text, version) {
  const bytes = new TextEncoder().encode(String(text));
  const bits = [];
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const byte of bytes) push(byte, 8);
  const totalDataBits = dataCodewords(version) * 8;
  for (let i = 0; i < 4 && bits.length < totalDataBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    words.push(byte);
  }
  const pads = [0xec, 0x11];
  let padIndex = 0;
  while (words.length < dataCodewords(version)) words.push(pads[padIndex++ % 2]);
  return words;
}

/** Data blocks interleaved with their error-correction blocks. */
function interleave(text, version) {
  const [ecPerBlock, ...groups] = BLOCKS[version - 1];
  const words = dataCodewordsFor(text, version);
  const blocks = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i += 1) {
      blocks.push(words.slice(offset, offset + size));
      offset += size;
    }
  }
  const generator = rsGenerator(ecPerBlock);
  const ecBlocks = blocks.map((block) => rsRemainder(block, generator));
  const out = [];
  const maxData = Math.max(...blocks.map((block) => block.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return out;
}

// The spec's eight data masks, written with (row, col) as the spec's (i, j).
const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r, c) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
  (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0,
  (r, c) => (((r + c) % 2 + (r * c) % 3) % 2) === 0,
];

/** The 15-bit format information for level M (00) and one mask. */
function formatBits(mask) {
  const data = (0 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** The base matrix: every function pattern, nothing masked yet. */
function functionMatrix(version) {
  const size = sizeFor(version);
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));
  const set = (row, col, dark) => {
    modules[row][col] = dark ? 1 : 0;
    isFunction[row][col] = 1;
  };

  const finder = (row, col) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const dark =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        set(rr, cc, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    set(6, i, dark);
    set(i, 6, dark);
  }

  for (const row of ALIGNMENT[version - 1]) {
    for (const col of ALIGNMENT[version - 1]) {
      const inFinder =
        (row <= 8 && col <= 8) || (row <= 8 && col >= size - 9) || (row >= size - 9 && col <= 8);
      if (inFinder || isFunction[row][col]) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const dist = Math.max(Math.abs(r), Math.abs(c));
          set(row + r, col + c, dist !== 1);
        }
      }
    }
  }

  set(size - 8, 8, 1); // the dark module

  // Reserve the two format-info strips: their bits are drawn once a mask is
  // chosen, but the cells belong to no data region.
  for (let i = 0; i <= 5; i += 1) set(8, i, 0);
  set(8, 7, 0);
  set(8, 8, 0);
  set(7, 8, 0);
  for (let i = 9; i < 15; i += 1) set(14 - i, 8, 0);
  for (let i = 0; i < 7; i += 1) set(size - 1 - i, 8, 0);
  for (let i = 7; i < 15; i += 1) set(8, size - 15 + i, 0);
  return { size, modules, isFunction, set };
}

/** Place the interleaved codewords and apply one mask. */
function placeData(base, codewords, mask) {
  const { size, isFunction } = base;
  const modules = base.modules.map((row) => Uint8Array.from(row));
  const maskFn = MASKS[mask];
  let bit = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (isFunction[row][col]) continue;
        let dark = bit < totalBits && ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1;
        bit += 1;
        if (maskFn(row, col)) dark = !dark;
        modules[row][col] = dark ? 1 : 0;
      }
    }
  }
  return modules;
}

function drawFormatInfo(base, modules, mask) {
  const { size } = base;
  const bits = formatBits(mask);
  const dark = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) modules[8][i] = dark(i) ? 1 : 0;
  modules[8][7] = dark(6) ? 1 : 0;
  modules[8][8] = dark(7) ? 1 : 0;
  modules[7][8] = dark(8) ? 1 : 0;
  for (let i = 9; i < 15; i += 1) modules[14 - i][8] = dark(i) ? 1 : 0;
  for (let i = 0; i < 7; i += 1) modules[size - 1 - i][8] = dark(i) ? 1 : 0;
  for (let i = 7; i < 15; i += 1) modules[8][size - 15 + i] = dark(i) ? 1 : 0;
  modules[size - 8][8] = 1; // the dark module
}

function penaltyOf(modules, size) {
  let score = 0;
  for (let axis = 0; axis < 2; axis += 1) {
    for (let i = 0; i < size; i += 1) {
      let runColor = -1;
      let runLength = 0;
      for (let j = 0; j < size; j += 1) {
        const dark = axis === 0 ? modules[i][j] : modules[j][i];
        if (dark === runColor) {
          runLength += 1;
        } else {
          if (runLength >= 5) score += runLength - 2;
          runColor = dark;
          runLength = 1;
        }
      }
      if (runLength >= 5) score += runLength - 2;
    }
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const value = modules[r][c];
      if (modules[r][c + 1] === value && modules[r + 1][c] === value && modules[r + 1][c + 1] === value) {
        score += 3;
      }
    }
  }
  const FINDER_RUN = [1, 0, 1, 1, 1, 0, 1];
  for (let axis = 0; axis < 2; axis += 1) {
    for (let i = 0; i < size; i += 1) {
      for (let j = 0; j <= size - 7; j += 1) {
        let matches = true;
        for (let k = 0; k < 7; k += 1) {
          const dark = axis === 0 ? modules[i][j + k] : modules[j + k][i];
          if (dark !== (FINDER_RUN[k] === 1)) {
            matches = false;
            break;
          }
        }
        if (!matches) continue;
        const light = (pos) =>
          pos >= 0 && pos < size && (axis === 0 ? modules[i][pos] : modules[pos][i]) === 0;
        if ([1, 2, 3, 4].every((k) => light(j - k))) score += 40;
        if ([1, 2, 3, 4].every((k) => light(j + 6 + k))) score += 40;
      }
    }
  }
  let darkCount = 0;
  for (const row of modules) for (const value of row) darkCount += value;
  const percent = (darkCount * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/**
 * The finished QR matrix for one piece of text: { size, modules } where
 * modules[row][col] is 1 for a dark module. Throws when the text needs a
 * version past the supported range.
 */
export function qrMatrix(text) {
  const version = versionFor(text);
  const base = functionMatrix(version);
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const modules = placeData(base, interleave(text, version), mask);
    drawFormatInfo(base, modules, mask);
    const score = penaltyOf(modules, sizeFor(version));
    if (score < bestScore) {
      bestScore = score;
      best = { size: sizeFor(version), modules, mask };
    }
  }
  return { size: best.size, mask: best.mask, modules: best.modules };
}

const LIGHT = "#fdf9ef";
const DARK = "#1b1a18";

/**
 * Draw one link as a QR code on a canvas, with a four-module quiet zone.
 * Returns the matrix drawn, so a caller can react to a redraw.
 */
export function drawQr(canvas, text, options = {}) {
  const { size, modules } = qrMatrix(text);
  const scale = options.scale || 5;
  const quiet = 4;
  const dimension = (size + quiet * 2) * scale;
  canvas.width = dimension;
  canvas.height = dimension;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = options.light || LIGHT;
  ctx.fillRect(0, 0, dimension, dimension);
  ctx.fillStyle = options.dark || DARK;
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (modules[row][col]) {
        ctx.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
      }
    }
  }
  return { size, modules };
}
