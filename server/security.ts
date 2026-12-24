import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import type { FileCategory } from '../src/types/browser.ts';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.aws.internal',
  'instance-data',
]);

const EXECUTABLE_EXTENSIONS = new Set([
  'exe',
  'dll',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'ps1',
  'vbs',
  'vbe',
  'jse',
  'wsf',
  'sh',
  'bash',
  'apk',
  'app',
  'dmg',
  'pkg',
]);

const BLOCKED_EXECUTABLE_MIMES = new Set([
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-sh',
  'application/x-csh',
  'application/x-bat',
  'application/vnd.microsoft.portable-executable',
]);

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/apng': 'apng',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'weba',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/gzip': 'gz',
  'application/json': 'json',
  'application/x-svga': 'svga',
  'application/vnd.svga': 'svga',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'text/html': 'html',
  'text/markdown': 'md',
};

export function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    num = (num << 8) + octet;
  }
  return num >>> 0;
}

function inIpv4Cidr(ipInt: number, networkIp: string, prefixLen: number): boolean {
  const netInt = ipv4ToInt(networkIp);
  if (netInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  if (ipInt === null) return true;

  const blockedRanges: Array<[string, number]> = [
    ['0.0.0.0', 8],       // Current network
    ['10.0.0.0', 8],      // RFC 1918 private
    ['100.64.0.0', 10],   // Carrier-grade NAT (RFC 6598)
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local & cloud metadata
    ['172.16.0.0', 12],   // RFC 1918 private
    ['192.0.0.0', 24],    // IETF protocol assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.168.0.0', 16],  // RFC 1918 private
    ['198.18.0.0', 15],   // Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4],     // Reserved / broadcast
  ];

  return blockedRanges.some(([netIp, prefix]) => inIpv4Cidr(ipInt, netIp, prefix));
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripIpv6Brackets(rawIp).split('%')[0].toLowerCase();
  const ipVersion = net.isIP(ip);
  if (ipVersion === 0) return true;
  if (ipVersion === 4) return isPrivateOrReservedIpv4(ip);

  // IPv6 checks
  if (ip === '::' || ip === '::1') return true;

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return isPrivateOrReservedIpv4(tail);
    }
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
  }

  // Unique local addresses (fc00::/7 -> fc00..fdff)
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
  // Link-local (fe80::/10 -> fe80..febf)
  if (/^fe[89ab][0-9a-f]/i.test(ip)) return true;
  // Multicast (ff00::/8)
  if (ip.startsWith('ff')) return true;

  return false;
}

export type UrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; reason: string; statusCode: number };

export async function validatePublicUrl(rawUrl: string): Promise<UrlValidationResult> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, reason: 'A valid URL is required.', statusCode: 400 };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { ok: false, reason: 'URL exceeds the maximum allowed length.', statusCode: 400 };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid URL format. Include a valid domain such as https://example.com.', statusCode: 400 };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Unsupported URL protocol "${parsed.protocol}". Only http and https are permitted.`,
      statusCode: 400,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: 'Embedded URL credentials are not permitted.',
      statusCode: 400,
    };
  }

  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (!hostname) {
    return { ok: false, reason: 'URL must include a valid hostname.', statusCode: 400 };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.arpa')
  ) {
    return {
      ok: false,
      reason: 'Access to localhost, internal, or metadata hostnames is blocked for security.',
      statusCode: 403,
    };
  }

  // Literal IP check
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      return {
        ok: false,
        reason: 'Access to private, loopback, or link-local IP addresses is blocked.',
        statusCode: 403,
      };
    }
    return { ok: true, url: parsed };
  }

  // Resolve DNS to guard against private network aliases or DNS rebinding
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      return { ok: false, reason: `Could not resolve hostname "${hostname}".`, statusCode: 502 };
    }
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        return {
          ok: false,
          reason: 'Destination resolves to a private or reserved network address and is blocked.',
          statusCode: 403,
        };
      }
    }
  } catch {
    return {
      ok: false,
      reason: `Unable to resolve host "${hostname}". Check the domain name and try again.`,
      statusCode: 502,
    };
  }

  return { ok: true, url: parsed };
}

export async function safeFetchWithRedirects(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxRedirects?: number;
  } = {}
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 15000;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const check = await validatePublicUrl(currentUrl);
    if (!check.ok) {
      const error = new Error(check.reason) as Error & { statusCode?: number };
      error.statusCode = check.statusCode;
      throw error;
    }

    const response = await fetch(check.url.toString(), {
      method: options.method ?? 'GET',
      headers: {
        'User-Agent': 'UniversalBrowserManager/1.0 (+https://example.org; WebStandards)',
        Accept: '*/*',
        ...options.headers,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const isRedirect = response.status >= 300 && response.status < 400;
    const location = response.headers.get('location');

    if (isRedirect && location) {
      if (hop === maxRedirects) {
        const error = new Error('Too many redirects from destination server.') as Error & { statusCode?: number };
        error.statusCode = 502;
        throw error;
      }
      // Cancel unread redirect body
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation errors
      }
      currentUrl = new URL(location, check.url).toString();
      continue;
    }

    return { response, finalUrl: check.url.toString() };
  }

  const error = new Error('Redirect limit exceeded.') as Error & { statusCode?: number };
  error.statusCode = 502;
  throw error;
}

