import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  encodeSvga20Binary,
  verifySvgaIntegrity,
  type SvgaEncodeAudioInput,
} from '../src/services/svgaEncoder.ts';
import { getFfmpegBin, getFfprobeBin } from './ffmpegBin.ts';
import { safeFetchWithRedirects, validatePublicUrl } from './security.ts';

const execFileAsync = promisify(execFile);

const MAX_VIDEO_INPUT_BYTES = 80 * 1024 * 1024; // 80 MB
const MAX_VIDEO_DURATION_SEC = 60;
const ALLOWED_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv', 'avi', '3gp']);

export type VideoSvgaSizePreset =
  | 'original'
  | 'fullscreen-720'
  | 'fullscreen-1080'
  | 'square-512'
  | 'avatar-360'
  | 'custom';

export type VideoSvgaFitMode = 'contain' | 'cover' | 'stretch';
export type VideoSvgaQualityPreset = 'compact' | 'balanced' | 'high';
export type VideoSvgaFrameFormat = 'auto' | 'png' | 'jpeg';

export interface VideoSvgaOptions {
  extHint?: string;
  fps?: number;
  sizePreset?: VideoSvgaSizePreset;
  targetWidth?: number;
  targetHeight?: number;
  fitMode?: VideoSvgaFitMode;
  qualityPreset?: VideoSvgaQualityPreset;
  frameFormat?: VideoSvgaFrameFormat;
  includeAudio?: boolean;
}

export interface VideoSvgaResult {
  svgaBytes: Buffer;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  durationSec: number;
  hasAudio: boolean;
  audioDurationMs: number;
  audioByteLength: number;
  frameCodecLabel: string;
  summary: string;
  audioNote?: string;
}

function sanitizeVideoExt(hint?: string): string {
  const clean = (hint || '').replace(/^\./, '').toLowerCase().trim();
  return ALLOWED_EXTS.has(clean) ? clean : 'mp4';
}

function assertInsideDir(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedPath = path.resolve(candidatePath);
  if (!resolvedPath.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Invalid temporary file path.');
  }
  return resolvedPath;
}

function parsePositiveDuration(...candidates: Array<string | number | undefined>): number {
  for (const val of candidates) {
    if (val === undefined || val === null) continue;
    const str = String(val).trim();
    if (!str || str.toUpperCase() === 'N/A') continue;
    const num = Number(str);
    if (Number.isFinite(num) && num > 0) {
      return Math.min(MAX_VIDEO_DURATION_SEC, num);
    }
  }
  return 0;
}

function hasValidMp3Header(buf: Buffer): boolean {
  if (buf.length < 64) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

function clampDim(val: number | undefined, fallback: number): number {
  const n = Math.round(Number(val) || fallback);
  // Keep even dimensions for clean H.264/YUV scaling
  const clamped = Math.max(64, Math.min(1920, n));
  return clamped % 2 === 0 ? clamped : Math.max(64, clamped - 1);
}

function resolveQualityProfile(preset: VideoSvgaQualityPreset | undefined) {
  switch (preset) {
    case 'compact':
      return {
        maxDim: 540,
        maxFrames: 28,
        jpegQ: 7, // crisp compact HD
        audioBitrateKbps: 64,
        pngColors: 192,
      };
    case 'high':
      return {
        maxDim: 1080,
        maxFrames: 54,
        jpegQ: 2, // near-lossless Ultra HD
        audioBitrateKbps: 128,
        pngColors: 256,
      };
    case 'balanced':
    default:
      return {
        maxDim: 720,
        maxFrames: 36,
        jpegQ: 4, // crystal-clear HD (no pixelation)
        audioBitrateKbps: 96,
        pngColors: 256,
      };
  }
}

function resolveTargetDimensions(
  srcW: number,
  srcH: number,
  opts: VideoSvgaOptions,
  qualityMaxDim: number
): { width: number; height: number } {
  const safeW = Math.max(2, Math.round(srcW || 480));
  const safeH = Math.max(2, Math.round(srcH || 480));
  const preset = opts.sizePreset || 'original';

  switch (preset) {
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
      if (safeW <= qualityMaxDim && safeH <= qualityMaxDim) {
        return {
          width: safeW % 2 === 0 ? safeW : Math.max(2, safeW - 1),
          height: safeH % 2 === 0 ? safeH : Math.max(2, safeH - 1),
        };
      }
      const scale = qualityMaxDim / Math.max(safeW, safeH);
      const w = Math.max(64, Math.round(safeW * scale));
      const h = Math.max(64, Math.round(safeH * scale));
      return {
        width: w % 2 === 0 ? w : Math.max(64, w - 1),
        height: h % 2 === 0 ? h : Math.max(64, h - 1),
      };
    }
  }
}

