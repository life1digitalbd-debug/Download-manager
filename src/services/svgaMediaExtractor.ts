import { authFetch } from './privateAuth';
import {
  encodeSvga20Binary,
  isValidSvgaBytes,
  parseSvgaBinary,
  sanitizeSvgaFilename,
  type ParsedSvgaMovie,
  type SvgaEncodeAudioInput,
} from './svgaEncoder';

export type SvgaSizePreset =
  | 'original'
  | 'fullscreen-720'
  | 'fullscreen-1080'
  | 'square-512'
  | 'avatar-360'
  | 'custom';

export type SvgaFitMode = 'contain' | 'cover' | 'stretch';
export type SvgaQualityPreset = 'compact' | 'balanced' | 'high';
export type SvgaFrameFormat = 'auto' | 'png' | 'jpeg';

export interface SvgaConversionConfig {
  filename: string;
  fps?: number;
  sizePreset?: SvgaSizePreset;
  targetWidth?: number;
  targetHeight?: number;
  fitMode?: SvgaFitMode;
  qualityPreset?: SvgaQualityPreset;
  frameFormat?: SvgaFrameFormat;
  includeAudio?: boolean;
  maxDimension?: number;
  maxFrames?: number;
  referer?: string;
  onProgress?: (percent: number, stage: string) => void;
}

export interface SvgaConversionOutput {
  filename: string;
  svgaBytes: Uint8Array;
  movie: ParsedSvgaMovie;
  sourceKind: 'svga' | 'animated-image' | 'static-image' | 'video' | 'svg';
  wasPassthrough: boolean;
  compressionSummary: string;
  audioIncluded: boolean;
  audioDurationMs?: number;
  audioByteLength?: number;
  audioNote?: string;
}

interface ResolvedRenderOptions {
  sizePreset: SvgaSizePreset;
  targetWidth?: number;
  targetHeight?: number;
  fitMode: SvgaFitMode;
  qualityPreset: SvgaQualityPreset;
  frameFormat: SvgaFrameFormat;
  includeAudio: boolean;
  maxDimension: number;
  maxFrames: number;
}

function clampDim(val: number | undefined, fallback: number): number {
  const n = Math.round(Number(val) || fallback);
  return Math.max(64, Math.min(1920, n));
}

function resolveRenderOptions(config: SvgaConversionConfig): ResolvedRenderOptions {
  const qualityPreset: SvgaQualityPreset = config.qualityPreset || 'balanced';
  const defaultFrames = qualityPreset === 'compact' ? 28 : qualityPreset === 'high' ? 54 : 36;
  const defaultMaxDim = qualityPreset === 'compact' ? 540 : qualityPreset === 'high' ? 1080 : 720;
  const maxFrames = Math.max(1, Math.min(120, Math.round(config.maxFrames || defaultFrames)));
  const sizePreset: SvgaSizePreset = config.sizePreset || 'original';
  const fitMode: SvgaFitMode =
    config.fitMode ||
    (sizePreset === 'fullscreen-720' || sizePreset === 'fullscreen-1080' ? 'cover' : 'contain');
  const frameFormat: SvgaFrameFormat =
    config.frameFormat === 'png' || config.frameFormat === 'jpeg' ? config.frameFormat : 'auto';

  return {
    sizePreset,
    targetWidth: config.targetWidth,
    targetHeight: config.targetHeight,
    fitMode,
    qualityPreset,
    frameFormat,
    includeAudio: config.includeAudio !== false,
    maxDimension: Math.max(64, Math.min(1920, Math.round(config.maxDimension || defaultMaxDim))),
    maxFrames,
  };
}

export function resolveOutputCanvasSize(
  sourceW: number,
  sourceH: number,
  opts: ResolvedRenderOptions
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(sourceW || 512));
  const safeH = Math.max(1, Math.round(sourceH || 512));

  switch (opts.sizePreset) {
    case 'fullscreen-720':
      return { width: 720, height: 1280 };
    case 'fullscreen-1080':
      return { width: 1080, height: 1920 };
    case 'square-512':
      return { width: 512, height: 512 };
    case 'avatar-360':
      return { width: 360, height: 360 };
    case 'custom':
      return {
        width: clampDim(opts.targetWidth, safeW),
        height: clampDim(opts.targetHeight, safeH),
      };
    case 'original':
    default: {
      const cap = opts.maxDimension;
      if (safeW <= cap && safeH <= cap) {
        return { width: safeW, height: safeH };
      }
      const scale = cap / Math.max(safeW, safeH);
      return {
        width: Math.max(1, Math.round(safeW * scale)),
        height: Math.max(1, Math.round(safeH * scale)),
      };
    }
  }
}

