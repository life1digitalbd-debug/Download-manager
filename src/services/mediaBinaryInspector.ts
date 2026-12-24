import type { MediaFormat } from '../types/browser';

export interface ClientBinaryInspection {
  detectedMimeType?: string;
  detectedExtension?: string;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount?: number;
  mediaFormat: MediaFormat;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function u16LE(bytes: Uint8Array, off: number): number {
  return bytes[off] | (bytes[off + 1] << 8);
}

function u16BE(bytes: Uint8Array, off: number): number {
  return (bytes[off] << 8) | bytes[off + 1];
}

function u32LE(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}

function u32BE(bytes: Uint8Array, off: number): number {
  return ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
}

function parseGif(bytes: Uint8Array): {
  isGif: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount: number;
} {
  if (bytes.length < 13) return { isGif: false, isAnimated: false, frameCount: 0 };
  const sig = readAscii(bytes, 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    return { isGif: false, isAnimated: false, frameCount: 0 };
  }

  const width = u16LE(bytes, 6);
  const height = u16LE(bytes, 8);
  const packed = bytes[10];
  let offset = 13;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
  }

  let frameCount = 0;
  let hasLoop = false;
  let hasDelay = false;

  const skipSubBlocks = (pos: number): number => {
    let p = pos;
    while (p < bytes.length) {
      const sz = bytes[p];
      p += 1;
      if (sz === 0) return p;
      p += sz;
    }
    return bytes.length;
  };

  while (offset < bytes.length) {
    const intro = bytes[offset];
    offset += 1;
    if (intro === 0x3b) break;
    if (intro === 0x2c) {
      frameCount += 1;
      if (offset + 9 > bytes.length) break;
      const imgPacked = bytes[offset + 8];
      offset += 9;
      if (imgPacked & 0x80) {
        offset += 3 * (1 << ((imgPacked & 0x07) + 1));
      }
      if (offset >= bytes.length) break;
      offset += 1;
      offset = skipSubBlocks(offset);
      continue;
    }
    if (intro === 0x21) {
      if (offset >= bytes.length) break;
      const label = bytes[offset];
      offset += 1;
      if (label === 0xf9 && offset + 5 < bytes.length) {
        if (bytes[offset] === 4 && u16LE(bytes, offset + 2) > 0) hasDelay = true;
      } else if (label === 0xff && offset + 12 < bytes.length && bytes[offset] === 11) {
        const appId = readAscii(bytes, offset + 1, 11);
        if (appId.startsWith('NETSCAPE') || appId.startsWith('ANIMEXTS')) hasLoop = true;
      }
      offset = skipSubBlocks(offset);
      continue;
    }
    break;
  }

  const isAnimated = frameCount >= 2 || (frameCount >= 1 && (hasLoop || hasDelay));
  return {
    isGif: true,
    width: width || undefined,
    height: height || undefined,
    isAnimated,
    frameCount: Math.max(frameCount, isAnimated ? 2 : 1),
  };
}

function parseWebp(bytes: Uint8Array): {
  isWebp: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount: number;
} {
  if (bytes.length < 16 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    return { isWebp: false, isAnimated: false, frameCount: 0 };
  }

  let offset = 12;
  let width: number | undefined;
  let height: number | undefined;
  let hasVp8xAnim = false;
  let hasAnimChunk = false;
  let anmfCount = 0;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = u32LE(bytes, offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === 'VP8X' && payloadStart + 10 <= bytes.length) {
      if ((bytes[payloadStart] & 0x02) !== 0) hasVp8xAnim = true;
      width = 1 + (bytes[payloadStart + 4] | (bytes[payloadStart + 5] << 8) | (bytes[payloadStart + 6] << 16));
      height = 1 + (bytes[payloadStart + 7] | (bytes[payloadStart + 8] << 8) | (bytes[payloadStart + 9] << 16));
    } else if (chunkId === 'ANIM') {
      hasAnimChunk = true;
    } else if (chunkId === 'ANMF') {
      anmfCount += 1;
    } else if (chunkId === 'VP8 ' && !width && payloadStart + 10 <= bytes.length) {
      if (bytes[payloadStart + 3] === 0x9d && bytes[payloadStart + 4] === 0x01 && bytes[payloadStart + 5] === 0x2a) {
        width = u16LE(bytes, payloadStart + 6) & 0x3fff;
        height = u16LE(bytes, payloadStart + 8) & 0x3fff;
      }
    } else if (chunkId === 'VP8L' && !width && payloadStart + 5 <= bytes.length && bytes[payloadStart] === 0x2f) {
      const b1 = bytes[payloadStart + 1];
      const b2 = bytes[payloadStart + 2];
      const b3 = bytes[payloadStart + 3];
      const b4 = bytes[payloadStart + 4];
      width = 1 + (b1 | ((b2 & 0x3f) << 8));
      height = 1 + (((b2 & 0xc0) >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10));
    }

    const padded = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + padded;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  const isAnimated = hasVp8xAnim || hasAnimChunk || anmfCount >= 2;
  return {
    isWebp: true,
    width,
    height,
    isAnimated,
    frameCount: isAnimated ? Math.max(anmfCount, 2) : 1,
  };
}

