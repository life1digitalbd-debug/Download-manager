import path from 'node:path';
import type { MediaFormat } from '../src/types/browser.ts';
import { getSampleAsset } from './sampleAssets.ts';
import {
  inferExtensionFromMime,
  parseContentDispositionFilename,
  safeFetchWithRedirects,
} from './security.ts';

export interface MediaProbeResult {
  finalUrl: string;
  mimeType: string;
  extension: string;
  filename?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount?: number;
  mediaFormat: MediaFormat;
  staticPreviewOnly?: boolean;
  staticPreviewReason?: string;
  accessRestricted?: boolean;
  statusCode?: number;
}

const MAX_PROBE_BYTES = 64 * 1024;
const MAX_ANIM_FRAME_PROBE_BYTES = 4 * 1024 * 1024;

function parseGifBuffer(buf: Buffer): {
  isGif: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount: number;
} {
  if (buf.length < 13) return { isGif: false, isAnimated: false, frameCount: 0 };
  const sig = buf.subarray(0, 6).toString('ascii');
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    return { isGif: false, isAnimated: false, frameCount: 0 };
  }

  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let offset = 13;

  // Skip Global Color Table if present
  if (packed & 0x80) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
  }

  let frameCount = 0;
  let hasLoopExtension = false;
  let hasPositiveDelay = false;

  const skipSubBlocks = (pos: number): number => {
    let p = pos;
    while (p < buf.length) {
      const blockSize = buf[p];
      p += 1;
      if (blockSize === 0) return p;
      p += blockSize;
    }
    return buf.length;
  };

  while (offset < buf.length) {
    const introducer = buf[offset];
    offset += 1;

    if (introducer === 0x3b) {
      // GIF Trailer
      break;
    }

    if (introducer === 0x2c) {
      // Image Descriptor (9 bytes following introducer)
      frameCount += 1;
      if (offset + 9 > buf.length) break;
      const imgPacked = buf[offset + 8];
      offset += 9;
      if (imgPacked & 0x80) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        offset += lctSize;
      }
      if (offset >= buf.length) break;
      // Skip LZW Minimum Code Size byte
      offset += 1;
      offset = skipSubBlocks(offset);
      continue;
    }

    if (introducer === 0x21) {
      if (offset >= buf.length) break;
      const label = buf[offset];
      offset += 1;

      if (label === 0xf9 && offset + 5 < buf.length) {
        // Graphic Control Extension
        const blockSize = buf[offset];
        if (blockSize === 4 && offset + 4 < buf.length) {
          const delay = buf.readUInt16LE(offset + 2);
          if (delay > 0) hasPositiveDelay = true;
        }
      } else if (label === 0xff && offset + 12 < buf.length) {
        // Application Extension (e.g. NETSCAPE2.0 / ANIMEXTS1.0)
        const blockSize = buf[offset];
        if (blockSize === 11) {
          const appId = buf.subarray(offset + 1, offset + 12).toString('ascii');
          if (appId.startsWith('NETSCAPE') || appId.startsWith('ANIMEXTS')) {
            hasLoopExtension = true;
          }
        }
      }

      offset = skipSubBlocks(offset);
      continue;
    }

    // Unknown byte: stop safely
    break;
  }

  const isAnimated = frameCount >= 2 || (frameCount >= 1 && (hasLoopExtension || hasPositiveDelay));
  return {
    isGif: true,
    width: width || undefined,
    height: height || undefined,
    isAnimated,
    frameCount: Math.max(frameCount, isAnimated ? 2 : 1),
  };
}

