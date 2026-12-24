import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

function ensureExecutable(binPath: string): boolean {
  try {
    if (!binPath || !fs.existsSync(binPath)) return false;
    fs.accessSync(binPath, fs.constants.X_OK);
    return true;
  } catch {
    try {
      fs.chmodSync(binPath, 0o755);
      fs.accessSync(binPath, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}

function canRunBinary(cmd: string): boolean {
  try {
    execFileSync(cmd, ['-version'], {
      stdio: 'ignore',
      timeout: 5000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

let cachedFfmpegBin: string | null = null;
let cachedFfprobeBin: string | null = null;

export function getFfmpegBin(): string {
  if (cachedFfmpegBin) return cachedFfmpegBin;

  const staticPath = typeof ffmpegStatic === 'string' ? ffmpegStatic : '';
  if (staticPath && ensureExecutable(staticPath)) {
    cachedFfmpegBin = staticPath;
    return cachedFfmpegBin;
  }
  if (canRunBinary('ffmpeg')) {
    cachedFfmpegBin = 'ffmpeg';
    return cachedFfmpegBin;
  }
  cachedFfmpegBin = 'ffmpeg';
  return cachedFfmpegBin;
}

export function getFfprobeBin(): string {
  if (cachedFfprobeBin) return cachedFfprobeBin;

  const staticObj = ffprobeStatic as unknown as { path?: string; default?: { path?: string } };
  const staticPath = staticObj?.path || staticObj?.default?.path || '';
  if (staticPath && ensureExecutable(staticPath)) {
    cachedFfprobeBin = staticPath;
    return cachedFfprobeBin;
  }
  if (canRunBinary('ffprobe')) {
    cachedFfprobeBin = 'ffprobe';
    return cachedFfprobeBin;
  }
  cachedFfprobeBin = 'ffprobe';
  return cachedFfprobeBin;
}
