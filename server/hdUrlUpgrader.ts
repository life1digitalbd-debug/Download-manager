import { probeMediaUrl, type MediaProbeResult } from './mediaProbe.ts';
import { validatePublicUrl } from './security.ts';

export interface HdUpgradeResult {
  upgraded: boolean;
  url: string;
  probe: MediaProbeResult | null;
}

export interface HdUpgradeOptions {
  baseUrl?: string;
  referer?: string;
  currentProbe?: MediaProbeResult | null;
  probeFn?: (url: string, referer?: string) => Promise<MediaProbeResult | null>;
  maxCandidates?: number;
}

const KNOWN_RESIZE_QUERY_HOSTS_RE =
  /(?:^|\.)(?:unsplash\.com|imgix\.net|cloudinary\.com|shopify\.com|shopifycdn\.com|wp\.com|fastly\.net|akamaihd\.net|cloudfront\.net|wixstatic\.com|ctfassets\.net|sanity\.io|storyblok\.com|contentful\.com|prismic\.io|squarespace-cdn\.com|bigcommerce\.com|etsystatic\.com|ebayimg\.com|flixcart\.com|alicdn\.com|lazcdn\.com|daraz\.\w+|slatic\.net|pinimg\.com|twimg\.com|googleusercontent\.com|ggpht\.com|blogspot\.com|fbcdn\.net|cdninstagram\.com|scene7\.com|nike\.com|adidas\.com|zara\.net|hm\.com)$/i;

const RESIZE_QUERY_PARAMS = [
  'w',
  'width',
  'h',
  'height',
  'sz',
  'size',
  'resize',
  'fit',
  'crop',
  'dpr',
  'maxwidth',
  'maxheight',
  'maxw',
  'maxh',
  'imwidth',
  'imheight',
  'wid',
  'hei',
  'sw',
  'sh',
];

function safePush(list: string[], seen: Set<string>, candidate: string | null | undefined, original: string): void {
  if (!candidate) return;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed === original || seen.has(trimmed)) return;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    const normalized = parsed.toString();
    if (normalized === original || seen.has(normalized)) return;
    seen.add(normalized);
    list.push(normalized);
  } catch {
    // Ignore malformed candidate URLs
  }
}

/**
 * Generates ordered, high-confidence full-resolution / master image URL candidates
 * for common e-commerce, social, CMS, and image CDN thumbnail patterns.
 * Returns an empty array if the URL does not match a known downscaling pattern.
 */