function drawFittedSource(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  fitMode: SvgaFitMode
): void {
  ctx.clearRect(0, 0, dstW, dstH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);

  if (fitMode === 'stretch' || (safeSrcW === dstW && safeSrcH === dstH)) {
    ctx.drawImage(source, 0, 0, dstW, dstH);
    return;
  }

  const scale =
    fitMode === 'cover'
      ? Math.max(dstW / safeSrcW, dstH / safeSrcH)
      : Math.min(dstW / safeSrcW, dstH / safeSrcH);

  const drawW = safeSrcW * scale;
  const drawH = safeSrcH * scale;
  const dx = (dstW - drawW) / 2;
  const dy = (dstH - drawH) / 2;
  ctx.drawImage(source, dx, dy, drawW, drawH);
}

function analyzeAndOptimizeTransparentCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  qualityPreset: SvgaQualityPreset
): boolean {
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const totalPixels = width * height;
  // Sparse scan checks transparency ~16x faster than full per-pixel pass using the single fetched buffer
  const stride = totalPixels > 250_000 ? 64 : 16;
  let hasTransparency = false;
  for (let i = 3; i < data.length; i += stride) {
    if (data[i] < 250) {
      hasTransparency = true;
      break;
    }
  }
  if (!hasTransparency) {
    return false;
  }

  const rgbStep = qualityPreset === 'compact' ? 16 : qualityPreset === 'balanced' ? 8 : 2;
  const alphaStep = qualityPreset === 'compact' ? 12 : qualityPreset === 'balanced' ? 6 : 2;
  let modified = false;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a <= 3) {
      if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || a !== 0) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
        modified = true;
      }
      continue;
    }
    if (a >= 252 && a !== 255) {
      data[i + 3] = 255;
      modified = true;
    } else if (alphaStep > 1) {
      const qa = Math.min(255, Math.round(a / alphaStep) * alphaStep);
      if (qa !== a) {
        data[i + 3] = qa;
        modified = true;
      }
    }
    if (rgbStep > 1) {
      const qr = Math.min(255, Math.round(data[i] / rgbStep) * rgbStep);
      const qg = Math.min(255, Math.round(data[i + 1] / rgbStep) * rgbStep);
      const qb = Math.min(255, Math.round(data[i + 2] / rgbStep) * rgbStep);
      if (qr !== data[i] || qg !== data[i + 1] || qb !== data[i + 2]) {
        data[i] = qr;
        data[i + 1] = qg;
        data[i + 2] = qb;
        modified = true;
      }
    }
  }

  if (modified) {
    ctx.putImageData(imgData, 0, 0);
  }
  return true;
}

async function encodeCanvasFrameOptimized(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  qualityPreset: SvgaQualityPreset,
  frameFormat: SvgaFrameFormat,
  knownOpaque = false,
  forcePng = false
): Promise<{ bytes: Uint8Array; codec: 'JPEG' | 'PNG' }> {
  // Universal SVGA 2.0 compatibility: 'auto' encodes PNG frames so external upload sites,
  // gift apps, and auto-captured thumbnailers never fail on JPEG images inside MovieEntity.images.
  // JPEG is used only when explicitly requested via frameFormat === 'jpeg'.
  const useJpeg = !forcePng && frameFormat === 'jpeg';

  // Single getImageData pass detects transparency AND optimizes alpha pixels in-place when needed
  if (!useJpeg && !forcePng && !knownOpaque) {
    analyzeAndOptimizeTransparentCanvas(ctx, canvas.width, canvas.height, qualityPreset);
  }

  const targetMime = useJpeg ? 'image/jpeg' : 'image/png';
  const jpegQuality =
    qualityPreset === 'compact' ? 0.72 : qualityPreset === 'high' ? 0.94 : 0.86;

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), targetMime, useJpeg ? jpegQuality : undefined);
  });

  if (!blob) {
    throw new Error('Browser could not encode SVGA frame pixels.');
  }

  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    codec: useJpeg ? 'JPEG' : 'PNG',
  };
}

function summarizeFrameCodecs(codecs: Array<'JPEG' | 'PNG'>, audioSuffix?: string): string {
  const jpegCount = codecs.filter((c) => c === 'JPEG').length;
  const pngCount = codecs.filter((c) => c === 'PNG').length;
  let base: string;
  if (jpegCount > 0 && pngCount === 0) {
    base = 'Compact JPEG frames (opaque only)';
  } else if (pngCount > 0 && jpegCount === 0) {
    base = 'Universal PNG frames (gift logo & app compatible)';
  } else {
    base = `Hybrid ${pngCount} PNG + ${jpegCount} JPEG frames`;
  }
  return audioSuffix ? `${base} + ${audioSuffix}` : base;
}

