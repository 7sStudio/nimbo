// Base64 over a lookup table (with chunked joins to avoid quadratic string concatenation) and the typed-array views
// the serializer treats as bytes; runs in both Node and browsers without requiring Buffer.

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const reverse = new Int16Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i += 1) reverse[alphabet.charCodeAt(i)] = i;

/** Standard base64 with padding. */
export function toBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const chunks: string[] = [];
  const chunkSize = 12_288; // multiple of 3 for clean base64 chunk boundaries
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length);
    let part = "";
    for (let i = offset; i < end; i += 3) {
      const a = bytes[i] ?? 0;
      const b = bytes[i + 1];
      const c = bytes[i + 2];
      const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
      part +=
        alphabet.charAt((triple >> 18) & 63) +
        alphabet.charAt((triple >> 12) & 63) +
        (b === undefined ? "=" : alphabet.charAt((triple >> 6) & 63)) +
        (c === undefined ? "=" : alphabet.charAt(triple & 63));
    }
    chunks.push(part);
  }
  return chunks.join("");
}

/** Decodes standard base64; characters outside the alphabet (and padding) are ignored. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const maxBytes = Math.floor((text.length * 3) / 4);
  const out = new Uint8Array(maxBytes);
  let bits = 0;
  let acc = 0;
  let index = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const digit = code < 128 ? (reverse[code] ?? -1) : -1;
    if (digit < 0) continue;
    acc = (acc << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (acc >> bits) & 255;
      index += 1;
    }
  }
  return index === maxBytes ? out : out.slice(0, index);
}

/** A Uint8Array over the same memory as a typed array, DataView or ArrayBuffer; undefined for anything else. */
export function bytesOf(value: object): Uint8Array | undefined {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return undefined;
}