export function getHdCandidateUrls(rawUrl: string, baseUrl?: string): string[] {
  if (!rawUrl || typeof rawUrl !== 'string') return [];
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    return [];
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];

  const original = parsed.toString();
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  // Never rewrite video, audio, SVGA, archive, or document URLs
  if (
    /\.(?:mp4|webm|mov|ogv|m4v|mkv|avi|3gp|mp3|wav|ogg|m4a|flac|aac|weba|svga|zip|gz|tar|rar|7z|pdf|docx?|xlsx?|pptx?|csv|json|txt)$/i.test(
      pathname
    )
  ) {
    return [];
  }

  const candidates: string[] = [];
  const seen = new Set<string>([original]);

  // 1. Next.js /_next/image?url=...&w=256&q=75 -> unwrap original source image
  if (pathname.includes('/_next/image')) {
    const inner = parsed.searchParams.get('url');
    if (inner) {
      let unwrapped: string | null = null;
      try {
        unwrapped = new URL(inner, baseUrl || parsed.origin).toString();
      } catch {
        unwrapped = null;
      }
      if (unwrapped) {
        safePush(candidates, seen, unwrapped, original);
        // Recursively check if the unwrapped URL is itself a CDN thumbnail
        for (const nested of getHdCandidateUrls(unwrapped, baseUrl || parsed.origin)) {
          safePush(candidates, seen, nested, original);
        }
      }
    }
  }

  // 2. AliExpress / Alibaba / Taobao / Daraz / Lazada (alicdn, lazcdn, drz, slatic)
  if (
    /(?:^|\.)(?:alicdn\.com|lazcdn\.com|daraz\.[a-z.]+|drz\.com|slatic\.net|aliexpress-media\.com|tbcdn\.cn)$/i.test(host) ||
    /\.(?:jpe?g|png|webp)_\d+x\d+/i.test(pathname)
  ) {
    // e.g. ...jpg_220x220q75.jpg_.webp -> ...jpg
    const stripped = pathname.replace(
      /(\.(?:jpe?g|png|webp|gif))_(?:\d+x\d+|q\d+|s\d+|sum|xz|b)[^/]*$/i,
      '$1'
    );
    if (stripped !== pathname) {
      const u = new URL(original);
      u.pathname = stripped;
      u.search = '';
      safePush(candidates, seen, u.toString(), original);
    }
    const strippedWebpTail = pathname.replace(/_\.webp$/i, '');
    if (strippedWebpTail !== pathname) {
      const u = new URL(original);
      u.pathname = strippedWebpTail;
      safePush(candidates, seen, u.toString(), original);
    }
    const strippedAnySuffix = pathname.replace(/_\d+x\d+[a-z0-9._-]*(\.(?:jpe?g|png|webp|gif))$/i, '$1');
    if (strippedAnySuffix !== pathname) {
      const u = new URL(original);
      u.pathname = strippedAnySuffix;
      u.search = '';
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 3. Amazon (media-amazon.com, images-amazon.com)
  if (/(?:^|\.)(?:media-amazon\.com|images-amazon\.com|ssl-images-amazon\.com|images-na\.ssl-images-amazon\.com)$/i.test(host)) {
    const stripped = pathname.replace(/\._[A-Za-z0-9_,-]+_\.(?=(?:jpe?g|png|webp|gif)$)/i, '.');
    if (stripped !== pathname) {
      const u = new URL(original);
      u.pathname = stripped;
      safePush(candidates, seen, u.toString(), original);
    }
    const sl1500 = pathname.replace(/\._[A-Za-z0-9_,-]+_\.(?=(?:jpe?g|png|webp|gif)$)/i, '._SL1500_.');
    if (sl1500 !== pathname && sl1500 !== stripped) {
      const u = new URL(original);
      u.pathname = sl1500;
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 4. Flipkart (rukminim*.flixcart.com)
  if (/(?:^|\.)(?:flixcart\.com|flipkart\.com)$/i.test(host) || /\/image\/\d+\/\d+\//.test(pathname)) {
    if (/\/image\/\d+\/\d+\//.test(pathname)) {
      const u = new URL(original);
      u.pathname = pathname.replace(/\/image\/\d+\/\d+\//, '/image/1600/1600/');
      if (u.searchParams.has('q')) u.searchParams.set('q', '100');
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 5. Shopify (cdn.shopify.com or /cdn/shop/)
  if (/(?:^|\.)(?:shopify\.com|shopifycdn\.com)$/i.test(host) || pathname.includes('/cdn/shop/')) {
    const u = new URL(original);
    let changed = false;
    const strippedPath = pathname.replace(
      /_(?:pico|icon|thumb|small|compact|medium|large|grande|master|\d*x\d*)(?:@2x|@3x)?(?:_crop_(?:center|top|bottom|left|right))?(\.(?:jpe?g|png|webp|gif|avif))$/i,
      '$1'
    );
    if (strippedPath !== pathname) {
      u.pathname = strippedPath;
      changed = true;
    }
    for (const p of ['width', 'height', 'crop', 'pad_color', 'v_w']) {
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        changed = true;
      }
    }
    if (changed) {
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 6. Cloudinary (/image/upload/<transforms>/v123/...)
  if (host.includes('cloudinary.com') || pathname.includes('/image/upload/')) {
    const match = /^(.*\/image\/upload\/)([^/]+(?:,[^/]+)*\/)((?:v\d+\/)?.+)$/i.exec(pathname);
    if (match) {
      const [, prefix, transformSeg, tail] = match;
      const looksLikeTransform =
        /(?:^|,)(?:w|h|c|q|f|dpr|e|ar|g|fl|r|bo|b|z|t)_/i.test(transformSeg) &&
        !/^v\d+\/$/i.test(transformSeg);
      if (looksLikeTransform) {
        const u = new URL(original);
        u.pathname = `${prefix}${tail}`;
        safePush(candidates, seen, u.toString(), original);
      }
    }
  }

  // 7. Google / Blogger (googleusercontent.com, ggpht.com, blogspot.com)
  if (/(?:^|\.)(?:googleusercontent\.com|ggpht\.com|blogspot\.com|blogger\.com)$/i.test(host)) {
    const eqResized = original.replace(/=(?:s|w|h)\d+(?:-[a-z0-9]+)*(?:[?#]|$)/i, (m) => {
      const tail = m.endsWith('?') || m.endsWith('#') ? m.slice(-1) : '';
      return `=s0${tail}`;
    });
    if (eqResized !== original) {
      safePush(candidates, seen, eqResized, original);
    }
    const pathResized = pathname.replace(/\/(?:s|w|h)\d+(?:-[a-z0-9]+)*\//i, '/s0/');
    if (pathResized !== pathname) {
      const u = new URL(original);
      u.pathname = pathResized;
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 8. Twitter / X (pbs.twimg.com)
  if (host === 'pbs.twimg.com' || host.endsWith('.twimg.com')) {
    const u = new URL(original);
    const curName = (u.searchParams.get('name') || '').toLowerCase();
    if (curName !== 'orig') {
      u.searchParams.set('name', 'orig');
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 9. Wikimedia (upload.wikimedia.org/wikipedia/.../thumb/.../320px-File.jpg)
  if (host === 'upload.wikimedia.org' && pathname.includes('/thumb/')) {
    const match = /^(.*\/wikipedia\/[^/]+)\/thumb\/(.+)\/[^/]+$/i.exec(pathname);
    if (match) {
      const u = new URL(original);
      u.pathname = `${match[1]}/${match[2]}`;
      u.search = '';
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 10. eBay (i.ebayimg.com) -> upgrade s-l300 / s-l500 to s-l1600
  if (host.endsWith('ebayimg.com')) {
    const upgraded = pathname.replace(/\/s-l\d+\.(jpe?g|png|webp)$/i, '/s-l1600.$1');
    if (upgraded !== pathname) {
      const u = new URL(original);
      u.pathname = upgraded;
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 11. Pinterest (i.pinimg.com) -> /236x/ or /474x/ or /736x/ -> /originals/
  if (host.endsWith('pinimg.com')) {
    const upgraded = pathname.replace(/\/\d+x(?:\d+)?\//i, '/originals/');
    if (upgraded !== pathname) {
      const u = new URL(original);
      u.pathname = upgraded;
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // 12. WordPress / WooCommerce cropped thumbnails: image-300x300.jpg -> image.jpg
  const wpStripped = pathname.replace(/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp|gif|avif))$/i, '$1');
  if (wpStripped !== pathname) {
    const u = new URL(original);
    u.pathname = wpStripped;
    safePush(candidates, seen, u.toString(), original);
  }

  // 13. Generic / Imgix / Unsplash / Jetpack / CDN query resize stripping
  const isKnownCdnHost = KNOWN_RESIZE_QUERY_HOSTS_RE.test(host);
  const hasExplicitResizeParams = RESIZE_QUERY_PARAMS.some((p) => parsed.searchParams.has(p));
  if (hasExplicitResizeParams && (isKnownCdnHost || /\.(?:jpe?g|png|webp|gif|avif)$/i.test(pathname))) {
    const u = new URL(original);
    let modified = false;
    for (const p of RESIZE_QUERY_PARAMS) {
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        modified = true;
      }
    }
    const qVal = Number(u.searchParams.get('q') || u.searchParams.get('quality') || '');
    if (Number.isFinite(qVal) && qVal > 0 && qVal < 95) {
      if (u.searchParams.has('q')) u.searchParams.delete('q');
      if (u.searchParams.has('quality')) u.searchParams.delete('quality');
      modified = true;
    }
    if (u.searchParams.get('auto') === 'format' || u.searchParams.get('auto') === 'compress') {
      u.searchParams.delete('auto');
      modified = true;
    }
    if (modified) {
      safePush(candidates, seen, u.toString(), original);
    }
  }

  // Special case: Jetpack i0.wp.com / i1.wp.com / i2.wp.com proxy -> direct origin or stripped query
  if (/^i[0-3]\.wp\.com$/i.test(host)) {
    const originPath = pathname.replace(/^\/+/, '');
    if (originPath.includes('.')) {
      safePush(candidates, seen, `https://${originPath}`, original);
    }
  }

  return candidates;
}

/**
 * Probes candidate full-HD URLs and upgrades only when the candidate is verified
 * to be a real, accessible, strictly higher-quality image (never breaking working URLs).
 */
export async function resolveBestHdImageUrl(
  rawUrl: string,
  options: HdUpgradeOptions = {}
): Promise<HdUpgradeResult> {
  const candidates = getHdCandidateUrls(rawUrl, options.baseUrl);
  if (candidates.length === 0) {
    return {
      upgraded: false,
      url: rawUrl,
      probe: options.currentProbe ?? null,
    };
  }

  const probeFn =
    options.probeFn ||
    ((target: string, ref?: string) => probeMediaUrl(target, ref ? { referer: ref } : undefined));

  const currentProbe = options.currentProbe ?? null;
  const curPixels =
    currentProbe?.width && currentProbe?.height ? currentProbe.width * currentProbe.height : 0;
  const curSize = currentProbe?.sizeBytes || 0;
  const maxCandidates = Math.max(1, Math.min(4, options.maxCandidates ?? 3));

  let bestUrl = rawUrl;
  let bestProbe: MediaProbeResult | null = currentProbe;
  let bestPixels = curPixels;
  let bestSize = curSize;
  let upgraded = false;

  for (const cand of candidates.slice(0, maxCandidates)) {
    const check = await validatePublicUrl(cand);
    if (!check.ok) continue;

    let candProbe: MediaProbeResult | null = null;
    try {
      candProbe = await probeFn(cand, options.referer);
    } catch {
      candProbe = null;
    }

    if (!candProbe || candProbe.accessRestricted) continue;
    const cleanMime = (candProbe.mimeType || '').split(';')[0].trim().toLowerCase();
    if (!cleanMime.startsWith('image/')) continue;

    const hdPixels = candProbe.width && candProbe.height ? candProbe.width * candProbe.height : 0;
    const hdSize = candProbe.sizeBytes || 0;

    let isBetter = false;
    if (hdPixels > 0 && bestPixels > 0) {
      // Strictly larger pixel resolution wins
      isBetter = hdPixels > bestPixels * 1.04;
    } else if (hdPixels > 0 && bestPixels === 0) {
      // Candidate has verified image dimensions while current did not
      isBetter = bestSize === 0 || hdSize === 0 || hdSize >= bestSize * 0.9;
    } else if (hdSize > 0 && bestSize > 0) {
      // No dimensions available: require noticeably larger file size
      isBetter = hdSize > bestSize * 1.15;
    } else if (!currentProbe && hdSize > 0) {
      isBetter = true;
    }

    if (isBetter) {
      bestUrl = candProbe.finalUrl || cand;
      bestProbe = candProbe;
      bestPixels = hdPixels;
      bestSize = hdSize;
      upgraded = true;
    }
  }

  return {
    upgraded,
    url: bestUrl,
    probe: bestProbe,
  };
}