interface ProbeMediaInfo {
  width: number;
  height: number;
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  pixFmt: string;
  rotation: number;
}

async function probeVideoFile(inputPath: string): Promise<ProbeMediaInfo> {
  const { stdout } = await execFileAsync(
    getFfprobeBin(),
    [
      '-v',
      'error',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      inputPath,
    ],
    {
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }
  );

  const parsed = JSON.parse(stdout || '{}') as {
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
      pix_fmt?: string;
      tags?: { rotate?: string | number };
      side_data_list?: Array<{ rotation?: string | number }>;
    }>;
    format?: { duration?: string };
  };

  const streams = parsed.streams || [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');
  const durationSec = parsePositiveDuration(vStream?.duration, parsed.format?.duration, aStream?.duration);

  // Respect mobile portrait video rotation metadata so output aspect ratio matches auto-rotated ffmpeg frames
  let rotation = 0;
  const tagRot = Number(vStream?.tags?.rotate);
  if (Number.isFinite(tagRot) && tagRot !== 0) {
    rotation = tagRot;
  } else if (Array.isArray(vStream?.side_data_list)) {
    for (const sd of vStream.side_data_list) {
      const sdRot = Number(sd?.rotation);
      if (Number.isFinite(sdRot) && sdRot !== 0) {
        rotation = sdRot;
        break;
      }
    }
  }

  let width = Math.max(0, Math.round(Number(vStream?.width || 0)));
  let height = Math.max(0, Math.round(Number(vStream?.height || 0)));
  if (Math.abs(Math.round(rotation)) % 180 === 90 && width > 0 && height > 0) {
    const tmp = width;
    width = height;
    height = tmp;
  }

  return {
    width,
    height,
    durationSec: durationSec > 0 ? durationSec : 2.5,
    hasVideo: Boolean(vStream && width > 0 && height > 0),
    hasAudio: Boolean(aStream),
    pixFmt: String(vStream?.pix_fmt || '').toLowerCase(),
    rotation,
  };
}

async function probeAudioDurationSec(inputPath: string): Promise<number> {
  const { stdout } = await execFileAsync(
    getFfprobeBin(),
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      inputPath,
    ],
    {
      timeout: 10_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    }
  );
  return parsePositiveDuration(stdout);
}

function buildPaletteScaleFilter(width: number, height: number): string {
  const maxSide = 160;
  if (width >= height) {
    return `scale=${Math.min(maxSide, width)}:-2:flags=fast_bilinear`;
  }
  return `scale=-2:${Math.min(maxSide, height)}:flags=fast_bilinear`;
}