async function extractVideoAudioFromBlob(
  blob: Blob,
  filename: string,
  qualityPreset: SvgaQualityPreset
): Promise<{ mp3Bytes: Uint8Array; durationMs: number } | { none: true; note: string }> {
  try {
    const bitrate = qualityPreset === 'compact' ? 48 : qualityPreset === 'high' ? 96 : 64;
    const extMatch = filename.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch?.[1]?.toLowerCase() || 'mp4';
    const rawMime = (blob.type || '').split(';')[0].trim().toLowerCase();
    const contentTypeHeader =
      rawMime.startsWith('video/') || rawMime === 'application/mp4' || rawMime === 'application/x-matroska'
        ? rawMime
        : 'application/octet-stream';
    const res = await authFetch(
      `/api/svga/extract-audio?ext=${encodeURIComponent(ext)}&bitrate=${bitrate}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': contentTypeHeader,
        },
        body: blob,
      }
    );
    if (!res.ok) {
      let detail = `Audio extraction failed (HTTP ${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore non-JSON body
      }
      return { none: true, note: detail };
    }
    const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
    if (contentType.includes('audio/mpeg')) {
      const mp3Bytes = new Uint8Array(await res.arrayBuffer());
      const durationMs = Number(res.headers.get('X-Audio-Duration-Ms') || '0') || 0;
      if (mp3Bytes.length >= 64) {
        return { mp3Bytes, durationMs };
      }
    }
    return { none: true, note: 'No audio track found in source video' };
  } catch (err) {
    return {
      none: true,
      note: err instanceof Error ? err.message : 'Audio extraction failed',
    };
  }
}

async function extractVideoAudioFromUrl(
  videoUrl: string,
  referer: string | undefined,
  qualityPreset: SvgaQualityPreset
): Promise<{ mp3Bytes: Uint8Array; durationMs: number } | { none: true; note: string }> {
  try {
    const bitrate = qualityPreset === 'compact' ? 48 : qualityPreset === 'high' ? 96 : 64;
    const res = await authFetch('/api/svga/extract-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: videoUrl, referer, bitrateKbps: bitrate }),
    });
    if (!res.ok) {
      let detail = `Audio extraction failed (HTTP ${res.status})`;
      try {
        const errJson = (await res.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore non-JSON body
      }
      return { none: true, note: detail };
    }
    const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
    if (contentType.includes('audio/mpeg')) {
      const mp3Bytes = new Uint8Array(await res.arrayBuffer());
      const durationMs = Number(res.headers.get('X-Audio-Duration-Ms') || '0') || 0;
      if (mp3Bytes.length >= 64) {
        return { mp3Bytes, durationMs };
      }
    }
    return { none: true, note: 'No audio track found in source video' };
  } catch (err) {
    return {
      none: true,
      note: err instanceof Error ? err.message : 'Audio extraction failed',
    };
  }
}

async function extractAnimatedImageFramesWithDecoder(
  bytes: Uint8Array,
  mimeType: string,
  opts: ResolvedRenderOptions,
  overrideFps?: number,
  onProgress?: (percent: number, stage: string) => void
): Promise<{
  frames: Uint8Array[];
  codecs: Array<'JPEG' | 'PNG'>;
  width: number;
  height: number;
  fps: number;
} | null> {
  const DecoderCtor = (
    window as unknown as {
      ImageDecoder?: new (init: { data: BufferSource; type: string }) => {
        tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
        decode: (opts: { frameIndex: number }) => Promise<{
          image: {
            displayWidth: number;
            displayHeight: number;
            duration?: number;
            close: () => void;
          };
        }>;
        close: () => void;
      };
    }
  ).ImageDecoder;

  if (!DecoderCtor) return null;

  let decoder: InstanceType<typeof DecoderCtor> | null = null;
  try {
    const decoderBuffer: BufferSource =
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
    decoder = new DecoderCtor({
      data: decoderBuffer,
      type: mimeType,
    });
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const totalCount = Math.max(1, track?.frameCount || 1);
    const step = totalCount > opts.maxFrames ? totalCount / opts.maxFrames : 1;
    const sampleIndices: number[] = [];
    for (let i = 0; i < totalCount && sampleIndices.length < opts.maxFrames; i += step) {
      const idx = Math.min(totalCount - 1, Math.floor(i));
      if (sampleIndices[sampleIndices.length - 1] !== idx) {
        sampleIndices.push(idx);
      }
    }
    if (sampleIndices.length === 0) sampleIndices.push(0);

    const encodedFrames: Uint8Array[] = [];
    const codecs: Array<'JPEG' | 'PNG'> = [];
    let outW = 0;
    let outH = 0;
    let durationSumUs = 0;
    let durationCount = 0;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    for (let i = 0; i < sampleIndices.length; i += 1) {
      const idx = sampleIndices[i];
      const decoded = await decoder.decode({ frameIndex: idx });
      const frame = decoded.image;
      try {
        if (outW === 0 || outH === 0) {
          const resolved = resolveOutputCanvasSize(frame.displayWidth, frame.displayHeight, opts);
          outW = resolved.width;
          outH = resolved.height;
          canvas.width = outW;
          canvas.height = outH;
        }
        if (frame.duration && frame.duration > 0) {
          durationSumUs += frame.duration * step;
          durationCount += 1;
        }
        drawFittedSource(
          ctx,
          frame as unknown as CanvasImageSource,
          frame.displayWidth,
          frame.displayHeight,
          outW,
          outH,
          opts.fitMode
        );
        const encoded = await encodeCanvasFrameOptimized(canvas, ctx, opts.qualityPreset, opts.frameFormat);
        encodedFrames.push(encoded.bytes);
        codecs.push(encoded.codec);
      } finally {
        frame.close();
      }
      if (onProgress) {
        const pct = 20 + Math.round(((i + 1) / sampleIndices.length) * 55);
        onProgress(pct, `Optimizing frame ${i + 1} of ${sampleIndices.length}...`);
      }
    }

    const avgUs = durationCount > 0 ? durationSumUs / durationCount : 66_667;
    const detectedFps = Math.max(4, Math.min(45, Math.round(1_000_000 / Math.max(20_000, avgUs))));
    return {
      frames: encodedFrames,
      codecs,
      width: outW,
      height: outH,
      fps: overrideFps && overrideFps > 0 ? overrideFps : detectedFps,
    };
  } catch {
    return null;
  } finally {
    try {
      decoder?.close();
    } catch {
      // ignore
    }
  }
}

async function rasterizeImageBlob(
  blob: Blob,
  opts: ResolvedRenderOptions,
  fps: number,
  sampleAnimatedSvg = false,
  onProgress?: (percent: number, stage: string) => void
): Promise<{
  frames: Uint8Array[];
  codecs: Array<'JPEG' | 'PNG'>;
  width: number;
  height: number;
  fps: number;
}> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image for SVGA conversion.'));
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || 512;
    const naturalH = img.naturalHeight || 512;
    const resolved = resolveOutputCanvasSize(naturalW, naturalH, opts);

    const canvas = document.createElement('canvas');
    canvas.width = resolved.width;
    canvas.height = resolved.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    if (!sampleAnimatedSvg) {
      onProgress?.(60, 'Optimizing frame for SVGA 2.0...');
      drawFittedSource(ctx, img, naturalW, naturalH, resolved.width, resolved.height, opts.fitMode);
      const encoded = await encodeCanvasFrameOptimized(canvas, ctx, opts.qualityPreset, opts.frameFormat);
      return {
        frames: [encoded.bytes],
        codecs: [encoded.codec],
        width: resolved.width,
        height: resolved.height,
        fps,
      };
    }

    const captureCount = Math.min(opts.maxFrames, Math.min(24, Math.max(8, fps)));
    const intervalMs = Math.max(35, Math.round(1000 / Math.min(fps, 15)));
    const frames: Uint8Array[] = [];
    const codecs: Array<'JPEG' | 'PNG'> = [];
    for (let i = 0; i < captureCount; i += 1) {
      const frameStart = performance.now();
      drawFittedSource(ctx, img, naturalW, naturalH, resolved.width, resolved.height, opts.fitMode);
      const encoded = await encodeCanvasFrameOptimized(canvas, ctx, opts.qualityPreset, opts.frameFormat);
      frames.push(encoded.bytes);
      codecs.push(encoded.codec);
      onProgress?.(
        25 + Math.round(((i + 1) / captureCount) * 50),
        `Capturing SVG animation frame ${i + 1}/${captureCount}...`
      );
      if (i < captureCount - 1) {
        const elapsed = performance.now() - frameStart;
        const remainingDelay = Math.max(0, Math.round(intervalMs - elapsed));
        if (remainingDelay > 0) {
          await new Promise((r) => window.setTimeout(r, remainingDelay));
        } else {
          await new Promise((r) => window.setTimeout(r, 0));
        }
      }
    }
    return {
      frames,
      codecs,
      width: resolved.width,
      height: resolved.height,
      fps: Math.min(fps, 15),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function extractVideoFrames(
  videoUrl: string,
  opts: ResolvedRenderOptions,
  requestedFps: number,
  onProgress?: (percent: number, stage: string) => void
): Promise<{
  frames: Uint8Array[];
  codecs: Array<'JPEG' | 'PNG'>;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = videoUrl;

  return new Promise<{
    frames: Uint8Array[];
    codecs: Array<'JPEG' | 'PNG'>;
    width: number;
    height: number;
    fps: number;
    durationSec: number;
  }>((resolveAll, rejectAll) => {
    void (async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => reject(new Error('Timed out loading video metadata.')), 20_000);
          const cleanup = () => {
            window.clearTimeout(timer);
            video.onloadeddata = null;
            video.onerror = null;
          };
          video.onloadeddata = () => {
            cleanup();
            resolve();
          };
          video.onerror = () => {
            cleanup();
            reject(new Error('Could not decode video stream for SVGA conversion.'));
          };
          video.load();
        });

        // Ensure first decoded frame is painted cleanly before seeking (prevents blank/black gift logo frame 0)
        if (video.readyState < 2) {
          await new Promise<void>((resolve) => {
            const t = window.setTimeout(resolve, 600);
            video.addEventListener(
              'canplay',
              () => {
                window.clearTimeout(t);
                resolve();
              },
              { once: true }
            );
          });
        }

        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 2.5;
        const targetFps = Math.max(6, Math.min(30, requestedFps || 15));
        const rawFrameTotal = Math.max(1, Math.round(duration * targetFps));
        const sampleCount = Math.min(opts.maxFrames, rawFrameTotal);
        const effectiveFps = Math.max(4, Math.min(30, Math.round(sampleCount / duration)));

        const srcW = video.videoWidth || 512;
        const srcH = video.videoHeight || 512;
        const resolved = resolveOutputCanvasSize(srcW, srcH, opts);
        const canvas = document.createElement('canvas');
        canvas.width = resolved.width;
        canvas.height = resolved.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Canvas 2D context unavailable.');

        const frames: Uint8Array[] = [];
        const codecs: Array<'JPEG' | 'PNG'> = [];
        for (let i = 0; i < sampleCount; i += 1) {
          // Slight positive offset on frame 0 avoids black fade-in edge cases on some MP4 containers
          const t =
            sampleCount === 1
              ? Math.min(duration * 0.1, 0.08)
              : Math.min(Math.max(0, duration - 0.03), (i / sampleCount) * duration);

          const needsSeek = Math.abs(video.currentTime - t) >= 0.008 || video.readyState < 2;
          if (needsSeek) {
            await new Promise<void>((resolve) => {
              const timeout = window.setTimeout(resolve, 1400);
              const onSeeked = () => {
                window.clearTimeout(timeout);
                video.removeEventListener('seeked', onSeeked);
                resolve();
              };
              video.addEventListener('seeked', onSeeked, { once: true });
              try {
                video.currentTime = t;
              } catch {
                window.clearTimeout(timeout);
                video.removeEventListener('seeked', onSeeked);
                resolve();
              }
            });
          }

          drawFittedSource(ctx, video, srcW, srcH, resolved.width, resolved.height, opts.fitMode);
          const encoded = await encodeCanvasFrameOptimized(
            canvas,
            ctx,
            opts.qualityPreset,
            opts.frameFormat,
            true,
            i === 0 && opts.frameFormat === 'auto' // Always PNG for Frame 0 gift icon/logo
          );
          frames.push(encoded.bytes);
          codecs.push(encoded.codec);
          onProgress?.(
            20 + Math.round(((i + 1) / sampleCount) * 52),
            `Encoding video frame ${i + 1} of ${sampleCount}...`
          );
        }

        resolveAll({
          frames,
          codecs,
          width: resolved.width,
          height: resolved.height,
          fps: effectiveFps,
          durationSec: duration,
        });
      } catch (err) {
        rejectAll(err);
      }
    })();
  });
}