function parseWebpBuffer(buf: Buffer): {
  isWebp: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount?: number;
} {
  if (
    buf.length < 16 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return { isWebp: false, isAnimated: false };
  }

  let offset = 12;
  let width: number | undefined;
  let height: number | undefined;
  let hasVp8xAnimFlag = false;
  let hasAnimChunk = false;
  let anmfCount = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === 'VP8X' && payloadStart + 10 <= buf.length) {
      const flags = buf[payloadStart];
      if ((flags & 0x02) !== 0) {
        hasVp8xAnimFlag = true;
      }
      const wMinus1 = buf[payloadStart + 4] | (buf[payloadStart + 5] << 8) | (buf[payloadStart + 6] << 16);
      const hMinus1 = buf[payloadStart + 7] | (buf[payloadStart + 8] << 8) | (buf[payloadStart + 9] << 16);
      width = wMinus1 + 1;
      height = hMinus1 + 1;
    } else if (chunkId === 'ANIM') {
      hasAnimChunk = true;
    } else if (chunkId === 'ANMF') {
      anmfCount += 1;
    } else if (chunkId === 'VP8 ' && !width && payloadStart + 10 <= buf.length) {
      // Lossy VP8 bitstream header check (sync bytes 0x9d 0x01 0x2a at payload + 3)
      if (buf[payloadStart + 3] === 0x9d && buf[payloadStart + 4] === 0x01 && buf[payloadStart + 5] === 0x2a) {
        width = buf.readUInt16LE(payloadStart + 6) & 0x3fff;
        height = buf.readUInt16LE(payloadStart + 8) & 0x3fff;
      }
    } else if (chunkId === 'VP8L' && !width && payloadStart + 5 <= buf.length && buf[payloadStart] === 0x2f) {
      const b1 = buf[payloadStart + 1];
      const b2 = buf[payloadStart + 2];
      const b3 = buf[payloadStart + 3];
      const b4 = buf[payloadStart + 4];
      width = 1 + (b1 | ((b2 & 0x3f) << 8));
      height = 1 + (((b2 & 0xc0) >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10));
    }

    // RIFF chunks are padded to even sizes
    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadStart + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  const isAnimated = hasVp8xAnimFlag || hasAnimChunk || anmfCount >= 2;
  return {
    isWebp: true,
    width,
    height,
    isAnimated,
    frameCount: isAnimated ? (anmfCount > 0 ? anmfCount : undefined) : 1,
  };
}

function parsePngOrApngBuffer(buf: Buffer): {
  isPng: boolean;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount?: number;
} {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    return { isPng: false, isAnimated: false };
  }

  let offset = 8;
  let width: number | undefined;
  let height: number | undefined;
  let isAnimated = false;
  let frameCount: number | undefined;

  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const payloadStart = offset + 8;

    if (chunkType === 'IHDR' && payloadStart + 8 <= buf.length) {
      width = buf.readUInt32BE(payloadStart);
      height = buf.readUInt32BE(payloadStart + 4);
    } else if (chunkType === 'acTL' && payloadStart + 4 <= buf.length) {
      const numFrames = buf.readUInt32BE(payloadStart);
      if (numFrames > 1) {
        isAnimated = true;
        frameCount = numFrames;
      }
    } else if (chunkType === 'IDAT' || chunkType === 'IEND') {
      // acTL must appear before IDAT per APNG spec
      break;
    }

    const nextOffset = payloadStart + chunkLen + 4;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  return { isPng: true, width, height, isAnimated, frameCount };
}

function parseJpegDimensions(buf: Buffer): { isJpeg: boolean; width?: number; height?: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { isJpeg: false };
  }

  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { isJpeg: true, width, height };
    }
    offset += segLen;
  }

  return { isJpeg: true };
}

function isWebmBuffer(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  const ebmlMagic = buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  if (!ebmlMagic) return false;
  return buf.subarray(0, 64).toString('latin1').includes('webm');
}

function isMp4OrMovBuffer(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  return buf.subarray(4, 8).toString('ascii') === 'ftyp';
}

