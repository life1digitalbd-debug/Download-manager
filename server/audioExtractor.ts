import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getFfmpegBin, getFfprobeBin } from './ffmpegBin.ts';
import { safeFetchWithRedirects, validatePublicUrl } from './security.ts';

const execFileAsync = promisify(execFile);

const MAX_VIDEO_INPUT_BYTES = 80 * 1024 * 1024; // 80 MB
const MAX_AUDIO_DURATION_SEC = 60;
const ALLOWED_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv', 'avi', '3gp']);

export interface ExtractedAudioResult {
  hasAudio: boolean;
  mp3Bytes?: Buffer;
  durationMs: number;
  codec?: string;
}

function sanitizeVideoExt(hint?: string): string {
  const clean = (hint || '').replace(/^\./, '').toLowerCase().trim();
  if (ALLOWED_EXTS.has(clean)) return clean;
  return 'mp4';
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
      return Math.min(MAX_AUDIO_DURATION_SEC, num);
    }
  }
  return 0;
}

function hasValidMp3Header(buf: Buffer): boolean {
  if (buf.length < 64) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true; // ID3 tag
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true; // MPEG audio frame sync
  return false;
}

async function probeAudioStream(inputPath: string): Promise<{ hasAudio: boolean; durationSec: number; codec?: string }> {
  const { stdout } = await execFileAsync(
    getFfprobeBin(),
    [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=codec_name,duration',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      inputPath,
    ],
    {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }
  );

  const parsed = JSON.parse(stdout || '{}') as {
    streams?: Array<{ codec_name?: string; duration?: string }>;
    format?: { duration?: string };
  };
  const stream = parsed.streams?.[0];
  if (!stream) {
    return { hasAudio: false, durationSec: 0 };
  }
  const durationSec = parsePositiveDuration(stream.duration, parsed.format?.duration);
  return {
    hasAudio: true,
    durationSec,
    codec: stream.codec_name || undefined,
  };
}

export async function extractMp3AudioFromBuffer(
  inputBuffer: Buffer,
  extHint?: string,
  bitrateKbps = 64
): Promise<ExtractedAudioResult> {
  if (!inputBuffer || inputBuffer.length < 32) {
    return { hasAudio: false, durationMs: 0 };
  }
  if (inputBuffer.length > MAX_VIDEO_INPUT_BYTES) {
    throw Object.assign(new Error('Video file exceeds 80 MB audio extraction limit.'), { statusCode: 413 });
  }

  const safeExt = sanitizeVideoExt(extHint);
  const safeBitrate = Math.max(32, Math.min(128, Math.round(bitrateKbps || 64)));
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svga-audio-'));
  const token = crypto.randomUUID();
  const inputPath = assertInsideDir(workDir, path.join(workDir, `in-${token}.${safeExt}`));
  const outputPath = assertInsideDir(workDir, path.join(workDir, `out-${token}.mp3`));

  try {
    await fs.writeFile(inputPath, inputBuffer);
    const probe = await probeAudioStream(inputPath);
    if (!probe.hasAudio) {
      return { hasAudio: false, durationMs: 0 };
    }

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
        '-c:a',
        'libmp3lame',
        '-b:a',
        `${safeBitrate}k`,
        '-t',
        String(MAX_AUDIO_DURATION_SEC),
        '-write_id3v1',
        '0',
        '-id3v2_version',
        '3',
        '-f',
        'mp3',
        outputPath,
      ],
      {
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      }
    );

    const mp3Bytes = await fs.readFile(outputPath);
    if (!hasValidMp3Header(mp3Bytes)) {
      return { hasAudio: false, durationMs: 0 };
    }

    const outProbe = await probeAudioStream(outputPath);
    const durationSec = outProbe.durationSec > 0 ? outProbe.durationSec : probe.durationSec;

    return {
      hasAudio: true,
      mp3Bytes,
      durationMs: Math.max(100, Math.round(durationSec * 1000)),
      codec: 'mp3',
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function extractMp3AudioFromUrl(
  rawUrl: string,
  referer?: string,
  bitrateKbps = 64
): Promise<ExtractedAudioResult> {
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
    throw Object.assign(new Error('Video exceeds 80 MB audio extraction limit.'), { statusCode: 413 });
  }

  const reader = response.body?.getReader();
  if (!reader) {
    return { hasAudio: false, durationMs: 0 };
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
        throw Object.assign(new Error('Video exceeds 80 MB audio extraction limit.'), { statusCode: 413 });
      }
      chunks.push(Buffer.from(value));
    }
  }

  const extHint = path.extname(new URL(finalUrl).pathname).replace('.', '').toLowerCase();
  return extractMp3AudioFromBuffer(Buffer.concat(chunks), extHint, bitrateKbps);
}
