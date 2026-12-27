import { extractWallpaperSeed, measureWallpaperMiddle } from "./wallpaper-palette";

export const WALLPAPER_PHOTO_LIMITS = {
  inputBytes: 20 * 1024 * 1024,
  pixels: 50_000_000,
  side: 16_384,
  outputSide: 2160,
  outputCharacters: 700_000,
} as const;

type PhotoHeader = { mime: string; width: number; height: number; orientation?: number };
const invalid = () => new Error("This photo could not be read. Try another JPEG, PNG, WebP, GIF or BMP photo.");
const animated = () => new Error("Choose a still photo. Export animated GIF, PNG or WebP images as a single JPEG or PNG first.");
const unsupported = () => new Error("Choose a JPEG, PNG, WebP, GIF or BMP photo. For HEIC or HEIF, export it as JPEG first.");

/** Check bytes rather than trusting a file name or a browser-supplied MIME type. */
export function inspectWallpaperBytes(bytes: Uint8Array): PhotoHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const matches = (offset: number, values: number[]) => values.every((value, i) => bytes[offset + i] === value);
  let header: PhotoHeader | undefined;
  if (matches(0, [137, 80, 78, 71, 13, 10, 26, 10])) {
    if (bytes.length < 33 || view.getUint32(8) !== 13 || !matches(12, [73, 72, 68, 82])) throw invalid();
    let orientation = 1;
    for (let offset = 33; offset + 8 <= bytes.length;) {
      const length = view.getUint32(offset);
      if (offset + length + 12 > bytes.length) throw invalid();
      if (matches(offset + 4, [97, 99, 84, 76])) throw animated();
      if (matches(offset + 4, [101, 88, 73, 102])) orientation = exifOrientation(bytes.subarray(offset + 8, offset + 8 + length));
      offset += length + 12;
    }
    header = { mime: "image/png", width: view.getUint32(16), height: view.getUint32(20), ...(orientation !== 1 ? { orientation } : {}) };
  } else if (matches(0, [255, 216])) {
    let offset = 2;
    let orientation = 1;
    while (offset < bytes.length) {
      if (bytes[offset++] !== 255) throw invalid();
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218 || marker === undefined) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) throw invalid();
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) throw invalid();
      if (marker === 225 && matches(offset + 2, [69, 120, 105, 102, 0, 0])) {
        orientation = exifOrientation(bytes.subarray(offset + 8, offset + length));
      }
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (length < 8 || header) throw invalid();
        header = { mime: "image/jpeg", width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
      }
      offset += length;
    }
    if (!header) throw invalid();
    header.orientation = orientation;
  } else if (matches(0, [82, 73, 70, 70]) && matches(8, [87, 69, 66, 80])) {
    if (bytes.length < 30 || view.getUint32(4, true) + 8 > bytes.length) throw invalid();
    const u24 = (offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
    if (matches(12, [86, 80, 56, 88])) {
      if (bytes[20]! & 2) throw animated();
      header = { mime: "image/webp", width: u24(24) + 1, height: u24(27) + 1 };
    } else if (matches(12, [86, 80, 56, 76]) && bytes[20] === 47) {
      const bits = view.getUint32(21, true);
      header = { mime: "image/webp", width: (bits & 16383) + 1, height: ((bits >>> 14) & 16383) + 1 };
    } else if (matches(12, [86, 80, 56, 32]) && matches(23, [157, 1, 42])) {
      header = { mime: "image/webp", width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 };
    } else throw invalid();
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const length = view.getUint32(offset + 4, true);
      if (offset + length + 8 > bytes.length) throw invalid();
      if (matches(offset, [86, 80, 56, 32])) {
        if (length < 10 || !matches(offset + 11, [157, 1, 42])) throw invalid();
        const width = view.getUint16(offset + 14, true) & 16383, height = view.getUint16(offset + 16, true) & 16383;
        assertDimensions(width, height);
        if (width > header.width || height > header.height) throw invalid();
      }
      if (matches(offset, [86, 80, 56, 76])) {
        if (length < 5 || bytes[offset + 8] !== 47) throw invalid();
        const bits = view.getUint32(offset + 9, true);
        const width = (bits & 16383) + 1, height = ((bits >>> 14) & 16383) + 1;
        assertDimensions(width, height);
        if (width > header.width || height > header.height) throw invalid();
      }
      if (matches(offset, [65, 78, 73, 77]) || matches(offset, [65, 78, 77, 70])) throw animated();
      if (matches(offset, [69, 88, 73, 70])) {
        const start = offset + 8 + (matches(offset + 8, [69, 120, 105, 102, 0, 0]) ? 6 : 0);
        header.orientation = exifOrientation(bytes.subarray(start, offset + length + 8));
      }
      offset += 8 + length + (length % 2);
    }
  } else if (matches(0, [71, 73, 70, 56]) && [55, 57].includes(bytes[4]!) && bytes[5] === 97) {
    if (bytes.length < 13) throw invalid();
    header = { mime: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
    let offset = 13 + ((bytes[10]! & 128) ? 3 * (2 ** ((bytes[10]! & 7) + 1)) : 0);
    let frames = 0;
    const skipBlocks = () => {
      while (offset < bytes.length) {
        const length = bytes[offset++]!;
        if (!length) return;
        offset += length;
        if (offset > bytes.length) throw invalid();
      }
      throw invalid();
    };
    while (offset < bytes.length) {
      const block = bytes[offset++];
      if (block === 59) break;
      if (block === 33) { offset++; skipBlocks(); continue; }
      if (block !== 44 || offset + 9 > bytes.length) throw invalid();
      if (++frames > 1) throw animated();
      const left = view.getUint16(offset, true), top = view.getUint16(offset + 2, true);
      const width = view.getUint16(offset + 4, true), height = view.getUint16(offset + 6, true);
      assertDimensions(width, height);
      if (left + width > header.width || top + height > header.height) throw invalid();
      const packed = bytes[offset + 8]!;
      offset += 9 + ((packed & 128) ? 3 * (2 ** ((packed & 7) + 1)) : 0);
      offset++; // LZW minimum code size, followed by length-prefixed compressed blocks.
      skipBlocks();
    }
  } else if (matches(0, [66, 77])) {
    if (bytes.length < 26) throw invalid();
    const dib = view.getUint32(14, true);
    if (dib === 12) header = { mime: "image/bmp", width: view.getUint16(18, true), height: view.getUint16(20, true) };
    else if (dib >= 40 && bytes.length >= 54) header = { mime: "image/bmp", width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
    else throw invalid();
  } else throw unsupported();
  assertDimensions(header.width, header.height);
  return header;
}

function exifOrientation(bytes: Uint8Array): number {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const little = view.getUint16(0) === 0x4949;
    if (!little && view.getUint16(0) !== 0x4d4d) return 1;
    if (view.getUint16(2, little) !== 42) return 1;
    const start = view.getUint32(4, little);
    const count = view.getUint16(start, little);
    for (let i = 0; i < Math.min(count, 4096); i++) {
      const offset = start + 2 + i * 12;
      if (view.getUint16(offset, little) === 0x112 && view.getUint16(offset + 2, little) === 3 && view.getUint32(offset + 4, little) === 1) {
        const value = view.getUint16(offset + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
  } catch { /* Malformed optional metadata is ignored; the raster decoder still validates the image. */ }
  return 1;
}

function assertDimensions(width: number, height: number) {
  if (!width || !height || width < 0 || height < 0) throw invalid();
  if (width > WALLPAPER_PHOTO_LIMITS.side || height > WALLPAPER_PHOTO_LIMITS.side || width * height > WALLPAPER_PHOTO_LIMITS.pixels) {
    throw new Error("This photo is too large to process safely. Choose one under 50 megapixels and 16,384 pixels on each side.");
  }
}

function canvas(width: number, height: number) {
  const result = document.createElement("canvas");
  result.width = width;
  result.height = height;
  return result;
}
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const jpeg = (source: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) => {
  source.toBlob((blob) => blob?.type === "image/jpeg" ? resolve(blob) : reject(invalid()), "image/jpeg", quality);
});
const dataUri = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(invalid());
  reader.onerror = () => reject(invalid());
  reader.readAsDataURL(blob);
});