export function analyzeMediaBuffer(
  buf: Buffer,
  declaredMimeType = '',
  declaredExtension = ''
): {
  detectedMimeType?: string;
  detectedExtension?: string;
  width?: number;
  height?: number;
  isAnimated: boolean;
  frameCount?: number;
  mediaFormat: MediaFormat;
} {
  const cleanMime = declaredMimeType.split(';')[0].trim().toLowerCase();
  const cleanExt = declaredExtension.replace('.', '').toLowerCase();

  // 1. GIF87a / GIF89a
  const gif = parseGifBuffer(buf);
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

  // 2. WebP (static or animated VP8X/ANIM/ANMF)
  const webp = parseWebpBuffer(buf);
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

  // 3. PNG / APNG
  const png = parsePngOrApngBuffer(buf);
  if (png.isPng) {
    return {
      detectedMimeType: png.isAnimated
        ? cleanMime === 'image/apng'
          ? 'image/apng'
          : cleanMime || 'image/apng'
        : 'image/png',
      detectedExtension: png.isAnimated ? (cleanExt === 'png' && cleanMime === 'image/png' ? 'png' : 'apng') : 'png',
      width: png.width,
      height: png.height,
      isAnimated: png.isAnimated,
      frameCount: png.isAnimated ? png.frameCount : 1,
      mediaFormat: png.isAnimated ? 'apng' : 'static-image',
    };
  }

  // 4. JPEG
  const jpeg = parseJpegDimensions(buf);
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

  // 5. Video containers
  if (isWebmBuffer(buf) || cleanMime === 'video/webm' || cleanExt === 'webm') {
    return {
      detectedMimeType: 'video/webm',
      detectedExtension: 'webm',
      isAnimated: true,
      mediaFormat: 'video',
    };
  }

  if (isMp4OrMovBuffer(buf) || cleanMime.startsWith('video/') || ['mp4', 'mov', 'm4v', 'ogv'].includes(cleanExt)) {
    const ext = inferExtensionFromMime(cleanMime) || cleanExt || 'mp4';
    return {
      detectedMimeType: cleanMime.startsWith('video/') ? cleanMime : `video/${ext === 'mov' ? 'quicktime' : 'mp4'}`,
      detectedExtension: ext,
      isAnimated: true,
      mediaFormat: 'video',
    };
  }

  // 6. SVG text signature check (avoid misidentifying HTML error pages containing inline <svg>)
  const headText = buf.subarray(0, Math.min(buf.length, 64 * 1024)).toString('utf8').trimStart().toLowerCase();
  const looksLikeHtml = headText.startsWith('<!doctype html') || headText.startsWith('<html');
  if (!looksLikeHtml && (cleanMime === 'image/svg+xml' || (headText.includes('<svg') && (headText.startsWith('<svg') || headText.startsWith('<?xml') || headText.includes('http://www.w3.org/2000/svg'))))) {
    const hasSvgAnim = /<animate|<animatetransform|<animatemotion|<set\b|@keyframes|animation:|<script/i.test(headText);
    return {
      detectedMimeType: 'image/svg+xml',
      detectedExtension: 'svg',
      isAnimated: hasSvgAnim,
      mediaFormat: 'svg',
    };
  }

  return {
    detectedMimeType: cleanMime && cleanMime !== 'application/octet-stream' && cleanMime !== 'binary/octet-stream' ? cleanMime : undefined,
    detectedExtension: inferExtensionFromMime(cleanMime) || cleanExt || undefined,
    isAnimated: false,
    mediaFormat: cleanMime === 'image/webp' ? 'static-webp' : cleanMime.startsWith('image/') ? 'static-image' : 'unknown',
  };
}