function buildScaleFilter(
  width: number,
  height: number,
  fitMode: VideoSvgaFitMode,
  preserveAlpha = false
): string {
  if (fitMode === 'stretch') {
    return `scale=${width}:${height}:flags=lanczos,setsar=1`;
  }
  if (fitMode === 'cover') {
    return `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1`;
  }
  const padColor = preserveAlpha ? '0x00000000' : 'black';
  return preserveAlpha
    ? `format=rgba,scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${padColor},setsar=1`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${padColor},setsar=1`;
}

async function extractBrightIconPng(params: {
  inputPath: string;
  firstFramePath: string;
  iconPath: string;
  scaleExpr: string;
  effectiveDuration: number;
}): Promise<Uint8Array | null> {
  const { inputPath, firstFramePath, iconPath, scaleExpr, effectiveDuration } = params;
  try {
    const firstIsDark = await isImageMostlyDark(firstFramePath);
    const candidateSeeks = firstIsDark
      ? [
          Math.min(effectiveDuration * 0.15, 0.3),
          Math.min(effectiveDuration * 0.35, 1.0),
          Math.min(effectiveDuration * 0.55, 2.0),
        ]
      : [0];

    let chosenIconBuf: Buffer | null = null;
    for (const seekSec of candidateSeeks) {
      const iconArgs =
        seekSec > 0.05
          ? [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-threads',
              '0',
              '-ss',
              seekSec.toFixed(3),
              '-i',
              inputPath,
              '-an',
              '-sn',
              '-dn',
              '-vf',
              `${scaleExpr},format=rgba`,
              '-frames:v',
              '1',
              '-compression_level',
              '1',
              iconPath,
            ]
          : [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-threads',
              '0',
              '-i',
              firstFramePath,
              '-vf',
              'format=rgba',
              '-frames:v',
              '1',
              '-compression_level',
              '1',
              iconPath,
            ];
      await execFileAsync(getFfmpegBin(), iconArgs, {
        timeout: 12_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      });
      const iconBuf = await fs.readFile(iconPath);
      if (
        iconBuf.length >= 64 &&
        iconBuf[0] === 0x89 &&
        iconBuf[1] === 0x50 &&
        iconBuf[2] === 0x4e &&
        iconBuf[3] === 0x47
      ) {
        chosenIconBuf = iconBuf;
        if (!firstIsDark || !(await isImageMostlyDark(iconPath))) {
          break;
        }
      }
    }
    if (chosenIconBuf) {
      return new Uint8Array(chosenIconBuf.buffer, chosenIconBuf.byteOffset, chosenIconBuf.byteLength);
    }
  } catch {
    // Keep original first PNG frame if truecolor icon extraction failed
  }
  return null;
}

async function isImageMostlyDark(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      getFfmpegBin(),
      [
        '-v',
        'error',
        '-threads',
        '0',
        '-i',
        filePath,
        '-vf',
        'scale=16:16,format=gray',
        '-f',
        'rawvideo',
        '-frames:v',
        '1',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: 5000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      }
    );
    if (!stdout || stdout.length < 16) return false;
    let sum = 0;
    for (let i = 0; i < stdout.length; i += 1) {
      sum += stdout[i];
    }
    return sum / stdout.length < 14;
  } catch {
    return false;
  }
}

export async function convertVideoBufferToSvga(
  inputBuffer: Buffer,
  opts: VideoSvgaOptions = {}
): Promise<VideoSvgaResult> {
  if (!inputBuffer || inputBuffer.length < 32) {
    throw Object.assign(new Error('Video file is empty or invalid.'), { statusCode: 400 });
  }
  if (inputBuffer.length > MAX_VIDEO_INPUT_BYTES) {
    throw Object.assign(new Error('Video file exceeds 80 MB conversion limit.'), { statusCode: 413 });
  }

  const safeExt = sanitizeVideoExt(opts.extHint);
  const profile = resolveQualityProfile(opts.qualityPreset);
  const fitMode: VideoSvgaFitMode =
    opts.fitMode ||
    (opts.sizePreset === 'fullscreen-720' || opts.sizePreset === 'fullscreen-1080'
      ? 'cover'
      : 'contain');
  const includeAudio = opts.includeAudio !== false;

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svga-vid-'));
  const framesDir = assertInsideDir(workDir, path.join(workDir, 'frames'));
  const token = crypto.randomUUID();
  const inputPath = assertInsideDir(workDir, path.join(workDir, `in-${token}.${safeExt}`));
  const audioOutPath = assertInsideDir(workDir, path.join(workDir, `out-${token}.mp3`));

  try {
    await fs.mkdir(framesDir, { recursive: true });
    await fs.writeFile(inputPath, inputBuffer);

    const probe = await probeVideoFile(inputPath);
    if (!probe.hasVideo) {
      throw Object.assign(new Error('No valid video stream found in this file.'), { statusCode: 400 });
    }

    const { width, height } = resolveTargetDimensions(probe.width, probe.height, opts, profile.maxDim);
    const hasAlphaChannel = /rgba|yuva|argb|abgr|bgra|gbra|pal8/.test(probe.pixFmt);
    const requestedFormat: VideoSvgaFrameFormat =
      opts.frameFormat === 'png' || opts.frameFormat === 'jpeg' ? opts.frameFormat : 'auto';
    // Universal compatibility: 'auto' outputs 100% valid PNG frames (matching official SVGA 2.0 spec
    // so strict web players, uploaders, and auto-captured thumbnailers always display the logo/animation).
    // Only use JPEG when explicitly requested via frameFormat: 'jpeg'.
    const usePng = requestedFormat !== 'jpeg';

    const requestedFps = Math.max(6, Math.min(30, Math.round(opts.fps || 15)));
    const effectiveDuration = Math.max(0.1, Math.min(MAX_VIDEO_DURATION_SEC, probe.durationSec));
    let extractFps: number;
    let maxSampleFrames: number;
    if (Math.ceil(effectiveDuration * requestedFps) <= profile.maxFrames) {
      extractFps = requestedFps;
      maxSampleFrames = Math.max(1, Math.min(profile.maxFrames, Math.ceil(effectiveDuration * requestedFps)));
    } else {
      // Pick the highest integer FPS that preserves the full original duration within profile.maxFrames
      extractFps = Math.max(1, Math.floor(profile.maxFrames / effectiveDuration));
      maxSampleFrames = Math.max(1, Math.min(profile.maxFrames, Math.round(effectiveDuration * extractFps)));
    }

    const scaleExpr = buildScaleFilter(width, height, fitMode, hasAlphaChannel);
    const frameExt = usePng ? 'png' : 'jpg';
    const framePattern = assertInsideDir(framesDir, path.join(framesDir, `f_%04d.${frameExt}`));

    // Run fast native frame extraction AND exact MP3 audio extraction in parallel!
    // Downscale ONLY the palette analysis branch [s0] while keeping [s1] at full Lanczos HD resolution.
    const paletteScale = buildPaletteScaleFilter(width, height);
    const paletteGenOpts = hasAlphaChannel
      ? `max_colors=${profile.pngColors}:stats_mode=diff:reserve_transparent=1`
      : `max_colors=${profile.pngColors}:stats_mode=diff`;
    const frameFilter = usePng
      ? `fps=${extractFps.toFixed(3)},${scaleExpr},split[s0][s1];[s0]${paletteScale},palettegen=${paletteGenOpts}[p];[s1][p]paletteuse=dither=none`
      : `fps=${extractFps.toFixed(3)},${scaleExpr}`;

    const frameArgs = usePng
      ? [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '0',
          '-t',
          String(MAX_VIDEO_DURATION_SEC),
          '-i',
          inputPath,
          '-an',
          '-sn',
          '-dn',
          '-vf',
          frameFilter,
          '-frames:v',
          String(maxSampleFrames),
          '-compression_level',
          '1',
          framePattern,
        ]
      : [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '0',
          '-t',
          String(MAX_VIDEO_DURATION_SEC),
          '-i',
          inputPath,
          '-an',
          '-sn',
          '-dn',
          '-vf',
          frameFilter,
          '-frames:v',
          String(maxSampleFrames),
          '-q:v',
          String(profile.jpegQ),
          framePattern,
        ];

    const audioFadeOut =
      effectiveDuration > 0.35
        ? `afade=t=out:st=${Math.max(0, effectiveDuration - 0.045).toFixed(3)}:d=0.045`
        : '';
    let audioExtractError: string | null = null;
    const audioTask =
      includeAudio && probe.hasAudio
        ? execFileAsync(
            getFfmpegBin(),
            [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-threads',
              '0',
              '-i',
              inputPath,
              '-map',
              '0:a:0',
              '-vn',
              '-sn',
              '-dn',
              '-ac',
              '2',
              '-ar',
              '44100',
              ...(audioFadeOut ? ['-af', audioFadeOut] : []),
              '-c:a',
              'libmp3lame',
              '-b:a',
              `${profile.audioBitrateKbps}k`,
              '-t',
              effectiveDuration.toFixed(3),
              '-write_id3v1',
              '0',
              '-id3v2_version',
              '3',
              '-f',
              'mp3',
              audioOutPath,
            ],
            {
              timeout: 30_000,
              maxBuffer: 2 * 1024 * 1024,
              windowsHide: true,
            }
          )
            .then(() => true)
            .catch((err: unknown) => {
              const e = err as { stderr?: string; message?: string };
              audioExtractError = (e?.stderr || e?.message || 'Unknown ffmpeg error').trim().slice(0, 220);
              return false;
            })
        : Promise.resolve(false);

    const [_, audioSucceeded] = await Promise.all([
      execFileAsync(getFfmpegBin(), frameArgs, {
        timeout: 45_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      }),
      audioTask,
    ]);

    const fileNames = (await fs.readdir(framesDir))
      .filter((f) => f.endsWith(`.${frameExt}`))
      .sort();

    if (fileNames.length === 0) {
      throw Object.assign(new Error('No video frames could be decoded.'), { statusCode: 502 });
    }

    const frameBuffers = await Promise.all(
      fileNames.map((fname) => fs.readFile(assertInsideDir(framesDir, path.join(framesDir, fname))))
    );
    const frames: Uint8Array[] = [];
    for (const buf of frameBuffers) {
      if (buf.length >= 16) {
        frames.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      }
    }

    if (frames.length === 0) {
      throw Object.assign(new Error('Decoded video frames were empty.'), { statusCode: 502 });
    }

    // Always ensure Frame 0 (img_0) is a crisp, BRIGHT truecolor RGBA PNG icon in both 'auto' and 'png' modes
    // so gift apps, uploaders, and auto-capture thumbnail generators never show a black or unreadable logo.
    let hybridIconPng = false;
    if (requestedFormat !== 'jpeg') {
      const iconPath = assertInsideDir(workDir, path.join(workDir, `icon-${token}.png`));
      const firstFramePath = assertInsideDir(framesDir, path.join(framesDir, fileNames[0]));
      const iconBytes = await extractBrightIconPng({
        inputPath,
        firstFramePath,
        iconPath,
        scaleExpr,
        effectiveDuration,
      });
      if (iconBytes) {
        frames[0] = iconBytes;
        hybridIconPng = true;
      }
    }

    // Align SVGA playback FPS strictly to the actual video duration BEFORE locking AudioEntity timing
    const alignedFps = Math.max(1, Math.min(30, Math.round(frames.length / effectiveDuration)));
    const svgaDurationSec = frames.length / alignedFps;
    const svgaDurationMs = Math.max(100, Math.round(svgaDurationSec * 1000));

    let audios: SvgaEncodeAudioInput[] = [];
    let hasAudio = false;
    let audioDurationMs = 0;
    let audioByteLength = 0;
    let audioNote: string | undefined;
    let finalMp3Buf: Buffer | null = null;
    let rawMeasuredAudioSec = 0;

    if (!includeAudio) {
      audioNote = 'Audio disabled by user';
    } else if (!probe.hasAudio) {
      audioNote = 'No audio track found in source video';
    } else if (audioSucceeded) {
      let mp3Buf = await fs.readFile(audioOutPath);
      if (hasValidMp3Header(mp3Buf)) {
        let outDurSec = 0;
        try {
          outDurSec = await probeAudioDurationSec(audioOutPath);
        } catch {
          outDurSec = effectiveDuration;
        }
        rawMeasuredAudioSec = outDurSec > 0 ? outDurSec : effectiveDuration;

        // If rounding alignedFps or MP3 encoder padding made audio exceed the SVGA animation duration,
        // physically trim the MP3 bytes so external players never play sound past the end of the animation.
        const maxAudioSec = Math.max(0.1, Math.min(effectiveDuration, svgaDurationSec));
        if (rawMeasuredAudioSec > maxAudioSec + 0.08) {
          const trimmedAudioPath = assertInsideDir(workDir, path.join(workDir, `out-trim-${token}.mp3`));
          try {
            const trimFade =
              maxAudioSec > 0.35
                ? `afade=t=out:st=${Math.max(0, maxAudioSec - 0.045).toFixed(3)}:d=0.045`
                : '';
            await execFileAsync(
              getFfmpegBin(),
              [
                '-y',
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '0',
                '-i',
                audioOutPath,
                '-vn',
                '-ac',
                '2',
                '-ar',
                '44100',
                ...(trimFade ? ['-af', trimFade] : []),
                '-c:a',
                'libmp3lame',
                '-b:a',
                `${profile.audioBitrateKbps}k`,
                '-t',
                maxAudioSec.toFixed(3),
                '-write_id3v1',
                '0',
                '-id3v2_version',
                '3',
                '-f',
                'mp3',
                trimmedAudioPath,
              ],
              { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
            );
            const trimmedBuf = await fs.readFile(trimmedAudioPath);
            if (hasValidMp3Header(trimmedBuf)) {
              mp3Buf = trimmedBuf;
              rawMeasuredAudioSec = maxAudioSec;
            }
          } catch {
            // Fall back to metadata clamping below
          }
        }

        finalMp3Buf = mp3Buf;
        hasAudio = true;
        audioByteLength = mp3Buf.length;
        // Clamp totalTime strictly to the SVGA animation duration (never overrun)
        const measuredMs = Math.max(100, Math.round(rawMeasuredAudioSec * 1000));
        audioDurationMs = Math.min(measuredMs, svgaDurationMs);
        const audioEndFrame = Math.max(
          1,
          Math.min(frames.length, Math.round((audioDurationMs / svgaDurationMs) * frames.length))
        );
        audios = [
          {
            key: 'audio_0',
            mp3Bytes: new Uint8Array(mp3Buf.buffer, mp3Buf.byteOffset, mp3Buf.byteLength),
            startFrame: 0,
            endFrame: audioEndFrame,
            startTime: 0,
            totalTime: audioDurationMs,
          },
        ];
      } else {
        audioNote = 'Source video audio could not be encoded to MP3';
      }
    } else {
      audioNote = audioExtractError
        ? `Audio extraction failed: ${audioExtractError}`
        : 'Audio extraction failed on source stream';
    }

    const compressZlibStandard = (proto: Uint8Array) => {
      // Standard zlib level 6 emits universal 0x78 0x9C header expected by SVGA 2.0 web players
      const compressed = zlib.deflateSync(proto, { level: 6 });
      return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength);
    };

    let { svgaBytes } = encodeSvga20Binary({
      width,
      height,
      fps: alignedFps,
      frames,
      minStaticFrames: frames.length === 1 ? 15 : 1,
      audios,
      skipVerifyParse: true,
      compressFn: compressZlibStandard,
    });

    // If 'auto' PNG output exceeds 2.85 MB (common gift-site limit is 3 MB), gently optimize palette
    // down once so the file stays 100% PNG and uploads cleanly without failing size caps.
    if (requestedFormat === 'auto' && svgaBytes.byteLength > 2.85 * 1024 * 1024 && frames.length > 2) {
      const targetMaxColors = Math.max(64, Math.floor(profile.pngColors / 2));
      const slimDir = assertInsideDir(workDir, path.join(workDir, 'slim'));
      await fs.mkdir(slimDir, { recursive: true });
      const slimMaxDim = Math.min(width, height) > 420 ? Math.max(360, Math.round(Math.max(width, height) * 0.78)) : Math.max(width, height);
      const slimScale = resolveTargetDimensions(width, height, { sizePreset: 'original' }, slimMaxDim);
      const slimScaleExpr = buildScaleFilter(slimScale.width, slimScale.height, fitMode, hasAlphaChannel);
      const slimPaletteOpts = hasAlphaChannel
        ? `max_colors=${targetMaxColors}:stats_mode=diff:reserve_transparent=1`
        : `max_colors=${targetMaxColors}:stats_mode=diff`;
      const slimPaletteScale = buildPaletteScaleFilter(slimScale.width, slimScale.height);
      const slimFilter = `fps=${extractFps.toFixed(3)},${slimScaleExpr},split[s0][s1];[s0]${slimPaletteScale},palettegen=${slimPaletteOpts}[p];[s1][p]paletteuse=dither=none`;
      const slimPattern = assertInsideDir(slimDir, path.join(slimDir, 'f_%04d.png'));
      try {
        await execFileAsync(
          getFfmpegBin(),
          [
            '-y', '-hide_banner', '-loglevel', 'error',
            '-threads', '0',
            '-t', String(MAX_VIDEO_DURATION_SEC),
            '-i', inputPath, '-an', '-sn', '-dn',
            '-vf', slimFilter, '-frames:v', String(maxSampleFrames),
            '-compression_level', '4', slimPattern,
          ],
          { timeout: 45_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
        );
        const slimNames = (await fs.readdir(slimDir)).filter((f) => f.endsWith('.png')).sort();
        const slimBufs = await Promise.all(
          slimNames.map((sf) => fs.readFile(assertInsideDir(slimDir, path.join(slimDir, sf))))
        );
        const slimFrames: Uint8Array[] = [];
        for (const b of slimBufs) {
          if (b.length >= 16) slimFrames.push(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
        }
        if (slimFrames.length > 0) {
          // Ensure the slimmed SVGA also gets a crisp, bright truecolor RGBA Frame 0 icon
          const slimIconPath = assertInsideDir(workDir, path.join(workDir, `icon-slim-${token}.png`));
          const slimFirstPath = assertInsideDir(slimDir, path.join(slimDir, slimNames[0]));
          const slimIconBytes = await extractBrightIconPng({
            inputPath,
            firstFramePath: slimFirstPath,
            iconPath: slimIconPath,
            scaleExpr: slimScaleExpr,
            effectiveDuration,
          });
          if (slimIconBytes) {
            slimFrames[0] = slimIconBytes;
          }

          const slimFps = Math.max(1, Math.min(30, Math.round(slimFrames.length / effectiveDuration)));
          const slimDurationSec = slimFrames.length / slimFps;
          const slimDurationMs = Math.max(100, Math.round(slimDurationSec * 1000));
          const slimClampedAudioMs = hasAudio
            ? Math.min(Math.max(100, Math.round(rawMeasuredAudioSec * 1000)), slimDurationMs)
            : 0;
          const slimAudios: SvgaEncodeAudioInput[] =
            hasAudio && finalMp3Buf
              ? [
                  {
                    key: 'audio_0',
                    mp3Bytes: new Uint8Array(finalMp3Buf.buffer, finalMp3Buf.byteOffset, finalMp3Buf.byteLength),
                    startFrame: 0,
                    endFrame: Math.max(
                      1,
                      Math.min(slimFrames.length, Math.round((slimClampedAudioMs / slimDurationMs) * slimFrames.length))
                    ),
                    startTime: 0,
                    totalTime: slimClampedAudioMs,
                  },
                ]
              : [];
          const slimPacked = encodeSvga20Binary({
            width: slimScale.width,
            height: slimScale.height,
            fps: slimFps,
            frames: slimFrames,
            minStaticFrames: slimFrames.length === 1 ? 15 : 1,
            audios: slimAudios,
            skipVerifyParse: true,
            compressFn: compressZlibStandard,
          });
          if (slimPacked.svgaBytes.byteLength < svgaBytes.byteLength) {
            const slimCheck = verifySvgaIntegrity(slimPacked.svgaBytes);
            if (!slimCheck.valid) {
              throw Object.assign(
                new Error(`SVGA integrity check failed: ${slimCheck.errors.slice(0, 3).join('; ')}`),
                { statusCode: 502 }
              );
            }
            svgaBytes = slimPacked.svgaBytes;
            const codecLabelSlim = slimIconBytes
              ? `Universal PNG (${targetMaxColors} colors + RGBA Icon, auto-fit <3MB)`
              : `Universal PNG (${targetMaxColors} colors, auto-fit <3MB)`;
            const audioLabelSlim = hasAudio ? ` + MP3 audio (${(slimClampedAudioMs / 1000).toFixed(1)}s)` : '';
            return {
              svgaBytes: Buffer.from(svgaBytes.buffer, svgaBytes.byteOffset, svgaBytes.byteLength),
              width: slimScale.width,
              height: slimScale.height,
              fps: slimFps,
              frameCount: slimFrames.length,
              durationSec: effectiveDuration,
              hasAudio,
              audioDurationMs: slimClampedAudioMs,
              audioByteLength,
              frameCodecLabel: codecLabelSlim,
              summary: `${codecLabelSlim}${audioLabelSlim}`,
              audioNote,
            };
          }
        }
      } catch (slimErr) {
        if ((slimErr as { statusCode?: number })?.statusCode === 502) {
          throw slimErr;
        }
        // Keep original PNG pack if auto-slim pass fails
      }
    }

    const integrityCheck = verifySvgaIntegrity(svgaBytes);
    if (!integrityCheck.valid) {
      throw Object.assign(
        new Error(`SVGA integrity check failed: ${integrityCheck.errors.slice(0, 3).join('; ')}`),
        { statusCode: 502 }
      );
    }

    const codecLabel = usePng
      ? hybridIconPng
        ? `Universal PNG (${profile.pngColors} colors + RGBA Icon)`
        : `Universal PNG (${profile.pngColors} colors)`
      : 'HD JPEG';
    const audioLabel = hasAudio ? ` + MP3 audio (${(audioDurationMs / 1000).toFixed(1)}s)` : '';

    return {
      svgaBytes: Buffer.from(svgaBytes.buffer, svgaBytes.byteOffset, svgaBytes.byteLength),
      width,
      height,
      fps: alignedFps,
      frameCount: frames.length,
      durationSec: effectiveDuration,
      hasAudio,
      audioDurationMs,
      audioByteLength,
      frameCodecLabel: codecLabel,
      summary: `${codecLabel}${audioLabel}`,
      audioNote,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function convertVideoUrlToSvga(
  rawUrl: string,
  referer: string | undefined,
  opts: VideoSvgaOptions = {}
): Promise<VideoSvgaResult> {
  const check = await validatePublicUrl(rawUrl);
  if (!check.ok) {
    throw Object.assign(new Error(check.reason), { statusCode: check.statusCode });
  }

  const headers: Record<string, string> = {
    Accept: 'video/mp4,video/webm,video/ogg,video/*;q=0.9,*/*;q=0.5',
  };
  if (referer && /^https?:\/\//i.test(referer)) {
    headers.Referer = referer;
  }

  const { response, finalUrl } = await safeFetchWithRedirects(check.url.toString(), {
    method: 'GET',
    headers,
    timeoutMs: 25_000,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`Video server returned HTTP ${response.status}.`), {
      statusCode: response.status,
    });
  }

  const contentLength = Number(response.headers.get('content-length') || '0');
  if (contentLength > MAX_VIDEO_INPUT_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Video exceeds 80 MB conversion limit.'), { statusCode: 413 });
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw Object.assign(new Error('Empty video response body.'), { statusCode: 502 });
  }

  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_VIDEO_INPUT_BYTES) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error('Video exceeds 80 MB conversion limit.'), { statusCode: 413 });
      }
      chunks.push(Buffer.from(value));
    }
  }

  const extHint = path.extname(new URL(finalUrl).pathname).replace('.', '').toLowerCase();
  return convertVideoBufferToSvga(Buffer.concat(chunks), {
    ...opts,
    extHint: opts.extHint || extHint,
  });
}