async function decode(blob: Blob, header: PhotoHeader): Promise<{ source: CanvasImageSource; width: number; height: number; dispose: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      // Browsers apply EXIF orientation before resize. Canvas export then drops all original metadata.
      const rotated = (header.orientation ?? 1) >= 5;
      const width = rotated ? header.height : header.width;
      const height = rotated ? header.width : header.height;
      const scale = Math.min(1, WALLPAPER_PHOTO_LIMITS.outputSide / Math.max(width, height));
      const source = await createImageBitmap(blob, {
        imageOrientation: "from-image", resizeWidth: Math.max(1, Math.round(width * scale)),
        resizeHeight: Math.max(1, Math.round(height * scale)), resizeQuality: "high",
      });
      try { assertDimensions(source.width, source.height); } catch (error) { source.close(); throw error; }
      return { source, width: source.width, height: source.height, dispose: () => source.close() };
    } catch { /* Older browsers may not support bitmap resize or a particular raster codec. */ }
  }
  const url = URL.createObjectURL(blob);
  const source = new Image();
  try {
    source.src = url;
    await source.decode();
    assertDimensions(source.naturalWidth, source.naturalHeight);
    return { source, width: source.naturalWidth, height: source.naturalHeight, dispose: () => { source.src = ""; URL.revokeObjectURL(url); } };
  } catch {
    source.src = "";
    URL.revokeObjectURL(url);
    throw invalid();
  }
}