function parsePngOrApng(bytes: Uint8Array): {
  isPng: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount: number;
} {
  if (
    bytes.length < 24 ||
    bytes[0] !== 137 ||
    bytes[1] !== 80 ||
    bytes[2] !== 78 ||
    bytes[3] !== 71 ||
    bytes[4] !== 13 ||
    bytes[5] !== 10 ||
    bytes[6] !== 26 ||
    bytes[7] !== 10
  ) {
    return { isPng: false, isAnimated: false, frameCount: 0 };
  }

  let offset = 8;
  let width: number | undefined;
  let height: number | undefined;
  let isAnimated = false;
  let frameCount = 1;

  while (offset + 12 <= bytes.length) {
    const chunkLen = u32BE(bytes, offset);
    const chunkType = readAscii(bytes, offset + 4, 4);
    const payloadStart = offset + 8;

    if (chunkType === 'IHDR' && payloadStart + 8 <= bytes.length) {
      width = u32BE(bytes, payloadStart);
      height = u32BE(bytes, payloadStart + 4);
    } else if (chunkType === 'acTL' && payloadStart + 4 <= bytes.length) {
      const nf = u32BE(bytes, payloadStart);
      if (nf > 1) {
        isAnimated = true;
        frameCount = nf;
      }
    } else if (chunkType === 'IDAT' || chunkType === 'IEND') {
      break;
    }

    const nextOffset = payloadStart + chunkLen + 4;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  return { isPng: true, width, height, isAnimated, frameCount };
}

function parseJpeg(bytes: Uint8Array): { isJpeg: boolean; width?: number; height?: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { isJpeg: false };
  }

  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) break;
    const segLen = u16BE(bytes, offset);
    if (segLen < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= bytes.length) {
      return {
        isJpeg: true,
        height: u16BE(bytes, offset + 3),
        width: u16BE(bytes, offset + 5),
      };
    }
    offset += segLen;
  }

  return { isJpeg: true };
}

export function inspectDownloadedMediaBytes(
  chunks: Uint8Array[],
  declaredMimeType = '',
  declaredFilename = ''
): ClientBinaryInspection {
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    combined.set(c, pos);
    pos += c.byteLength;
  }

  const cleanMime = declaredMimeType.split(';')[0].trim().toLowerCase();
  const extMatch = /\.([a-z0-9]+)$/i.exec(declaredFilename.split('?')[0]);
  const cleanExt = extMatch?.[1]?.toLowerCase() || '';

  const gif = parseGif(combined);
  if (gif.isGif) {
    return {
      detectedMimeType: 'image/gif',
      detectedExtension: 'gif',
      width: gif.width,
      height: gif.height,
      isAnimated: gif.isAnimated,
      frameCount: gif.frameCount,
      mediaFormat: gif.isAnimated ? 'animated-gif' : 'static-image',
    };
  }

  const webp = parseWebp(combined);
  if (webp.isWebp) {
    return {
      detectedMimeType: 'image/webp',
      detectedExtension: 'webp',
      width: webp.width,
      height: webp.height,
      isAnimated: webp.isAnimated,
      frameCount: webp.frameCount,
      mediaFormat: webp.isAnimated ? 'animated-webp' : 'static-webp',
    };
  }

  const png = parsePngOrApng(combined);
  if (png.isPng) {
    return {
      detectedMimeType: png.isAnimated ? cleanMime === 'image/apng' ? 'image/apng' : cleanMime || 'image/apng' : 'image/png',
      detectedExtension: png.isAnimated ? (cleanExt === 'png' && cleanMime === 'image/png' ? 'png' : 'apng') : 'png',
      width: png.width,
      height: png.height,
      isAnimated: png.isAnimated,
      frameCount: png.frameCount,
      mediaFormat: png.isAnimated ? 'apng' : 'static-image',
    };
  }

  const jpeg = parseJpeg(combined);
  if (jpeg.isJpeg) {
    return {
      detectedMimeType: 'image/jpeg',
      detectedExtension: 'jpg',
      width: jpeg.width,
      height: jpeg.height,
      isAnimated: false,
      frameCount: 1,
      mediaFormat: 'static-image',
    };
  }

  if (
    combined.length >= 16 &&
    combined[0] === 0x1a &&
    combined[1] === 0x45 &&
    combined[2] === 0xdf &&
    combined[3] === 0xa3 &&
    readAscii(combined, 0, Math.min(combined.length, 64)).toLowerCase().includes('webm')
  ) {
    return {
      detectedMimeType: 'video/webm',
      detectedExtension: 'webm',
      isAnimated: true,
      mediaFormat: 'video',
    };
  }

  if ((combined.length >= 12 && readAscii(combined, 4, 4) === 'ftyp') || cleanMime.startsWith('video/')) {
    return {
      detectedMimeType: cleanMime.startsWith('video/') ? cleanMime : 'video/mp4',
      detectedExtension: cleanExt || 'mp4',
      isAnimated: true,
      mediaFormat: 'video',
    };
  }

  const headText = new TextDecoder('utf-8', { fatal: false }).decode(combined.subarray(0, Math.min(combined.length, 64 * 1024))).trimStart().toLowerCase();
  const looksLikeHtml = headText.startsWith('<!doctype html') || headText.startsWith('<html');
  if (!looksLikeHtml && (cleanMime === 'image/svg+xml' || (headText.includes('<svg') && (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.includes('http://www.w3.org/2000/svg'))))) {
    return {
      detectedMimeType: 'image/svg+xml',
      detectedExtension: 'svg',
      isAnimated: /<animate|<animatetransform|<animatemotion|<set\b|@keyframes|animation:|<script/i.test(headText),
      mediaFormat: 'svg',
    };
  }

  return {
    detectedMimeType: cleanMime || undefined,
    detectedExtension: cleanExt || undefined,
    isAnimated: false,
    mediaFormat: cleanMime === 'image/webp' ? 'static-webp' : cleanMime.startsWith('image/') ? 'static-image' : 'unknown',
  };
}
