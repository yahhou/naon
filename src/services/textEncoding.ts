/**
 * Encoding-flexible text reading for imported files.
 *
 * `File.text()` always decodes as UTF-8, which silently corrupts Windows
 * UTF-16 files (invisible NUL characters between letters — text looks
 * blank) and Shift-JIS/EUC-JP text (mojibake). This reader detects BOMs,
 * BOM-less UTF-16, and falls back to common legacy encodings when the
 * byte stream is not valid UTF-8.
 */

function stripNuls(text: string): string {
  return text.replace(/\0/g, '');
}

function replacementCount(text: string): number {
  let n = 0;
  for (const ch of text) if (ch === '\uFFFD') n++;
  return n;
}

/** True when NUL bytes dominate every other position = BOM-less UTF-16 text. */
function looksLikeUtf16(bytes: Uint8Array): 'le' | 'be' | null {
  if (bytes.length < 4) return null;
  let nulEven = 0;
  let nulOdd = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) {
      // Skip positions that could be the low byte of CJK BMP chars.
      if (i % 2 === 0) nulEven++; else nulOdd++;
    }
  }
  const nulTotal = nulEven + nulOdd;
  if (nulTotal < bytes.length * 0.2) return null;
  // ASCII/Latin text in UTF-16LE keeps NULs at odd (high) byte positions.
  return nulOdd > nulEven ? 'le' : 'be';
}

function decodeUtf16(bytes: Uint8Array, endian: 'le' | 'be'): string {
  try {
    return new TextDecoder(endian === 'le' ? 'utf-16le' : 'utf-16be').decode(bytes);
  } catch {
    return '';
  }
}

/**
 * Reads any text file with best-effort encoding detection:
 * UTF-8 (with/without BOM), UTF-16 LE/BE (with/without BOM),
 * then Shift-JIS / EUC-JP / Windows-1252 fallbacks.
 */
export async function readTextFlexible(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return '';

  // 1. BOM detection
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return stripNuls(decodeUtf16(bytes.subarray(2), 'le'));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return stripNuls(decodeUtf16(bytes.subarray(2), 'be'));
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return stripNuls(new TextDecoder('utf-8').decode(bytes.subarray(3)));
  }

  // 2. BOM-less UTF-16 (Windows "Unicode" saves without BOM)
  const endian = looksLikeUtf16(bytes);
  if (endian) {
    const decoded = decodeUtf16(bytes, endian);
    if (decoded) return stripNuls(decoded);
  }

  // 3. Valid UTF-8?
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return stripNuls(utf8);
  } catch {
    // Not valid UTF-8 — fall through to legacy encodings.
  }

  // 4. Legacy encodings: pick the candidate with the fewest replacement chars
  const candidates: Array<{ enc: string; text: string }> = [];
  for (const enc of ['shift_jis', 'euc-jp', 'windows-1252']) {
    try {
      candidates.push({ enc, text: new TextDecoder(enc).decode(bytes) });
    } catch {
      // Encoding unsupported in this runtime.
    }
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => replacementCount(a.text) - replacementCount(b.text));
    return stripNuls(candidates[0].text);
  }

  // 5. Last resort: lossy UTF-8
  return stripNuls(new TextDecoder('utf-8').decode(bytes));
}