export async function convertBlobToSvga(
  blob: Blob,
  config: SvgaConversionConfig
): Promise<SvgaConversionOutput> {
  const opts = resolveRenderOptions(config);
  const targetFps = Math.max(1, Math.min(30, config.fps || 15));
  const outFilename = sanitizeSvgaFilename(config.filename);

  config.onProgress?.(8, 'Inspecting media stream...');
  const rawBytes = new Uint8Array(await blob.arrayBuffer());

  // 1. Passthrough if already valid SVGA 2.0 / 1.x
  if (isValidSvgaBytes(rawBytes)) {
    const movie = parseSvgaBinary(rawBytes);
    config.onProgress?.(90, 'Verified original SVGA binary...');
    config.onProgress?.(100, 'SVGA ready.');
    return {
      filename: outFilename,
      svgaBytes: rawBytes,
      movie,
      sourceKind: 'svga',
      wasPassthrough: true,
      compressionSummary: 'Original SVGA binary preserved',
      audioIncluded: movie.audioKeys.length > 0,
    };
  }

  const mime = (blob.type || '').split(';')[0].trim().toLowerCase();

  // 2. Video blob: try fast single-pass native server converter first (parallel frames + exact MP3 audio)
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|ogv|m4v|mkv)$/i.test(config.filename)) {
    let serverFallbackError: string | undefined;
    try {
      config.onProgress?.(20, 'Fast encoding frames & MP3 audio...');
      const extMatch = config.filename.match(/\.([a-z0-9]+)$/i);
      const ext = extMatch?.[1]?.toLowerCase() || 'mp4';
      const qs = new URLSearchParams({
        ext,
        fps: String(targetFps),
        sizePreset: opts.sizePreset,
        fitMode: opts.fitMode,
        qualityPreset: opts.qualityPreset,
        frameFormat: opts.frameFormat,
        includeAudio: String(opts.includeAudio),
      });
      if (opts.sizePreset === 'custom') {
        if (opts.targetWidth) qs.set('targetWidth', String(opts.targetWidth));
        if (opts.targetHeight) qs.set('targetHeight', String(opts.targetHeight));
      }
      const contentTypeHeader =
        mime.startsWith('video/') || mime === 'application/mp4' || mime === 'application/x-matroska'
          ? mime
          : 'application/octet-stream';

      const srvRes = await authFetch(`/api/svga/convert-video?${qs.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': contentTypeHeader },
        body: blob,
      });

      if (srvRes.ok && (srvRes.headers.get('Content-Type') || '').includes('application/x-svga')) {
        config.onProgress?.(85, 'Reading verified SVGA 2.0 binary...');
        const svgaBytes = new Uint8Array(await srvRes.arrayBuffer());
        const movie = parseSvgaBinary(svgaBytes);
        const audioIncluded = srvRes.headers.get('X-Svga-Has-Audio') === 'true' || movie.audioKeys.length > 0;
        const audioDurationMs = Number(srvRes.headers.get('X-Svga-Audio-Duration-Ms') || '0') || undefined;
        const audioByteLength = Number(srvRes.headers.get('X-Svga-Audio-Bytes') || '0') || undefined;
        const summaryRaw = srvRes.headers.get('X-Svga-Summary');
        const audioNoteRaw = srvRes.headers.get('X-Svga-Audio-Note');
        config.onProgress?.(100, 'SVGA ready.');
        return {
          filename: outFilename,
          svgaBytes,
          movie,
          sourceKind: 'video',
          wasPassthrough: false,
          compressionSummary: summaryRaw ? decodeURIComponent(summaryRaw) : 'Fast optimized SVGA 2.0',
          audioIncluded,
          audioDurationMs,
          audioByteLength,
          audioNote: audioNoteRaw ? decodeURIComponent(audioNoteRaw) : undefined,
        };
      }
      try {
        const errBody = (await srvRes.json()) as { error?: string };
        serverFallbackError = errBody?.error || `Server converter returned HTTP ${srvRes.status}`;
      } catch {
        serverFallbackError = `Server converter returned HTTP ${srvRes.status}`;
      }
    } catch (err) {
      serverFallbackError = err instanceof Error ? err.message : 'Server converter unavailable';
      // Fall back gracefully to browser-side conversion (e.g. offline Android WebView)
    }

    const objectUrl = URL.createObjectURL(blob);
    try {
      const audioPromise = opts.includeAudio
        ? extractVideoAudioFromBlob(blob, config.filename, opts.qualityPreset)
        : Promise.resolve({ none: true as const, note: 'Audio disabled by user' });

      const extracted = await extractVideoFrames(objectUrl, opts, targetFps, config.onProgress);

      let audios: SvgaEncodeAudioInput[] = [];
      let audioIncluded = false;
      let audioDurationMs: number | undefined;
      let audioByteLength: number | undefined;
      let audioNote: string | undefined;
      let audioSummary: string | undefined;

      // Align fps strictly with video duration when audio is embedded so playback stays in sync
      const alignedFps =
        opts.includeAudio && extracted.durationSec > 0
          ? Math.max(1, Math.min(30, Math.round(extracted.frames.length / extracted.durationSec)))
          : config.fps || extracted.fps;
      const svgaDurationMs = Math.max(100, Math.round((extracted.frames.length / Math.max(1, alignedFps)) * 1000));

      if (opts.includeAudio) {
        config.onProgress?.(78, 'Extracting MP3 audio track...');
        const audioRes = await audioPromise;
        if ('mp3Bytes' in audioRes) {
          audioIncluded = true;
          audioByteLength = audioRes.mp3Bytes.byteLength;
          const rawAudioMs = audioRes.durationMs || Math.round(extracted.durationSec * 1000);
          audioDurationMs = Math.min(Math.max(100, rawAudioMs), svgaDurationMs);
          const audioEndFrame = Math.max(
            1,
            Math.min(extracted.frames.length, Math.round((audioDurationMs / svgaDurationMs) * extracted.frames.length))
          );
          audios = [
            {
              key: 'audio_0',
              mp3Bytes: audioRes.mp3Bytes,
              startFrame: 0,
              endFrame: audioEndFrame,
              startTime: 0,
              totalTime: audioDurationMs,
            },
          ];
          audioSummary = `MP3 audio (${(audioDurationMs / 1000).toFixed(1)}s)`;
        } else {
          audioNote = serverFallbackError ? `${audioRes.note} (Fallback: ${serverFallbackError})` : audioRes.note;
        }
      }

      config.onProgress?.(88, 'Packing SVGA 2.0 binary...');
      const { svgaBytes, movie } = encodeSvga20Binary({
        width: extracted.width,
        height: extracted.height,
        fps: alignedFps,
        frames: extracted.frames,
        minStaticFrames: extracted.frames.length === 1 ? 15 : 1,
        audios,
      });
      config.onProgress?.(100, 'SVGA ready.');
      return {
        filename: outFilename,
        svgaBytes,
        movie,
        sourceKind: 'video',
        wasPassthrough: false,
        compressionSummary: summarizeFrameCodecs(extracted.codecs, audioSummary),
        audioIncluded,
        audioDurationMs,
        audioByteLength,
        audioNote,
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  // 3. SVG XML
  if (mime === 'image/svg+xml' || /\.svg$/i.test(config.filename)) {
    const svgText = await blob.text();
    const isAnimSvg = /<animate|<animateTransform|<animateMotion|<set\b|@keyframes|animation:/i.test(svgText);
    const extracted = await rasterizeImageBlob(blob, opts, targetFps, isAnimSvg, config.onProgress);
    config.onProgress?.(85, 'Packing SVGA 2.0 binary...');
    const { svgaBytes, movie } = encodeSvga20Binary({
      width: extracted.width,
      height: extracted.height,
      fps: extracted.fps,
      frames: extracted.frames,
      minStaticFrames: extracted.frames.length === 1 ? 15 : 1,
    });
    config.onProgress?.(100, 'SVGA ready.');
    return {
      filename: outFilename,
      svgaBytes,
      movie,
      sourceKind: 'svg',
      wasPassthrough: false,
      compressionSummary: summarizeFrameCodecs(extracted.codecs),
      audioIncluded: false,
    };
  }

  // 4. WebCodecs ImageDecoder for animated WebP / GIF / APNG (and single-frame WebP/PNG)
  const decoderMime =
    mime === 'image/webp' || mime === 'image/gif' || mime === 'image/apng' || mime === 'image/png'
      ? mime
      : /\.webp$/i.test(config.filename)
        ? 'image/webp'
        : /\.gif$/i.test(config.filename)
          ? 'image/gif'
          : /\.apng$/i.test(config.filename)
            ? 'image/apng'
            : '';

  if (decoderMime) {
    const decoded = await extractAnimatedImageFramesWithDecoder(
      rawBytes,
      decoderMime,
      opts,
      config.fps,
      config.onProgress
    );
    if (decoded && decoded.frames.length > 0) {
      config.onProgress?.(85, 'Packing SVGA 2.0 binary...');
      const { svgaBytes, movie } = encodeSvga20Binary({
        width: decoded.width,
        height: decoded.height,
        fps: decoded.fps,
        frames: decoded.frames,
        minStaticFrames: decoded.frames.length === 1 ? 15 : 1,
      });
      config.onProgress?.(100, 'SVGA ready.');
      return {
        filename: outFilename,
        svgaBytes,
        movie,
        sourceKind: decoded.frames.length > 1 ? 'animated-image' : 'static-image',
        wasPassthrough: false,
        compressionSummary: summarizeFrameCodecs(decoded.codecs),
        audioIncluded: false,
      };
    }
  }

  // 5. Fallback raster image (JPG/PNG/WebP/BMP/AVIF)
  const raster = await rasterizeImageBlob(blob, opts, targetFps, false, config.onProgress);
  config.onProgress?.(85, 'Packing SVGA 2.0 binary...');
  const { svgaBytes, movie } = encodeSvga20Binary({
    width: raster.width,
    height: raster.height,
    fps: raster.fps,
    frames: raster.frames,
    minStaticFrames: 15,
  });
  config.onProgress?.(100, 'SVGA ready.');
  return {
    filename: outFilename,
    svgaBytes,
    movie,
    sourceKind: 'static-image',
    wasPassthrough: false,
    compressionSummary: summarizeFrameCodecs(raster.codecs),
    audioIncluded: false,
  };
}

export async function convertRemoteUrlToSvga(
  sourceUrl: string,
  config: SvgaConversionConfig
): Promise<SvgaConversionOutput> {
  const cleanUrl = sourceUrl.trim();
  const isDataUrl = cleanUrl.startsWith('data:');
  const isSample = cleanUrl.startsWith('/api/sample/');
  const isBlob = cleanUrl.startsWith('blob:');

  if (isDataUrl || isSample || isBlob) {
    config.onProgress?.(5, 'Loading media source...');
    const res = await fetch(cleanUrl);
    if (!res.ok) throw new Error(`Failed to read media (HTTP ${res.status}).`);
    const blob = await res.blob();
    return convertBlobToSvga(blob, config);
  }

  const cleanPath = cleanUrl.split('?')[0].split('#')[0].toLowerCase();
  const looksVideo =
    /\.(mp4|webm|mov|ogv|m4v|mkv)$/.test(cleanPath) ||
    /\.(mp4|webm|mov|ogv|m4v|mkv)$/i.test(config.filename);

  if (looksVideo) {
    config.onProgress?.(10, 'Fast converting video & audio...');
    const opts = resolveRenderOptions(config);

    // Fast single-pass server-side ffmpeg conversion first (parallel frames + exact MP3 audio)
    let serverFallbackError: string | undefined;
    try {
      const srvRes = await authFetch('/api/svga/convert-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: cleanUrl,
          referer: config.referer,
          fps: config.fps || 15,
          sizePreset: opts.sizePreset,
          targetWidth: opts.sizePreset === 'custom' ? opts.targetWidth : undefined,
          targetHeight: opts.sizePreset === 'custom' ? opts.targetHeight : undefined,
          fitMode: opts.fitMode,
          qualityPreset: opts.qualityPreset,
          frameFormat: opts.frameFormat,
          includeAudio: opts.includeAudio,
        }),
      });
      if (srvRes.ok && (srvRes.headers.get('Content-Type') || '').includes('application/x-svga')) {
        config.onProgress?.(85, 'Reading verified SVGA 2.0 binary...');
        const svgaBytes = new Uint8Array(await srvRes.arrayBuffer());
        const movie = parseSvgaBinary(svgaBytes);
        const audioIncluded = srvRes.headers.get('X-Svga-Has-Audio') === 'true' || movie.audioKeys.length > 0;
        const audioDurationMs = Number(srvRes.headers.get('X-Svga-Audio-Duration-Ms') || '0') || undefined;
        const audioByteLength = Number(srvRes.headers.get('X-Svga-Audio-Bytes') || '0') || undefined;
        const summaryRaw = srvRes.headers.get('X-Svga-Summary');
        const audioNoteRaw = srvRes.headers.get('X-Svga-Audio-Note');
        config.onProgress?.(100, 'SVGA ready.');
        return {
          filename: sanitizeSvgaFilename(config.filename),
          svgaBytes,
          movie,
          sourceKind: 'video',
          wasPassthrough: false,
          compressionSummary: summaryRaw ? decodeURIComponent(summaryRaw) : 'Fast optimized SVGA 2.0',
          audioIncluded,
          audioDurationMs,
          audioByteLength,
          audioNote: audioNoteRaw ? decodeURIComponent(audioNoteRaw) : undefined,
        };
      }
      try {
        const errBody = (await srvRes.json()) as { error?: string };
        serverFallbackError = errBody?.error || `Server converter returned HTTP ${srvRes.status}`;
      } catch {
        serverFallbackError = `Server converter returned HTTP ${srvRes.status}`;
      }
    } catch (err) {
      serverFallbackError = err instanceof Error ? err.message : 'Server converter unavailable';
      // Fall back to browser-side conversion below
    }

    const previewParams = new URLSearchParams({ url: cleanUrl });
    if (config.referer) previewParams.set('referer', config.referer);
    const proxyVideoUrl = `/api/video-preview?${previewParams.toString()}`;

    const audioPromise = opts.includeAudio
      ? extractVideoAudioFromUrl(cleanUrl, config.referer, opts.qualityPreset)
      : Promise.resolve({ none: true as const, note: 'Audio disabled by user' });

    const extracted = await extractVideoFrames(
      proxyVideoUrl,
      opts,
      config.fps || 15,
      config.onProgress
    );

    let audios: SvgaEncodeAudioInput[] = [];
    let audioIncluded = false;
    let audioDurationMs: number | undefined;
    let audioByteLength: number | undefined;
    let audioNote: string | undefined;
    let audioSummary: string | undefined;

    const alignedFps =
      opts.includeAudio && extracted.durationSec > 0
        ? Math.max(1, Math.min(30, Math.round(extracted.frames.length / extracted.durationSec)))
        : config.fps || extracted.fps;
    const svgaDurationMs = Math.max(100, Math.round((extracted.frames.length / Math.max(1, alignedFps)) * 1000));

    if (opts.includeAudio) {
      config.onProgress?.(78, 'Extracting MP3 audio track...');
      const audioRes = await audioPromise;
      if ('mp3Bytes' in audioRes) {
        audioIncluded = true;
        audioByteLength = audioRes.mp3Bytes.byteLength;
        const rawAudioMs = audioRes.durationMs || Math.round(extracted.durationSec * 1000);
        audioDurationMs = Math.min(Math.max(100, rawAudioMs), svgaDurationMs);
        const audioEndFrame = Math.max(
          1,
          Math.min(extracted.frames.length, Math.round((audioDurationMs / svgaDurationMs) * extracted.frames.length))
        );
        audios = [
          {
            key: 'audio_0',
            mp3Bytes: audioRes.mp3Bytes,
            startFrame: 0,
            endFrame: audioEndFrame,
            startTime: 0,
            totalTime: audioDurationMs,
          },
        ];
        audioSummary = `MP3 audio (${(audioDurationMs / 1000).toFixed(1)}s)`;
      } else {
        audioNote = serverFallbackError ? `${audioRes.note} (Fallback: ${serverFallbackError})` : audioRes.note;
      }
    }

    config.onProgress?.(88, 'Packing SVGA 2.0 binary...');
    const { svgaBytes, movie } = encodeSvga20Binary({
      width: extracted.width,
      height: extracted.height,
      fps: alignedFps,
      frames: extracted.frames,
      minStaticFrames: extracted.frames.length === 1 ? 15 : 1,
      audios,
    });
    config.onProgress?.(100, 'SVGA ready.');
    return {
      filename: sanitizeSvgaFilename(config.filename),
      svgaBytes,
      movie,
      sourceKind: 'video',
      wasPassthrough: false,
      compressionSummary: summarizeFrameCodecs(extracted.codecs, audioSummary),
      audioIncluded,
      audioDurationMs,
      audioByteLength,
      audioNote,
    };
  }

  config.onProgress?.(5, 'Fetching original media bytes...');
  const params = new URLSearchParams({ url: cleanUrl });
  if (config.referer) params.set('referer', config.referer);
  const res = await authFetch(`/api/media-bytes?${params.toString()}`);
  if (!res.ok) {
    let errMsg = `Unable to fetch media (HTTP ${res.status}).`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json?.error) errMsg = json.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const blob = await res.blob();
  return convertBlobToSvga(blob, config);
}