export async function probeMediaUrl(
  rawUrl: string,
  options?: { referer?: string }
): Promise<MediaProbeResult | null> {
  // Handle built-in sample assets cleanly without an outbound HTTP roundtrip
  if (rawUrl.startsWith('/api/sample/')) {
    const assetName = rawUrl.split('?')[0].split('#')[0].slice('/api/sample/'.length);
    const sample = getSampleAsset(assetName);
    if (!sample) return null;
    const ext = path.extname(sample.filename).replace('.', '').toLowerCase();
    const analysis = analyzeMediaBuffer(sample.buffer.subarray(0, MAX_PROBE_BYTES), sample.mimeType, ext);
    return {
      finalUrl: rawUrl,
      mimeType: analysis.detectedMimeType || sample.mimeType,
      extension: ext || analysis.detectedExtension || inferExtensionFromMime(sample.mimeType) || 'bin',
      filename: sample.filename,
      sizeBytes: sample.buffer.length,
      width: analysis.width,
      height: analysis.height,
      isAnimated: analysis.isAnimated,
      frameCount: analysis.frameCount,
      mediaFormat: analysis.mediaFormat,
    };
  }

  try {
    // Use neutral Accept: */* so CDNs return the true master image instead of transcoding to lossy WebP/AVIF.
    const acceptHeader = '*/*';
    const baseHeaders: Record<string, string> = {
      Accept: acceptHeader,
    };
    if (options?.referer && /^https?:\/\//i.test(options.referer)) {
      baseHeaders.Referer = options.referer.replace(/[\r\n]/g, '').slice(0, 1024);
    }
    let { response, finalUrl } = await safeFetchWithRedirects(rawUrl, {
      method: 'GET',
      headers: {
        ...baseHeaders,
        Range: `bytes=0-${MAX_PROBE_BYTES - 1}`,
      },
      timeoutMs: 4500,
    });

    if ([405, 416, 501].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      const retry = await safeFetchWithRedirects(rawUrl, {
        method: 'GET',
        headers: baseHeaders,
        timeoutMs: 4500,
      });
      response = retry.response;
      finalUrl = retry.finalUrl;
    }

    if ([401, 403, 407, 451].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return {
        finalUrl,
        mimeType: 'application/octet-stream',
        extension: 'bin',
        isAnimated: false,
        mediaFormat: 'unknown',
        accessRestricted: true,
        statusCode: response.status,
      };
    }

    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    const headerMime = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const cdName = parseContentDispositionFilename(response.headers.get('content-disposition'));
    const urlExt = path.extname(new URL(finalUrl).pathname).replace('.', '').toLowerCase();

    const contentRange = response.headers.get('content-range');
    const contentLengthHeader = Number(response.headers.get('content-length') || '0');
    let sizeBytes: number | undefined;
    if (contentRange) {
      const match = /\/(\d+)$/.exec(contentRange);
      if (match?.[1]) sizeBytes = Number(match[1]);
    } else if (Number.isFinite(contentLengthHeader) && contentLengthHeader > 0) {
      sizeBytes = contentLengthHeader;
    }

    // Read only up to MAX_PROBE_BYTES from the stream
    const chunks: Uint8Array[] = [];
    let readBytes = 0;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        while (readBytes < MAX_PROBE_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            const needed = MAX_PROBE_BYTES - readBytes;
            const slice = value.byteLength > needed ? value.subarray(0, needed) : value;
            chunks.push(slice);
            readBytes += slice.byteLength;
            if (readBytes >= MAX_PROBE_BYTES) {
              await reader.cancel().catch(() => {});
              break;
            }
          }
        }
      } catch {
        // Ignore stream termination errors during bounded probe
      }
    }

    let headBuf = Buffer.concat(chunks);
    let analysis = analyzeMediaBuffer(headBuf, headerMime, urlExt);

    // If initial 64 KB reveals an animated WebP/GIF container that continues past 64 KB (<= 4 MB),
    // read the full container up to 4 MB so frameCount (e.g. 9 frames) is counted accurately.
    const needsFullFrameScan =
      (analysis.mediaFormat === 'animated-webp' || analysis.mediaFormat === 'animated-gif') &&
      headBuf.length >= MAX_PROBE_BYTES &&
      (!sizeBytes || sizeBytes <= MAX_ANIM_FRAME_PROBE_BYTES);

    if (needsFullFrameScan) {
      try {
        const fullFetch = await safeFetchWithRedirects(finalUrl, {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Range: `bytes=0-${MAX_ANIM_FRAME_PROBE_BYTES - 1}`,
          },
          timeoutMs: 8000,
        });
        if (fullFetch.response.ok || fullFetch.response.status === 206) {
          const fullChunks: Uint8Array[] = [];
          let fullBytes = 0;
          const fullReader = fullFetch.response.body?.getReader();
          if (fullReader) {
            try {
              while (fullBytes < MAX_ANIM_FRAME_PROBE_BYTES) {
                const { done, value } = await fullReader.read();
                if (done) break;
                if (value) {
                  const needed = MAX_ANIM_FRAME_PROBE_BYTES - fullBytes;
                  const slice = value.byteLength > needed ? value.subarray(0, needed) : value;
                  fullChunks.push(slice);
                  fullBytes += slice.byteLength;
                  if (fullBytes >= MAX_ANIM_FRAME_PROBE_BYTES) {
                    await fullReader.cancel().catch(() => {});
                    break;
                  }
                }
              }
            } catch {
              // Ignore stream cancel error
            }
          }
          const fullBuf = Buffer.concat(fullChunks);
          if (fullBuf.length > headBuf.length) {
            headBuf = fullBuf;
            analysis = analyzeMediaBuffer(headBuf, headerMime, urlExt);
          }
        } else {
          await fullFetch.response.body?.cancel().catch(() => {});
        }
      } catch {
        // Keep initial 64 KB analysis if secondary bounded scan fails
      }
    }
    const effectiveMime =
      headerMime !== 'application/octet-stream' && headerMime
        ? analysis.detectedMimeType && analysis.mediaFormat === 'apng' && headerMime === 'image/png'
          ? 'image/png'
          : analysis.detectedMimeType || headerMime
        : analysis.detectedMimeType || headerMime;

    const effectiveExt =
      analysis.detectedExtension || inferExtensionFromMime(effectiveMime) || urlExt || 'bin';

    return {
      finalUrl,
      mimeType: effectiveMime,
      extension: effectiveExt,
      filename: cdName || undefined,
      sizeBytes,
      width: analysis.width,
      height: analysis.height,
      isAnimated: analysis.isAnimated,
      frameCount: analysis.frameCount,
      mediaFormat: analysis.mediaFormat,
    };
  } catch {
    return null;
  }
}
