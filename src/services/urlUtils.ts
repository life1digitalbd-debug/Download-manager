import type { FileCategory, MediaFormat } from '../types/browser';

export type OmniboxParseResult =
  | { kind: 'home' }
  | { kind: 'url'; url: string }
  | { kind: 'search'; query: string }
  | { kind: 'invalid'; error: string };

const UNSAFE_PROTOCOLS = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'mediastream:'];

export function parseOmniboxInput(rawInput: string): OmniboxParseResult {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed === 'about:home') {
    return { kind: 'home' };
  }

  const lower = trimmed.toLowerCase();
  if (UNSAFE_PROTOCOLS.some((p) => lower.startsWith(p))) {
    return {
      kind: 'invalid',
      error: 'This URL scheme is blocked for security. Enter an http:// or https:// address or a search query.',
    };
  }

  if (trimmed === '/api/sample/portal' || trimmed === 'sample://portal' || trimmed.startsWith('/api/sample/')) {
    return { kind: 'url', url: trimmed === 'sample://portal' ? '/api/sample/portal' : trimmed };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) {
        return { kind: 'invalid', error: 'Invalid URL: missing domain name.' };
      }
      return { kind: 'url', url: parsed.toString() };
    } catch {
      return { kind: 'invalid', error: 'Invalid URL format. Check the address and try again.' };
    }
  }

  // Detect domain-like input without scheme (no spaces, contains dot, e.g. example.com or docs.python.org/3)
  if (!/\s/.test(trimmed) && /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+([/:?#].*)?$/.test(trimmed)) {
    try {
      const candidate = new URL(`https://${trimmed}`);
      return { kind: 'url', url: candidate.toString() };
    } catch {
      return { kind: 'search', query: trimmed };
    }
  }

  // Catch bare localhost or IP attempts so server validation error triggers transparently if user explicitly typed a scheme/port
  if (!/\s/.test(trimmed) && /^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return { kind: 'url', url: `http://${trimmed}` };
  }

  return { kind: 'search', query: trimmed };
}

export function getDisplayHost(targetUrl: string): string {
  if (!targetUrl || targetUrl === 'about:home') return 'Home';
  if (targetUrl.startsWith('/api/sample/')) return 'Built-in Sandbox';
  if (targetUrl.startsWith('blob:')) return 'Downloaded Local File';
  try {
    return new URL(targetUrl).hostname;
  } catch {
    return targetUrl;
  }
}

export function getSafeImageSrc(imageUrl: string): string {
  const cleanUrl = imageUrl.split('#')[0];
  if (
    cleanUrl.startsWith('/api/sample/') ||
    cleanUrl.startsWith('blob:') ||
    /^data:image\/(?:png|jpeg|jpg|webp|gif|apng|bmp|avif|svg\+xml)(?:;|,)/i.test(cleanUrl)
  ) {
    return cleanUrl;
  }
  return `/api/image-preview?url=${encodeURIComponent(cleanUrl)}`;
}

export function getSafeVideoSrc(videoUrl: string, referer?: string): string {
  const cleanUrl = videoUrl.split('#')[0];
  if (cleanUrl.startsWith('/api/sample/') || cleanUrl.startsWith('blob:')) {
    return cleanUrl;
  }
  const base = `/api/video-preview?url=${encodeURIComponent(cleanUrl)}`;
  if (referer && /^https?:\/\//i.test(referer)) {
    return `${base}&referer=${encodeURIComponent(referer)}`;
  }
  return base;
}

export function getDownloadEndpointUrl(
  targetUrl: string,
  filename: string,
  throttleSample = false,
  referer?: string
): string {
  if (targetUrl.startsWith('/api/sample/')) {
    const sep = targetUrl.includes('?') ? '&' : '?';
    return `${targetUrl}${sep}download=1${throttleSample ? '&throttle=1' : ''}`;
  }
  const base = `/api/download?url=${encodeURIComponent(targetUrl)}&filename=${encodeURIComponent(filename)}`;
  if (referer && /^https?:\/\//i.test(referer)) {
    return `${base}&referer=${encodeURIComponent(referer)}`;
  }
  return base;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes) || bytes < 0) {
    return 'Unknown size';
  }
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** idx;
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return '0 B/s';
  return `${formatBytes(bps)}/s`;
}

