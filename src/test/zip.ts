/**
 * Test helper: reads an uncompressed (store method) zip produced by
 * `src/lib/xlsx.ts`, so tests can assert on workbook parts without a zip
 * dependency.
 */
export function readZip(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();

  let end = -1;
  for (let index = bytes.length - 22; index >= 0; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error("Not a zip file: end of central directory not found.");

  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const entries: Record<string, string> = {};

  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("Bad central directory entry.");
    const method = view.getUint16(offset + 10, true);
    if (method !== 0) throw new Error("Only stored entries are supported by this helper.");
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));

    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    entries[name] = decoder.decode(bytes.subarray(start, start + size));

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/** Asserts an XML part is well formed. */
export function isWellFormedXml(xml: string): boolean {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  return document.getElementsByTagName("parsererror").length === 0;
}
