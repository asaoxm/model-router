/** Reads named files out of a ZIP archive. Node only. */
import { inflateRawSync } from "node:zlib";

const MAX_FILE_BYTES = 20_000_000;

export function readZip(bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, string> {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zip.lastIndexOf(Buffer.from("PK\u0005\u0006", "latin1"));
  if (end < 0) throw new Error("This is not a ZIP file.");
  const files = new Map<string, string>();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("The ZIP file is damaged.");
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (wanted(name)) {
      const header = zip.readUInt32LE(at + 42);
      const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
      const data = zip.subarray(start, start + packed);
      if (method !== 0 && method !== 8) throw new Error("The ZIP file uses an unknown compression.");
      files.set(name, (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_FILE_BYTES }) : data).toString("utf8"));
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

export function readEpochArchive(bytes: Uint8Array): { metadata: string; scores: string } {
  const files = readZip(bytes, (name) => /(?:^|\/)(?:model_metadata|eci_scores)\.csv$/.test(name));
  const find = (end: string) => [...files].find(([name]) => name.endsWith(end))?.[1];
  const metadata = find("model_metadata.csv");
  const scores = find("eci_scores.csv");
  if (!metadata || !scores) throw new Error("The score files are missing from the archive.");
  return { metadata, scores };
}