export function inferExtensionFromMime(mimeType: string): string {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[clean]) return MIME_TO_EXT[clean];
  if (clean.startsWith('image/')) return clean.slice('image/'.length).replace(/[^a-z0-9]/g, '') || 'img';
  if (clean.startsWith('video/')) return clean.slice('video/'.length).replace(/[^a-z0-9]/g, '') || 'mp4';
  if (clean.startsWith('audio/')) return clean.slice('audio/'.length).replace(/[^a-z0-9]/g, '') || 'mp3';
  return '';
}

export function sanitizeFilename(rawName: string, fallbackExt = ''): string {
  const base = path.basename(rawName.split('?')[0].split('#')[0] || 'download');
  let cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();

  if (!cleaned) {
    cleaned = 'download';
  }

  if (cleaned.length > 120) {
    const ext = path.extname(cleaned);
    const stem = cleaned.slice(0, 120 - ext.length);
    cleaned = `${stem}${ext}`;
  }

  const currentExt = path.extname(cleaned).replace('.', '').toLowerCase();
  if (EXECUTABLE_EXTENSIONS.has(currentExt)) {
    cleaned = `${cleaned}.txt`;
  } else if (!currentExt && fallbackExt) {
    const safeExt = fallbackExt.replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (safeExt && !EXECUTABLE_EXTENSIONS.has(safeExt)) {
      cleaned = `${cleaned}.${safeExt}`;
    }
  }

  return cleaned;
}

export function parseContentDispositionFilename(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const utfMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(headerValue);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utfMatch[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(headerValue);
  if (plainMatch?.[1]) {
    return plainMatch[1].trim();
  }
  return null;
}

export function isAllowedDownloadContentType(mimeType: string, extension: string): boolean {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  if (BLOCKED_EXECUTABLE_MIMES.has(clean)) return false;
  if (EXECUTABLE_EXTENSIONS.has(extension.toLowerCase())) return false;
  return true;
}

const COMPATIBLE_EXT_GROUPS: string[][] = [
  ['jpg', 'jpeg'],
  ['png', 'apng'],
  ['tif', 'tiff'],
  ['htm', 'html'],
  ['mp4', 'm4v'],
];

function areExtensionsCompatible(extA: string, extB: string): boolean {
  const a = extA.toLowerCase();
  const b = extB.toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  return COMPATIBLE_EXT_GROUPS.some((group) => group.includes(a) && group.includes(b));
}

export function inferMimeFromExtension(ext: string): string {
  const clean = ext.replace('.', '').trim().toLowerCase();
  if (clean === 'apng') return 'image/apng';
  if (clean === 'jpeg') return 'image/jpeg';
  const entry = Object.entries(MIME_TO_EXT).find(([, mappedExt]) => mappedExt === clean);
  return entry ? entry[0] : '';
}

export function resolvePreservedFilename(
  requestedFilename: string,
  cdName: string | null,
  urlBase: string,
  upstreamContentType: string,
  signatureVerified = false
): { filename: string; extension: string; effectiveMimeType: string } {
  const cleanMime = upstreamContentType.split(';')[0].trim().toLowerCase();
  const isGenericMime = !cleanMime || cleanMime === 'application/octet-stream' || cleanMime === 'binary/octet-stream';
  const mimeExt = isGenericMime ? '' : inferExtensionFromMime(cleanMime);
  const rawCandidate = cdName || requestedFilename || urlBase || 'download';
  let sanitized = sanitizeFilename(rawCandidate, mimeExt);
  let currentExt = path.extname(sanitized).replace('.', '').toLowerCase();

  if (mimeExt && !isGenericMime) {
    const isGenericOrMissing = !currentExt || currentExt === 'img' || currentExt === 'bin';
    const isIncompatibleGuess =
      Boolean(currentExt) &&
      !areExtensionsCompatible(currentExt, mimeExt) &&
      (signatureVerified || !cdName);
    if (isGenericOrMissing || isIncompatibleGuess) {
      const stem = currentExt ? sanitized.slice(0, -(currentExt.length + 1)) : sanitized;
      sanitized = sanitizeFilename(`${stem || 'download'}.${mimeExt}`, mimeExt);
      currentExt = path.extname(sanitized).replace('.', '').toLowerCase();
    }
  }

  const finalExt = currentExt || mimeExt || 'bin';
  const effectiveMimeType =
    !isGenericMime
      ? cleanMime
      : inferMimeFromExtension(finalExt) || 'application/octet-stream';

  return {
    filename: sanitized,
    extension: finalExt,
    effectiveMimeType,
  };
}

export function categorizeFile(mimeType: string, extension: string): FileCategory {
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  const ext = extension.toLowerCase();

  if (clean.startsWith('image/') || ['jpg', 'jpeg', 'png', 'apng', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico'].includes(ext)) {
    return 'image';
  }
  if (clean.startsWith('video/') || ['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv'].includes(ext)) {
    return 'video';
  }
  if (clean.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'weba'].includes(ext)) {
    return 'audio';
  }
  if (
    clean === 'application/pdf' ||
    clean.startsWith('text/') ||
    ['pdf', 'txt', 'csv', 'json', 'md', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)
  ) {
    return 'document';
  }
  if (
    clean.includes('zip') ||
    clean.includes('gzip') ||
    clean.includes('tar') ||
    ['zip', 'gz', 'tar', '7z', 'rar'].includes(ext)
  ) {
    return 'archive';
  }
  return 'other';
}