export function formatMediaTypeLabel(item: {
  mediaFormat?: MediaFormat;
  extension: string;
  isAnimated?: boolean;
  frameCount?: number;
}): string {
  const extUpper = (item.extension || 'IMG').toUpperCase();
  if (item.mediaFormat === 'animated-gif') {
    return item.frameCount ? `Animated GIF · ${item.frameCount} frames` : 'Animated GIF';
  }
  if (item.mediaFormat === 'animated-webp') {
    return item.frameCount ? `Animated WebP · ${item.frameCount} frames` : 'Animated WebP';
  }
  if (item.mediaFormat === 'static-webp' || (item.extension?.toLowerCase() === 'webp' && !item.isAnimated)) {
    return item.frameCount === 1 ? 'Static WebP · 1 frame' : 'Static WebP';
  }
  if (item.mediaFormat === 'apng') {
    return item.frameCount ? `APNG · ${item.frameCount} frames` : 'Animated PNG (APNG)';
  }
  if (item.mediaFormat === 'video') {
    return `Video (${extUpper})`;
  }
  if (item.mediaFormat === 'svg' || item.extension?.toLowerCase() === 'svg') {
    return item.isAnimated ? 'Animated SVG Vector' : 'SVG Vector';
  }
  if (item.mediaFormat === 'svga' || item.extension?.toLowerCase() === 'svga') {
    return item.frameCount ? `SVGA 2.0 Animation · ${item.frameCount} frames` : 'SVGA 2.0 Animation';
  }
  if (item.isAnimated) {
    return item.frameCount ? `Animated ${extUpper} · ${item.frameCount} frames` : `Animated ${extUpper}`;
  }
  if (item.mediaFormat === 'static-image' && ['jpg', 'jpeg', 'png', 'gif', 'avif', 'bmp'].includes((item.extension || '').toLowerCase())) {
    const label = `Static ${extUpper === 'JPEG' ? 'JPG' : extUpper}`;
    return item.frameCount === 1 ? `${label} · 1 frame` : label;
  }
  return extUpper;
}

export function categorizeFromUrlOrFilename(
  targetUrl: string,
  filename = '',
  mimeType = ''
): {
  category: FileCategory;
  extension: string;
  defaultFilename: string;
} {
  const dataMimeMatch = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)[;,]/i.exec(targetUrl);
  const effectiveMime = mimeType || (dataMimeMatch ? dataMimeMatch[1].toLowerCase() : '');
  const defaultDataName =
    effectiveMime === 'image/svg+xml'
      ? 'animation.svg'
      : effectiveMime === 'application/x-svga' || effectiveMime === 'application/vnd.svga'
        ? 'animation.svga'
        : effectiveMime === 'image/webp'
          ? 'image.webp'
          : effectiveMime === 'image/gif'
            ? 'image.gif'
            : effectiveMime === 'image/jpeg' || effectiveMime === 'image/jpg'
              ? 'image.jpg'
              : 'image.png';
  const clean = (filename || (targetUrl.startsWith('data:') ? defaultDataName : targetUrl)).split('?')[0].split('#')[0];
  const parts = clean.split('/');
  const base = parts[parts.length - 1] || 'download';
  const dotIdx = base.lastIndexOf('.');
  let ext = dotIdx > 0 ? base.slice(dotIdx + 1).toLowerCase() : '';

  const cleanMime = effectiveMime.split(';')[0].trim().toLowerCase();
  if (!ext || ext === 'img' || ext === 'bin') {
    if (cleanMime === 'image/gif') ext = 'gif';
    else if (cleanMime === 'image/webp') ext = 'webp';
    else if (cleanMime === 'image/apng') ext = 'apng';
    else if (cleanMime === 'image/png') ext = 'png';
    else if (cleanMime === 'image/jpeg' || cleanMime === 'image/jpg') ext = 'jpg';
    else if (cleanMime === 'image/svg+xml') ext = 'svg';
    else if (cleanMime === 'application/x-svga' || cleanMime === 'application/vnd.svga') ext = 'svga';
    else if (cleanMime === 'video/mp4') ext = 'mp4';
    else if (cleanMime === 'video/webm') ext = 'webm';
    else if (cleanMime === 'video/ogg') ext = 'ogv';
  }

  let category: FileCategory = 'other';
  if (
    cleanMime.startsWith('image/') ||
    ['jpg', 'jpeg', 'png', 'apng', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico'].includes(ext)
  ) {
    category = 'image';
  } else if (cleanMime.startsWith('video/') || ['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv'].includes(ext)) {
    category = 'video';
  } else if (cleanMime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'weba'].includes(ext)) {
    category = 'audio';
  } else if (
    cleanMime === 'application/pdf' ||
    cleanMime.startsWith('text/') ||
    ['pdf', 'txt', 'csv', 'json', 'md', 'doc', 'docx'].includes(ext)
  ) {
    category = 'document';
  } else if (cleanMime.includes('zip') || ['zip', 'gz', 'tar', '7z', 'rar'].includes(ext)) {
    category = 'archive';
  }

  return {
    category,
    extension: ext || 'bin',
    defaultFilename: base,
  };
}