async function processPhoto(file: File): Promise<{ image: string; seed: string }> {
  if (!file || file.size <= 0) throw invalid();
  if (file.size > WALLPAPER_PHOTO_LIMITS.inputBytes) throw new Error("This photo is over 20 MB. Export a smaller JPEG and try again.");
  const header = inspectWallpaperBytes(new Uint8Array(await file.arrayBuffer()));
  await pause();
  const decoded = await decode(file.slice(0, file.size, header.mime), header);
  let output: HTMLCanvasElement | undefined;
  let sample: HTMLCanvasElement | undefined;
  try {
    const scale = Math.min(1, WALLPAPER_PHOTO_LIMITS.outputSide / Math.max(decoded.width, decoded.height));
    output = canvas(Math.max(1, Math.round(decoded.width * scale)), Math.max(1, Math.round(decoded.height * scale)));
    const context = output.getContext("2d");
    if (!context) throw new Error("Your browser cannot prepare this photo. Try another browser.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, output.width, output.height);
    context.drawImage(decoded.source, 0, 0, output.width, output.height);
    decoded.dispose();
    sample = canvas(48, 48);
    const sampleContext = sample.getContext("2d", { willReadFrequently: true });
    if (!sampleContext) throw invalid();
    sampleContext.drawImage(output, 0, 0, 48, 48);
    const seed = extractWallpaperSeed(sampleContext.getImageData(0, 0, 48, 48).data);
    for (let round = 0; round < 5; round++) {
      for (const quality of [0.86, 0.7, 0.52]) {
        await pause();
        const blob = await jpeg(output, quality);
        // Account for base64 padding and the data URI prefix without first allocating it.
        if (23 + 4 * Math.ceil(blob.size / 3) <= WALLPAPER_PHOTO_LIMITS.outputCharacters) {
          const image = await dataUri(blob);
          if (image.length <= WALLPAPER_PHOTO_LIMITS.outputCharacters) return { image, seed };
        }
      }
      const smaller = canvas(Math.max(1, Math.round(output.width * 0.75)), Math.max(1, Math.round(output.height * 0.75)));
      const smallerContext = smaller.getContext("2d");
      if (!smallerContext) throw invalid();
      smallerContext.drawImage(output, 0, 0, smaller.width, smaller.height);
      output.width = output.height = 0;
      output = smaller;
    }
    throw new Error("This photo could not fit the wallpaper limit. Try a smaller or simpler photo.");
  } finally {
    decoded.dispose();
    if (output) output.width = output.height = 0;
    if (sample) sample.width = sample.height = 0;
  }
}

// A fast succession of selections must never decode several camera photos at once.
let processing: Promise<unknown> = Promise.resolve();
/** Average colour behind the messages, so text can pick light or dark. Resolves undefined if the photo can't be read. */
export function measureWallpaperPhoto(image: string, onMeasured: (middle: [number, number, number]) => void): () => void {
  let cancelled = false;
  const sample = new Image();
  sample.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (cancelled || !context) return;
    context.drawImage(sample, 0, 0, 32, 32);
    onMeasured(measureWallpaperMiddle(context.getImageData(0, 0, 32, 32).data, 32, 32));
  };
  sample.src = image;
  return () => { cancelled = true; sample.onload = null; };
}

export function prepareWallpaper(file: File): Promise<{ image: string; seed: string }> {
  const next = processing.then(() => processPhoto(file));
  processing = next.catch(() => undefined);
  return next;
}
