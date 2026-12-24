import path from 'node:path';
import * as cheerio from 'cheerio';
import type {
  DetectedImage,
  DetectedLink,
  DetectedMedia,
  MediaFormat,
  PageInspectionResult,
  ReaderBlock,
} from '../src/types/browser.ts';
import { resolveBestHdImageUrl } from './hdUrlUpgrader.ts';
import { analyzeMediaBuffer, probeMediaUrl, type MediaProbeResult } from './mediaProbe.ts';
import {
  categorizeFile,
  inferExtensionFromMime,
  isAllowedDownloadContentType,
  parseContentDispositionFilename,
  resolvePreservedFilename,
  safeFetchWithRedirects,
  sanitizeFilename,
} from './security.ts';
import { getSamplePortalHtml } from './sampleAssets.ts';

const DOWNLOADABLE_EXTENSIONS = new Set([
  'mp4',
  'webm',
  'mov',
  'ogv',
  'm4v',
  'mkv',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'pdf',
  'zip',
  'gz',
  'tar',
  'jpg',
  'jpeg',
  'png',
  'apng',
  'webp',
  'gif',
  'svg',
  'avif',
  'svga',
  'csv',
  'json',
  'txt',
  'md',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
]);

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'apng', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv']);

function checkFramePolicy(headers: Headers): { embeddable: boolean; reason?: string } {
  const xfo = (headers.get('x-frame-options') || '').trim().toUpperCase();
  if (xfo.includes('DENY')) {
    return { embeddable: false, reason: 'Website sets X-Frame-Options: DENY.' };
  }
  if (xfo.includes('SAMEORIGIN')) {
    return { embeddable: false, reason: 'Website sets X-Frame-Options: SAMEORIGIN.' };
  }
  if (xfo.includes('ALLOW-FROM')) {
    return { embeddable: false, reason: `Website sets X-Frame-Options: ${xfo}.` };
  }

  const csp = headers.get('content-security-policy') || '';
  const faMatch = /frame-ancestors\s+([^;]+)/i.exec(csp);
  if (faMatch?.[1]) {
    const directive = faMatch[1].trim().toLowerCase();
    if (directive.includes("'none'") || directive.includes("'self'") || !directive.includes('*')) {
      return {
        embeddable: false,
        reason: `Website sets Content-Security-Policy frame-ancestors (${faMatch[1].trim()}).`,
      };
    }
  }

  return { embeddable: true };
}

function resolveCandidateUrl(raw: string | undefined, baseUrl: string, allowSampleRelative = false): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('mediastream:') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('#')
  ) {
    return null;
  }
  if (allowSampleRelative && trimmed.startsWith('/api/sample/')) {
    return trimmed;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function pickBestSrcsetUrl(srcset: string | undefined, baseUrl: string, allowSampleRelative = false): string | null {
  if (!srcset) return null;
  const candidates = srcset
    .split(',')
    .map((entry) => entry.trim().split(/\s+/))
    .filter((parts) => parts[0])
    .map((parts) => {
      const descriptor = parts[1] || '1x';
      let score = 1;
      if (descriptor.endsWith('w')) {
        score = parseInt(descriptor, 10) || 1;
      } else if (descriptor.endsWith('x')) {
        score = (parseFloat(descriptor) || 1) * 1000;
      }
      return { url: parts[0], score };
    })
    .sort((a, b) => b.score - a.score);

  for (const candidate of candidates) {
    const resolved = resolveCandidateUrl(candidate.url, baseUrl, allowSampleRelative);
    if (resolved) return resolved;
  }
  return null;
}

function getCleanPathExtension(targetUrl: string): string {
  const cleanPath = targetUrl.split('?')[0].split('#')[0];
  return path.extname(cleanPath).replace('.', '').toLowerCase();
}

function extractFilenameFromUrl(targetUrl: string, fallbackExt = ''): string {
  try {
    const parsed = targetUrl.startsWith('/') ? new URL(targetUrl, 'https://sample.local') : new URL(targetUrl);
    const raw = path.basename(parsed.pathname) || 'resource';
    return sanitizeFilename(raw, fallbackExt);
  } catch {
    return sanitizeFilename('resource', fallbackExt);
  }
}

function inferInitialFormatFromExtension(ext: string, explicitMime = ''): {
  mediaFormat: MediaFormat;
  isAnimated: boolean;
} {
  const cleanMime = explicitMime.split(';')[0].trim().toLowerCase();
  if (cleanMime === 'image/apng' || ext === 'apng') {
    return { mediaFormat: 'apng', isAnimated: true };
  }
  if (cleanMime === 'image/gif' || ext === 'gif') {
    return { mediaFormat: 'animated-gif', isAnimated: true };
  }
  if (cleanMime === 'image/webp' || ext === 'webp') {
    return { mediaFormat: 'static-webp', isAnimated: false };
  }
  if (cleanMime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
    return { mediaFormat: 'video', isAnimated: true };
  }
  if (cleanMime === 'image/svg+xml' || ext === 'svg') {
    return { mediaFormat: 'svg', isAnimated: false };
  }
  if (cleanMime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
    return { mediaFormat: 'static-image', isAnimated: false };
  }
  return { mediaFormat: 'unknown', isAnimated: false };
}

function looksLikePlaceholderOrThumbnailUrl(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return /(?:^|[/_.-])(blank|spacer|placeholder|pixel|1x1|loading|spinner|lqip|blur|lazy|default[-_]thumb|thumb(?:nail)?s?)(?:[/_.-]|$)/i.test(
    lower
  );
}

function looksLikeHtmlViewerRoute(rawUrl: string): boolean {
  try {
    const clean = (rawUrl.startsWith('/') ? new URL(rawUrl, 'https://sample.local') : new URL(rawUrl)).pathname.toLowerCase();
    return (
      /\/(?:wiki\/)?(?:file|image|media|special|category):/i.test(clean) ||
      /\/blob\//.test(clean)
    );
  } catch {
    return false;
  }
}

const BOILERPLATE_TAG_SELECTOR =
  'header, nav, footer, aside, [role="banner"], [role="navigation"], [role="complementary"], [role="contentinfo"]';

const NOISE_CLASS_ID_RE =
  /(?:^|[\s_-])(related|recommend(?:ed|ations)?|similar|upsell|cross-?sell|also-?like|you-may-like|more-items|other-?(?:products|items|frames)|sidebar|widget|advert|ad-?slot|adsbox|sponsor(?:ed)?|promo-?banner|cookie|newsletter|social-?share|payment-?icons?|breadcrumb|mega-?menu|navbar|footer|site-logo|brand-logo)(?:$|[\s_-])/i;

const UI_CHROME_URL_RE =
  /(?:^|[/_.-])(logo|favicon|sprite|badge|avatar|emoji|star|rating|arrow|chevron|caret|social|facebook|twitter|instagram|youtube|tiktok|visa|mastercard|paypal|apple-pay|google-pay|spacer|pixel|1x1|blank)(?:[/_.-]|$)/i;

const PRODUCT_URL_ROUTE_RE =
  /(?:\/(?:products?|items?|frames?|gifts?|goods|listings?|sku|merch|detail|dp|gp\/product|p)\/|[?&](?:product|item|frame|sku|goods|id|pid|product_id)=)/i;

const PRODUCT_CONTAINER_SELECTOR =
  '#product, #product-detail, [data-product-id], [data-item-id], [itemtype*="Product" i], [class*="product-detail" i], [class*="product-gallery" i], [class*="product-media" i], [class*="product-hero" i], [class*="product-view" i], [class*="item-detail" i], [class*="frame-detail" i], [class*="pdp-" i]';

function extractUrlMatchTokens(rawUrl: string): string[] {
  const stop = new Set([
    'http', 'https', 'www', 'com', 'net', 'org', 'io', 'html', 'htm', 'php', 'asp',
    'product', 'products', 'item', 'items', 'gift', 'gifts', 'frame', 'frames',
    'detail', 'details', 'shop', 'store', 'page', 'view', 'index', 'id', 'pid',
    'sku', 'ref', 'utm', 'source', 'web',
  ]);
  try {
    const parsed = rawUrl.startsWith('/') ? new URL(rawUrl, 'https://sample.local') : new URL(rawUrl);
    const raw = `${parsed.pathname} ${parsed.searchParams.toString()}`;
    return raw
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => (t.length >= 3 || /^\d{2,}$/.test(t)) && !stop.has(t));
  } catch {
    return [];
  }
}

function extractFilenameStem(targetUrl: string): string {
  const clean = targetUrl.split('?')[0].split('#')[0];
  const base = path.basename(clean).toLowerCase();
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  return stem.replace(/[-_](?:thumb|thumbnail|preview|static|poster|small|medium|large|\d+x\d+)$/i, '');
}

function isInsideNoiseContainer($: cheerio.CheerioAPI, el: cheerio.Cheerio<any>): boolean {
  if (el.closest(BOILERPLATE_TAG_SELECTOR).length > 0) return true;
  const parents = el.parents();
  for (let i = 0; i < parents.length; i += 1) {
    const p = parents.eq(i);
    const cls = p.attr('class') || '';
    const id = p.attr('id') || '';
    if ((cls && NOISE_CLASS_ID_RE.test(cls)) || (id && NOISE_CLASS_ID_RE.test(id))) {
      return true;
    }
  }
  const selfCls = el.attr('class') || '';
  const selfId = el.attr('id') || '';
  return Boolean((selfCls && NOISE_CLASS_ID_RE.test(selfCls)) || (selfId && NOISE_CLASS_ID_RE.test(selfId)));
}

function looksLikeUiChromeOrLogo(url: string, alt: string, w?: number, h?: number): boolean {
  if (Number.isFinite(w) && w! > 0 && w! <= 48 && Number.isFinite(h) && h! > 0 && h! <= 48) {
    return true;
  }
  if (UI_CHROME_URL_RE.test(url) || /\b(logo|icon|badge|sponsor|advertisement|banner ad|payment)\b/i.test(alt)) {
    return true;
  }
  return false;
}

interface JsonLdProductInfo {
  hasProductType: boolean;
  productName?: string;
  imageUrls: string[];
  videoUrls: string[];
}

function extractJsonLdProductInfo(
  $: cheerio.CheerioAPI,
  baseUrl: string,
  allowSample: boolean
): JsonLdProductInfo {
  const info: JsonLdProductInfo = {
    hasProductType: false,
    imageUrls: [],
    videoUrls: [],
  };
  const seenImg = new Set<string>();
  const seenVid = new Set<string>();

  const pushImgUrl = (val: unknown) => {
    if (typeof val === 'string') {
      const resolved = resolveCandidateUrl(val, baseUrl, allowSample);
      if (resolved && !seenImg.has(resolved)) {
        seenImg.add(resolved);
        info.imageUrls.push(resolved);
      }
    } else if (Array.isArray(val)) {
      val.forEach(pushImgUrl);
    } else if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      pushImgUrl(obj.contentUrl || obj.url);
    }
  };

  const pushVidUrl = (val: unknown) => {
    if (typeof val === 'string') {
      const resolved = resolveCandidateUrl(val, baseUrl, allowSample);
      if (resolved && !isSegmentedOrEphemeralStreamUrl(resolved).restricted && !seenVid.has(resolved)) {
        seenVid.add(resolved);
        info.videoUrls.push(resolved);
      }
    } else if (Array.isArray(val)) {
      val.forEach(pushVidUrl);
    } else if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      pushVidUrl(obj.contentUrl || obj.url);
    }
  };

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;
    const rawType = obj['@type'];
    const types = Array.isArray(rawType) ? rawType.map(String) : rawType ? [String(rawType)] : [];
    const isProd = types.some((t) => /^(?:product|productgroup|individualproduct|productmodel)$/i.test(t));
    if (isProd) {
      info.hasProductType = true;
      if (typeof obj.name === 'string' && !info.productName) {
        info.productName = obj.name.trim();
      }
      if (obj.image) pushImgUrl(obj.image);
      if (obj.video) pushVidUrl(obj.video);
      if (obj.associatedMedia) pushVidUrl(obj.associatedMedia);
    }
    if (obj['@graph']) visit(obj['@graph']);
    if (obj.mainEntity) visit(obj.mainEntity);
    if (obj.itemOffered) visit(obj.itemOffered);
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      visit(JSON.parse(raw));
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  return info;
}

interface NuxtActiveProduct {
  name?: string;
  imageUrl?: string;
  highResImageUrl?: string;
  previewVideoUrl?: string;
}

function extractNuxtActiveProduct(
  $: cheerio.CheerioAPI,
  baseUrl: string,
  allowSample: boolean
): NuxtActiveProduct | null {
  const raw = $('script#__NUXT_DATA__').text().trim();
  if (!raw || raw.length > 2_500_000) return null;
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return null;
    for (let i = 0; i < data.length; i += 1) {
      const node = data[i];
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      const itemIdx = (node as Record<string, unknown>).item;
      if (typeof itemIdx !== 'number') continue;
      const it = data[itemIdx];
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      const itObj = it as Record<string, unknown>;
      if (typeof itObj.name !== 'number' && typeof itObj.image !== 'number' && typeof itObj.preview !== 'number') {
        continue;
      }
      const deref = (idx: unknown): string | undefined =>
        typeof idx === 'number' && typeof data[idx] === 'string' ? (data[idx] as string) : undefined;
      const name = deref(itObj.name)?.trim();
      const imageUrl = resolveCandidateUrl(deref(itObj.image), baseUrl, allowSample) || undefined;
      const highResImageUrl = pickBestSrcsetUrl(deref(itObj.imageSet), baseUrl, allowSample) || undefined;
      const rawPreview = resolveCandidateUrl(deref(itObj.preview), baseUrl, allowSample) || undefined;
      const previewVideoUrl =
        rawPreview && !isSegmentedOrEphemeralStreamUrl(rawPreview).restricted ? rawPreview : undefined;
      if (imageUrl || highResImageUrl || previewVideoUrl) {
        return { name, imageUrl, highResImageUrl, previewVideoUrl };
      }
    }
  } catch {
    // Ignore malformed Nuxt JSON payload
  }
  return null;
}

function isSegmentedOrEphemeralStreamUrl(raw: string | undefined): {
  restricted: boolean;
  reason?: string;
} {
  if (!raw) return { restricted: false };
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith('blob:') || lower.startsWith('mediastream:')) {
    return {
      restricted: true,
      reason: 'Website streams this video via an internal browser blob/MediaSource URL; only the static preview poster is directly exposed.',
    };
  }
  const clean = lower.split('?')[0].split('#')[0];
  if (clean.endsWith('.m3u8') || clean.endsWith('.mpd')) {
    return {
      restricted: true,
      reason: 'Website delivers this video as a segmented HLS/DASH manifest rather than a direct MP4/WebM file; only the static preview image is directly downloadable.',
    };
  }
  return { restricted: false };
}

export function parseHtmlDocument(
  html: string,
  baseUrl: string,
  options: {
    requestedUrl: string;
    finalUrl: string;
    statusCode: number;
    contentType: string;
    embeddable: boolean;
    embedBlockedReason?: string;
    allowSampleRelative?: boolean;
  }
): PageInspectionResult {
  const $ = cheerio.load(html);
  const allowSample = Boolean(options.allowSampleRelative);

  const nuxtProduct = !allowSample ? extractNuxtActiveProduct($, baseUrl, allowSample) : null;
  const jsonLdProduct = extractJsonLdProductInfo($, baseUrl, allowSample);
  const ogType = ($('meta[property="og:type"]').attr('content') || '').trim().toLowerCase();
  const hasMicrodataProduct = $('[itemtype*="Product" i]').length > 0;
  const productContainers = $(PRODUCT_CONTAINER_SELECTOR);
  const urlSlugTokens = extractUrlMatchTokens(options.finalUrl || options.requestedUrl);
  const h1Text = $('h1').first().text().trim();

  const isProductPage = Boolean(
    !allowSample &&
      (jsonLdProduct.hasProductType ||
        Boolean(nuxtProduct) ||
        hasMicrodataProduct ||
        ogType.includes('product') ||
        productContainers.length > 0 ||
        PRODUCT_URL_ROUTE_RE.test(options.finalUrl || options.requestedUrl))
  );

  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    options.finalUrl;

  const description =
    $('meta[name="description"]').attr('content')?.trim() ||
    $('meta[property="og:description"]').attr('content')?.trim() ||
    '';

  let rawFavicon: string | undefined;
  let appleTouchFavicon: string | undefined;
  $('link[href]').each((_, el) => {
    const rel = ($(el).attr('rel') || '').trim().toLowerCase();
    if (!rel) return;
    const tokens = rel.split(/\s+/);
    const href = $(el).attr('href')?.trim();
    if (!href) return;
    if (tokens.includes('icon')) {
      if (!rawFavicon) rawFavicon = href;
    } else if (
      tokens.includes('apple-touch-icon') ||
      tokens.includes('apple-touch-icon-precomposed')
    ) {
      if (!appleTouchFavicon) appleTouchFavicon = href;
    }
  });
  const faviconUrl =
    resolveCandidateUrl(rawFavicon || appleTouchFavicon, baseUrl, allowSample) || undefined;

  // Extract clean reader blocks from main content
  const readerBlocks: ReaderBlock[] = [];
  const rootScope = $('main, article, [role="main"]').first().length ? $('main, article, [role="main"]').first() : $('body');

  rootScope.find('h1, h2, h3, h4, p, blockquote, ul, ol').each((_, el) => {
    if (readerBlocks.length >= 60) return false;
    const tag = el.tagName.toLowerCase();

    if ($(el).closest('nav, footer, script, style, noscript').length > 0) {
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items: string[] = [];
      $(el)
        .children('li')
        .each((__, li) => {
          const text = $(li).text().replace(/\s+/g, ' ').trim();
          if (text && items.length < 20) items.push(text);
        });
      if (items.length > 0) {
        readerBlocks.push({ type: 'list', items });
      }
      return;
    }

    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!text || text.length < 2) return;

    if (tag.startsWith('h')) {
      readerBlocks.push({ type: 'heading', level: Number(tag.slice(1)) || 2, text });
    } else if (tag === 'blockquote') {
      readerBlocks.push({ type: 'quote', text });
    } else {
      readerBlocks.push({ type: 'paragraph', text });
    }
  });

  // Extract accessible images & track excluded boilerplate/unrelated assets
  const seenImageUrls = new Set<string>();
  const images: DetectedImage[] = [];
  const productVerifiedImageUrls = new Set<string>();
  let excludedNoiseCount = 0;

  const pushImage = (
    url: string | null,
    alt: string,
    sourceTag: DetectedImage['sourceTag'],
    width?: number,
    height?: number,
    extra: Partial<DetectedImage> = {}
  ): DetectedImage | null => {
    if (!url || seenImageUrls.has(url) || images.length >= 60) return null;
    seenImageUrls.add(url);
    const ext = getCleanPathExtension(url) || 'img';
    const initialFmt = inferInitialFormatFromExtension(ext);
    const item: DetectedImage = {
      id: `img_${images.length + 1}`,
      url,
      alt: alt.trim() || 'Accessible website image',
      width: width && !Number.isNaN(width) ? width : undefined,
      height: height && !Number.isNaN(height) ? height : undefined,
      extension: ext,
      sourceTag,
      // Do not coerce extensionless URLs to .png before binary header probing
      filename: extractFilenameFromUrl(url, ext === 'img' ? '' : ext),
      isAnimated: extra.isAnimated ?? initialFmt.isAnimated,
      mediaFormat: extra.mediaFormat ?? initialFmt.mediaFormat,
      ...extra,
    };
    images.push(item);
    return item;
  };

  // Extract accessible media & downloadable links
  const seenMediaUrls = new Set<string>();
  const mediaFiles: DetectedMedia[] = [];
  const seenLinkUrls = new Set<string>();
  const links: DetectedLink[] = [];

  const pushMedia = (
    url: string | null,
    label: string,
    explicitKind?: DetectedMedia['kind'],
    explicitMime?: string,
    extra: Partial<DetectedMedia> = {}
  ): DetectedMedia | null => {
    if (!url || seenMediaUrls.has(url) || mediaFiles.length >= 40) return null;
    const ext = getCleanPathExtension(url) || inferExtensionFromMime(explicitMime || '') || 'bin';
    if (!extra.staticPreviewOnly && !isAllowedDownloadContentType(explicitMime || '', ext)) return null;

    seenMediaUrls.add(url);
    const kind = explicitKind || categorizeFile(explicitMime || '', ext);
    const initialFmt = inferInitialFormatFromExtension(ext, explicitMime || '');
    const item: DetectedMedia = {
      id: `media_${mediaFiles.length + 1}`,
      url,
      title: label.trim() || extractFilenameFromUrl(url, ext),
      kind,
      mimeType: explicitMime,
      extension: ext,
      filename: extractFilenameFromUrl(url, ext === 'bin' ? '' : ext),
      isAnimated: extra.isAnimated ?? initialFmt.isAnimated,
      mediaFormat: extra.mediaFormat ?? initialFmt.mediaFormat,
      ...extra,
    };
    mediaFiles.push(item);
    return item;
  };

  // Identify focused product scope on product pages so unrelated cards/ads/thumbnails are never mixed in
  let activeProductScope: cheerio.Cheerio<any> | null = null;
  if (isProductPage) {
    if (productContainers.length === 1) {
      activeProductScope = productContainers.first();
    } else if (productContainers.length > 1 && urlSlugTokens.length > 0) {
      // Pick the single product container matching the requested URL slug/ID
      let bestMatch: cheerio.Cheerio<any> | null = null;
      let bestScore = 0;
      productContainers.each((_, cand) => {
        const $cand = $(cand);
        if (isInsideNoiseContainer($, $cand)) return;
        const textBlob = `${$cand.attr('id') || ''} ${$cand.attr('data-product-id') || ''} ${$cand.attr('data-slug') || ''} ${$cand.find('h1,h2,h3').text()} ${$cand.find('img').first().attr('alt') || ''} ${$cand.find('img').first().attr('src') || ''}`.toLowerCase();
        const score = urlSlugTokens.reduce((acc, tok) => acc + (textBlob.includes(tok) ? 1 : 0), 0);
        if (score > bestScore) {
          bestScore = score;
          bestMatch = $cand;
        }
      });
      if (bestMatch && bestScore > 0) {
        activeProductScope = bestMatch;
      }
    }

    // Add structured JSON-LD, Nuxt active item, and microdata Product media first
    const productTitleLabel = jsonLdProduct.productName || nuxtProduct?.name || h1Text || title;
    if (nuxtProduct) {
      const activePrimaryImg = nuxtProduct.highResImageUrl || nuxtProduct.imageUrl || null;
      const previewUrl = nuxtProduct.previewVideoUrl || null;
      const prevExt = previewUrl ? getCleanPathExtension(previewUrl) : '';
      if (previewUrl && VIDEO_EXTENSIONS.has(prevExt)) {
        pushMedia(previewUrl, productTitleLabel, 'video', undefined, {
          posterUrl: activePrimaryImg || undefined,
          isAnimated: true,
          mediaFormat: 'video',
        });
        if (activePrimaryImg) {
          if (
            pushImage(activePrimaryImg, productTitleLabel, 'picture', undefined, undefined, {
              companionVideoUrl: previewUrl,
              companionVideoFilename: extractFilenameFromUrl(previewUrl, prevExt),
            })
          ) {
            productVerifiedImageUrls.add(activePrimaryImg);
          }
        }
      } else if (previewUrl && IMAGE_EXTENSIONS.has(prevExt)) {
        if (
          pushImage(previewUrl, productTitleLabel, 'picture', undefined, undefined, {
            thumbnailUrl: activePrimaryImg && activePrimaryImg !== previewUrl ? activePrimaryImg : undefined,
          })
        ) {
          productVerifiedImageUrls.add(previewUrl);
        }
      } else if (activePrimaryImg) {
        if (pushImage(activePrimaryImg, productTitleLabel, 'picture')) {
          productVerifiedImageUrls.add(activePrimaryImg);
        }
      }
    }
    for (const jUrl of jsonLdProduct.imageUrls) {
      if (pushImage(jUrl, productTitleLabel, 'picture')) {
        productVerifiedImageUrls.add(jUrl);
      }
    }
    for (const vUrl of jsonLdProduct.videoUrls) {
      pushMedia(vUrl, productTitleLabel, 'video');
    }
    $('[itemtype*="Product" i] [itemprop="image"]').each((_, el) => {
      const cand = resolveCandidateUrl(
        $(el).attr('content') || $(el).attr('href') || $(el).attr('data-original') || $(el).attr('data-src') || $(el).attr('src'),
        baseUrl,
        allowSample
      );
      if (cand && pushImage(cand, productTitleLabel, 'picture')) {
        productVerifiedImageUrls.add(cand);
      }
    });
    $('[itemtype*="Product" i] [itemprop="video"] [itemprop="contentUrl"], [itemtype*="Product" i] [itemprop="video"]').each((_, el) => {
      const cand = resolveCandidateUrl($(el).attr('content') || $(el).attr('src') || $(el).attr('href'), baseUrl, allowSample);
      if (cand && VIDEO_EXTENSIONS.has(getCleanPathExtension(cand))) {
        pushMedia(cand, productTitleLabel, 'video');
      }
    });
  }

  const domScope = activeProductScope || (isProductPage ? $('main, article, [role="main"]').first() : null);
  const pictureNodes = domScope && domScope.length > 0 ? domScope.find('picture') : $('picture');
  const imgNodes = domScope && domScope.length > 0 ? domScope.find('img') : $('img');
  const videoNodes = domScope && domScope.length > 0 ? domScope.find('video') : $('video');
  const audioNodes = domScope && domScope.length > 0 ? domScope.find('audio') : $('audio');

  const matchesProductSlugOrHeading = (url: string, alt: string): boolean => {
    if (!isProductPage) return true;
    if (activeProductScope) return true;
    if (productVerifiedImageUrls.has(url)) return true;
    const hay = `${url} ${alt}`.toLowerCase();
    if (urlSlugTokens.some((t) => hay.includes(t))) return true;
    const h1Tokens = h1Text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    if (h1Tokens.some((t) => hay.includes(t))) return true;
    return false;
  };

  // Check <picture> sources, prioritizing animated types and highest-res original source over fallback thumbnail
  pictureNodes.each((_, pic) => {
    if (!activeProductScope && isInsideNoiseContainer($, $(pic))) {
      excludedNoiseCount += 1;
      return;
    }

    const sources: Array<{ url: string; score: number }> = [];
    $(pic)
      .find('source')
      .each((__, srcEl) => {
        const typeAttr = ($(srcEl).attr('type') || '').toLowerCase();
        const candidateUrl =
          pickBestSrcsetUrl($(srcEl).attr('data-srcset') || $(srcEl).attr('srcset'), baseUrl, allowSample) ||
          resolveCandidateUrl($(srcEl).attr('data-src') || $(srcEl).attr('src'), baseUrl, allowSample);
        if (!candidateUrl) return;
        let score = 10;
        const ext = getCleanPathExtension(candidateUrl);
        if (typeAttr.includes('apng') || ext === 'apng') score += 50;
        else if (typeAttr.includes('webp') || ext === 'webp') score += 40;
        else if (typeAttr.includes('gif') || ext === 'gif') score += 35;
        else if (typeAttr.includes('avif') || ext === 'avif') score += 25;
        if (!looksLikePlaceholderOrThumbnailUrl(candidateUrl)) score += 15;
        sources.push({ url: candidateUrl, score });
      });

    sources.sort((a, b) => b.score - a.score);
    const img = $(pic).find('img').first();
    const rawSrc = resolveCandidateUrl(img.attr('src'), baseUrl, allowSample);
    const lazyDataSrc = resolveCandidateUrl(
      img.attr('data-src') || img.attr('data-lazy-src') || img.attr('data-lazy') || img.attr('data-actualsrc'),
      baseUrl,
      allowSample
    );
    const imgFallbackSrc =
      lazyDataSrc && (!rawSrc || looksLikePlaceholderOrThumbnailUrl(rawSrc))
        ? lazyDataSrc
        : rawSrc || lazyDataSrc;
    const imgSrcsetUrl = pickBestSrcsetUrl(
      img.attr('data-srcset') || img.attr('srcset'),
      baseUrl,
      allowSample
    );
    const explicitOrigUrl = resolveCandidateUrl(
      img.attr('data-gif') ||
        img.attr('data-webp') ||
        img.attr('data-apng') ||
        img.attr('data-original') ||
        img.attr('data-original-src') ||
        img.attr('data-full') ||
        img.attr('data-full-src') ||
        img.attr('data-zoom-image') ||
        img.attr('data-large_image') ||
        img.attr('data-hi-res') ||
        img.attr('data-hi-res-src') ||
        img.attr('data-highres') ||
        img.attr('data-hires') ||
        img.attr('data-hd') ||
        img.attr('data-hd-src') ||
        img.attr('data-src-large') ||
        img.attr('data-max-src') ||
        img.attr('data-big') ||
        img.attr('data-origin') ||
        img.attr('data-raw') ||
        img.attr('data-raw-src') ||
        img.attr('data-download-url'),
      baseUrl,
      allowSample
    );
    const chosenUrl = explicitOrigUrl || sources[0]?.url || imgSrcsetUrl || imgFallbackSrc;
    const w = parseInt(img.attr('width') || '', 10);
    const h = parseInt(img.attr('height') || '', 10);
    if (w === 1 && h === 1) return;
    const altText = img.attr('alt') || '';
    if (chosenUrl && looksLikeUiChromeOrLogo(chosenUrl, altText, w, h)) {
      excludedNoiseCount += 1;
      return;
    }
    if (isProductPage && chosenUrl && !matchesProductSlugOrHeading(chosenUrl, altText) && $(pic).closest('main, article').length === 0) {
      excludedNoiseCount += 1;
      return;
    }
    const isTinyUiIcon =
      (Number.isFinite(w) && w > 0 && w <= 24 && Number.isFinite(h) && h > 0 && h <= 24) ||
      ($(pic).closest('nav, footer, .icon, .badge').length > 0 && Number.isFinite(w) && w > 0 && w <= 32);
    if (pushImage(chosenUrl, altText, isTinyUiIcon ? 'icon' : 'picture', w, h, {
      thumbnailUrl: rawSrc && chosenUrl && rawSrc !== chosenUrl ? rawSrc : undefined,
    }) && chosenUrl) {
      if (activeProductScope || matchesProductSlugOrHeading(chosenUrl, altText)) {
        productVerifiedImageUrls.add(chosenUrl);
      }
    }
  });

  // Check <img> elements inside links or with lazy/data-original/data-gif/data-full attributes
  imgNodes.each((_, el) => {
    // Skip <img> inside <picture> unless it explicitly carries an override original attribute
    if (
      $(el).closest('picture').length > 0 &&
      !$(el).attr('data-original') &&
      !$(el).attr('data-gif') &&
      !$(el).attr('data-webp') &&
      !$(el).attr('data-apng')
    ) {
      return;
    }

    if (!activeProductScope && isInsideNoiseContainer($, $(el))) {
      excludedNoiseCount += 1;
      return;
    }

    const w = parseInt($(el).attr('width') || '', 10);
    const h = parseInt($(el).attr('height') || '', 10);
    if (w === 1 && h === 1) return;

    const explicitOrigUrl = resolveCandidateUrl(
      $(el).attr('data-gif') ||
        $(el).attr('data-webp') ||
        $(el).attr('data-apng') ||
        $(el).attr('data-original') ||
        $(el).attr('data-original-src') ||
        $(el).attr('data-full') ||
        $(el).attr('data-full-src') ||
        $(el).attr('data-highres') ||
        $(el).attr('data-hires') ||
        $(el).attr('data-hi-res') ||
        $(el).attr('data-hi-res-src') ||
        $(el).attr('data-hd') ||
        $(el).attr('data-hd-src') ||
        $(el).attr('data-src-large') ||
        $(el).attr('data-max-src') ||
        $(el).attr('data-big') ||
        $(el).attr('data-origin') ||
        $(el).attr('data-raw') ||
        $(el).attr('data-zoom-image') ||
        $(el).attr('data-large_image') ||
        $(el).attr('data-raw-src') ||
        $(el).attr('data-image') ||
        $(el).attr('data-download-url'),
      baseUrl,
      allowSample
    );

    const lazyDataUrl = resolveCandidateUrl(
      $(el).attr('data-src') ||
        $(el).attr('data-lazy-src') ||
        $(el).attr('data-lazy') ||
        $(el).attr('data-actualsrc') ||
        $(el).attr('data-echo') ||
        $(el).attr('data-url'),
      baseUrl,
      allowSample
    );

    const srcsetUrl = pickBestSrcsetUrl($(el).attr('data-srcset') || $(el).attr('srcset'), baseUrl, allowSample);
    const rawSrc = resolveCandidateUrl($(el).attr('src'), baseUrl, allowSample);

    // Check wrapping <a href="..."> or data-mp4/data-webm pointing to original animated image or video
    const parentHref = resolveCandidateUrl($(el).closest('a[href]').attr('href'), baseUrl, allowSample);
    const parentExt = parentHref ? getCleanPathExtension(parentHref) : '';
    const attrVideoUrl = resolveCandidateUrl($(el).attr('data-mp4') || $(el).attr('data-webm'), baseUrl, allowSample);
    let linkedOriginalImage: string | null = null;
    let companionVideoUrl: string | undefined = attrVideoUrl || undefined;

    if (companionVideoUrl) {
      pushMedia(companionVideoUrl, $(el).attr('alt') || 'Motion Video', 'video', undefined, {
        posterUrl: rawSrc || lazyDataUrl || undefined,
      });
    } else if (parentHref && VIDEO_EXTENSIONS.has(parentExt)) {
      companionVideoUrl = parentHref;
      pushMedia(parentHref, $(el).attr('alt') || $(el).closest('a').text() || 'Linked Video', 'video', undefined, {
        posterUrl: rawSrc || lazyDataUrl || undefined,
      });
    } else if (
      parentHref &&
      IMAGE_EXTENSIONS.has(parentExt) &&
      parentHref !== rawSrc &&
      !looksLikeHtmlViewerRoute(parentHref)
    ) {
      linkedOriginalImage = parentHref;
    }

    const lazyIsAnimatedExt = Boolean(lazyDataUrl && ['gif', 'webp', 'apng'].includes(getCleanPathExtension(lazyDataUrl)));
    const rawIsStaticExt = Boolean(rawSrc && ['jpg', 'jpeg', 'png', 'bmp'].includes(getCleanPathExtension(rawSrc)));
    const preferLazyOverSrc = Boolean(
      lazyDataUrl &&
        (!rawSrc ||
          looksLikePlaceholderOrThumbnailUrl(rawSrc) ||
          (lazyIsAnimatedExt && rawIsStaticExt))
    );

    const directImgCandidate = (preferLazyOverSrc ? lazyDataUrl : null) || srcsetUrl || lazyDataUrl || rawSrc;
    let promotedPreloadUrl: string | null = null;
    if (directImgCandidate && /_poster\.(?:webp|gif|png)(?:$|\?)/i.test(directImgCandidate)) {
      const cardMatch = directImgCandidate.replace(/_poster\.(webp|gif|png)/i, '_card.$1');
      const fullMatch = directImgCandidate.replace(/_poster\.(webp|gif|png)/i, '.$1');
      const fullBase = fullMatch.split('?')[0].split('/').pop() || '';
      const cardBase = cardMatch.split('?')[0].split('/').pop() || '';
      if (fullBase && html.includes(fullBase)) {
        promotedPreloadUrl = fullMatch;
      } else if (cardBase && html.includes(cardBase)) {
        promotedPreloadUrl = cardMatch;
      }
    }
    const chosenUrl = explicitOrigUrl || linkedOriginalImage || promotedPreloadUrl || directImgCandidate;
    const fallbackPreviewUrl =
      directImgCandidate && chosenUrl && directImgCandidate !== chosenUrl
        ? directImgCandidate
        : rawSrc && chosenUrl && rawSrc !== chosenUrl
          ? rawSrc
          : undefined;

    const altText = $(el).attr('alt') || $(el).attr('title') || '';
    if (chosenUrl && looksLikeUiChromeOrLogo(chosenUrl, altText, w, h)) {
      excludedNoiseCount += 1;
      return;
    }

    if (isProductPage && chosenUrl && !activeProductScope && !matchesProductSlugOrHeading(chosenUrl, altText)) {
      excludedNoiseCount += 1;
      return;
    }

    const isTinyUiIcon =
      (Number.isFinite(w) && w > 0 && w <= 24 && Number.isFinite(h) && h > 0 && h <= 24) ||
      ($(el).closest('nav, footer, .icon, .badge').length > 0 && Number.isFinite(w) && w > 0 && w <= 32);
    if (isTinyUiIcon) {
      excludedNoiseCount += 1;
      return;
    }

    const compExt = companionVideoUrl ? getCleanPathExtension(companionVideoUrl) : '';
    if (
      pushImage(chosenUrl, altText, 'img', w, h, {
        thumbnailUrl: fallbackPreviewUrl,
        companionVideoUrl,
        companionVideoFilename: companionVideoUrl ? extractFilenameFromUrl(companionVideoUrl, compExt) : undefined,
      }) &&
      chosenUrl
    ) {
      if (activeProductScope || matchesProductSlugOrHeading(chosenUrl, altText)) {
        productVerifiedImageUrls.add(chosenUrl);
      }
    }
  });

  // Check inline CSS background-image: url(...) styles in active scope
  const bgNodes = domScope && domScope.length > 0 ? domScope.find('[style*="background-image"]') : $('[style*="background-image"]');
  bgNodes.each((_, el) => {
    if (!activeProductScope && isInsideNoiseContainer($, $(el))) {
      excludedNoiseCount += 1;
      return;
    }
    const styleAttr = $(el).attr('style') || '';
    const bgMatch = /background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(styleAttr);
    if (!bgMatch?.[1]) return;
    const resolvedBg = resolveCandidateUrl(bgMatch[1], baseUrl, allowSample);
    const altText = $(el).attr('aria-label') || $(el).attr('title') || '';
    if (!resolvedBg || looksLikeUiChromeOrLogo(resolvedBg, altText)) {
      excludedNoiseCount += 1;
      return;
    }
    if (isProductPage && !activeProductScope && !matchesProductSlugOrHeading(resolvedBg, altText)) {
      excludedNoiseCount += 1;
      return;
    }
    if (pushImage(resolvedBg, altText || 'Background image', 'img')) {
      if (activeProductScope || matchesProductSlugOrHeading(resolvedBg, altText)) {
        productVerifiedImageUrls.add(resolvedBg);
      }
    }
  });

  if (!isProductPage || productVerifiedImageUrls.size === 0) {
    $('meta[property="og:image"], meta[property="og:image:url"], meta[name="twitter:image"]').each((_, el) => {
      const content = $(el).attr('content');
      const resolved = resolveCandidateUrl(content, baseUrl, allowSample);
      if (!resolved || looksLikeUiChromeOrLogo(resolved, title)) return;
      if (isProductPage && !jsonLdProduct.hasProductType && !hasMicrodataProduct && !ogType.includes('product')) {
        // On ambiguous product-like URLs without reliable structured product signals or slug-matched DOM media,
        // avoid picking a random og:image site banner.
        if (!matchesProductSlugOrHeading(resolved, title)) {
          excludedNoiseCount += 1;
          return;
        }
      }
      if (pushImage(resolved, jsonLdProduct.productName || h1Text || title, 'og:image') && resolved) {
        productVerifiedImageUrls.add(resolved);
      }
    });
  }

  $('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').each(
    (_, el) => {
      const content = $(el).attr('content');
      const resolved = resolveCandidateUrl(content, baseUrl, allowSample);
      if (!resolved) return;
      const ext = getCleanPathExtension(resolved);
      if (VIDEO_EXTENSIONS.has(ext) && !isSegmentedOrEphemeralStreamUrl(resolved).restricted) {
        pushMedia(resolved, jsonLdProduct.productName || h1Text || title || 'Featured Video', 'video');
      }
    }
  );

  // Check <video> tags for direct playable MP4/WebM sources vs blob/HLS/DASH static-preview-only posters
  videoNodes.each((_, vid) => {
    if (!activeProductScope && isInsideNoiseContainer($, $(vid))) return;
    const rawDirectSrc = $(vid).attr('src');
    const directSrc = resolveCandidateUrl(rawDirectSrc, baseUrl, allowSample);
    const posterUrl = resolveCandidateUrl($(vid).attr('poster'), baseUrl, allowSample) || undefined;
    const videoTitle =
      $(vid).attr('title')?.trim() ||
      $(vid).closest('figure').find('figcaption').first().text().trim() ||
      jsonLdProduct.productName ||
      h1Text ||
      'Video resource';

    const videoSources: Array<{ url: string; mime?: string }> = [];
    const rawStreamCandidates: string[] = [];

    if (rawDirectSrc) rawStreamCandidates.push(rawDirectSrc);
    if (directSrc) {
      const checkSeg = isSegmentedOrEphemeralStreamUrl(directSrc);
      if (!checkSeg.restricted) {
        videoSources.push({ url: directSrc });
      }
    }

    $(vid)
      .find('source')
      .each((__, srcEl) => {
        const rawS = $(srcEl).attr('src');
        if (rawS) rawStreamCandidates.push(rawS);
        const sUrl = resolveCandidateUrl(rawS, baseUrl, allowSample);
        if (sUrl && !isSegmentedOrEphemeralStreamUrl(sUrl).restricted) {
          videoSources.push({ url: sUrl, mime: $(srcEl).attr('type') });
        }
      });

    if (videoSources.length > 0) {
      for (const vs of videoSources) {
        pushMedia(vs.url, videoTitle, 'video', vs.mime, {
          posterUrl,
          isAnimated: true,
          mediaFormat: 'video',
        });
      }

      if (posterUrl) {
        const existingPoster = images.find((im) => im.url === posterUrl);
        if (existingPoster) {
          existingPoster.companionVideoUrl = videoSources[0].url;
          existingPoster.companionVideoMimeType = videoSources[0].mime;
          existingPoster.companionVideoFilename = extractFilenameFromUrl(
            videoSources[0].url,
            getCleanPathExtension(videoSources[0].url)
          );
        }
      }
    } else {
      // No direct downloadable video URL exists — inspect if blob/HLS/DASH or static-poster-only
      let streamReason =
        'Website did not expose a direct MP4/WebM video file URL; only a static preview image is available.';
      for (const rawCand of rawStreamCandidates) {
        const check = isSegmentedOrEphemeralStreamUrl(rawCand);
        if (check.restricted && check.reason) {
          streamReason = check.reason;
          break;
        }
      }

      if (posterUrl || rawStreamCandidates.length > 0) {
        const mediaIdUrl = posterUrl ? `${posterUrl}#video-preview-only` : rawStreamCandidates[0] || `stream-preview-${mediaFiles.length + 1}`;
        pushMedia(posterUrl || mediaIdUrl, `${videoTitle} (Static Preview Only)`, 'video', undefined, {
          filename: posterUrl ? extractFilenameFromUrl(posterUrl, getCleanPathExtension(posterUrl)) : 'static-preview.jpg',
          posterUrl,
          isAnimated: false,
          mediaFormat: 'static-image',
          staticPreviewOnly: true,
          staticPreviewReason: streamReason,
        });

        if (posterUrl) {
          const existingPoster = images.find((im) => im.url === posterUrl);
          if (!existingPoster) {
            pushImage(posterUrl, `${videoTitle} (Static Poster Preview)`, 'video-poster', undefined, undefined, {
              isAnimated: false,
              mediaFormat: 'static-image',
              staticPreviewOnly: true,
              staticPreviewReason: streamReason,
            });
          }
        }
      }
    }
  });

  audioNodes.each((_, aud) => {
    if (!activeProductScope && isInsideNoiseContainer($, $(aud))) return;
    const directSrc = resolveCandidateUrl($(aud).attr('src'), baseUrl, allowSample);
    if (directSrc) {
      pushMedia(directSrc, $(aud).attr('title') || 'Audio resource', 'audio');
    }
    $(aud)
      .find('source')
      .each((__, srcEl) => {
        const sUrl = resolveCandidateUrl($(srcEl).attr('src'), baseUrl, allowSample);
        pushMedia(sUrl, $(aud).attr('title') || 'Audio stream', 'audio', $(srcEl).attr('type'));
      });
  });

  $('a[href]').each((_, a) => {
    if (links.length >= 80) return false;
    if (!activeProductScope && isInsideNoiseContainer($, $(a))) return;
    const href = $(a).attr('href');
    const resolved = resolveCandidateUrl(href, baseUrl, allowSample);
    if (!resolved || seenLinkUrls.has(resolved)) return;
    seenLinkUrls.add(resolved);

    const ext = getCleanPathExtension(resolved);
    const isDownloadable = Boolean($(a).attr('download') !== undefined || (ext && DOWNLOADABLE_EXTENSIONS.has(ext)));
    const text = $(a).text().replace(/\s+/g, ' ').trim() || resolved;

    links.push({
      id: `link_${links.length + 1}`,
      url: resolved,
      text: text.slice(0, 140),
      isDownloadable,
      extension: ext || undefined,
    });

    if (
      isDownloadable &&
      ext &&
      !['html', 'htm', 'php', 'asp'].includes(ext) &&
      !looksLikeHtmlViewerRoute(resolved) &&
      (!isProductPage || matchesProductSlugOrHeading(resolved, text))
    ) {
      pushMedia(resolved, text);
    }
  });

  // Order primary page content images ahead of meta og:image / posters / small UI icons
  const tagPriority: Record<DetectedImage['sourceTag'], number> = {
    picture: 0,
    img: 1,
    'video-poster': 2,
    'og:image': 3,
    icon: 4,
  };
  images.sort((a, b) => tagPriority[a.sourceTag] - tagPriority[b.sourceTag]);

  const productIdentified =
    !isProductPage ||
    images.length > 0 ||
    mediaFiles.length > 0;

  return {
    requestedUrl: options.requestedUrl,
    finalUrl: options.finalUrl,
    statusCode: options.statusCode,
    contentType: options.contentType,
    embeddable: options.embeddable,
    embedBlockedReason: options.embedBlockedReason,
    title: (isProductPage && (jsonLdProduct.productName || nuxtProduct?.name)) || title,
    description,
    faviconUrl,
    isDirectFile: false,
    productIsolation: isProductPage
      ? {
          isProductPage: true,
          identified: productIdentified,
          productTitle: jsonLdProduct.productName || nuxtProduct?.name || h1Text || title,
          excludedNoiseCount,
          reason: productIdentified
            ? `Isolated media for "${jsonLdProduct.productName || nuxtProduct?.name || h1Text || title}" (${excludedNoiseCount} unrelated icons/ads/other assets filtered).`
            : 'Could not reliably identify the main product media for this URL. Unrelated page images, icons, and thumbnails were excluded.',
        }
      : undefined,
    readerBlocks,
    images,
    mediaFiles,
    links,
    fetchedAt: Date.now(),
  };
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    await Promise.all(batch.map((item) => worker(item)));
  }
}

export async function enrichInspectedMedia(result: PageInspectionResult): Promise<PageInspectionResult> {
  const probeCache = new Map<string, Promise<MediaProbeResult | null>>();
  const pageReferer =
    result.finalUrl && /^https?:\/\//i.test(result.finalUrl) ? result.finalUrl : undefined;
  const getProbe = (targetUrl: string, referer?: string) => {
    const cacheKey = `${referer || ''}::${targetUrl}`;
    let p = probeCache.get(cacheKey);
    if (!p) {
      const effectiveRef = referer || pageReferer;
      p = probeMediaUrl(targetUrl, effectiveRef ? { referer: effectiveRef } : undefined);
      probeCache.set(cacheKey, p);
    }
    return p;
  };

  await runWithConcurrency(result.images.slice(0, 60), 8, async (img) => {
    let probe = await getProbe(img.url);
    const returnedNonImage =
      !probe ||
      (!probe.accessRestricted &&
        (probe.mimeType.startsWith('text/') || probe.mimeType.includes('html') || probe.mimeType === 'application/xhtml+xml'));
    if (returnedNonImage && img.thumbnailUrl && img.thumbnailUrl !== img.url) {
      const fallbackProbe = await getProbe(img.thumbnailUrl);
      if (fallbackProbe && (fallbackProbe.accessRestricted || fallbackProbe.mimeType.startsWith('image/'))) {
        img.url = img.thumbnailUrl;
        img.thumbnailUrl = undefined;
        probe = fallbackProbe;
      }
    }
    if (!probe) return;
    if (probe.accessRestricted) {
      img.staticPreviewOnly = true;
      img.staticPreviewReason = `Origin server restricts direct access (HTTP ${probe.statusCode}).`;
      return;
    }

    // Attempt verified full-HD master URL upgrade for non-icon images
    if (img.sourceTag !== 'icon' && !img.url.startsWith('/api/sample/')) {
      const hdUpgrade = await resolveBestHdImageUrl(img.url, {
        baseUrl: pageReferer,
        referer: pageReferer,
        currentProbe: probe,
        probeFn: getProbe,
      });
      if (hdUpgrade.upgraded && hdUpgrade.probe) {
        if (!img.thumbnailUrl && img.url !== hdUpgrade.url) {
          img.thumbnailUrl = img.url;
        }
        img.url = hdUpgrade.url;
        probe = hdUpgrade.probe;
      }
    }

    const urlBase = path.basename(
      (probe.finalUrl.startsWith('/') ? new URL(probe.finalUrl, 'https://sample.local') : new URL(probe.finalUrl)).pathname
    );
    const preserved = resolvePreservedFilename(
      img.filename,
      probe.filename || null,
      urlBase,
      probe.mimeType,
      true
    );

    img.mimeType = preserved.effectiveMimeType;
    img.extension = preserved.extension || probe.extension || img.extension;
    img.filename = preserved.filename;
    img.sizeBytes = probe.sizeBytes ?? img.sizeBytes;
    // Always trust real binary dimensions over HTML thumbnail width/height attributes
    img.width = probe.width || img.width;
    img.height = probe.height || img.height;
    img.isAnimated = probe.isAnimated;
    img.frameCount = probe.frameCount;
    img.mediaFormat = probe.mediaFormat;

    if (!probe.isAnimated && img.sourceTag === 'video-poster') {
      img.staticPreviewOnly = true;
    }
  });

  await runWithConcurrency(
    result.mediaFiles.filter((m) => !m.staticPreviewOnly).slice(0, 40),
    8,
    async (media) => {
      const probe = await getProbe(media.url);
      if (!probe) return;
      if (probe.accessRestricted) {
        media.staticPreviewOnly = true;
        media.staticPreviewReason = `Origin server restricts direct download (HTTP ${probe.statusCode}).`;
        return;
      }

      const urlBase = path.basename(
        (probe.finalUrl.startsWith('/') ? new URL(probe.finalUrl, 'https://sample.local') : new URL(probe.finalUrl)).pathname
      );
      const preserved = resolvePreservedFilename(
        media.filename,
        probe.filename || null,
        urlBase,
        probe.mimeType,
        true
      );

      media.mimeType = preserved.effectiveMimeType;
      media.extension = preserved.extension || probe.extension || media.extension;
      media.filename = preserved.filename;
      media.sizeBytes = probe.sizeBytes ?? media.sizeBytes;
      media.isAnimated = probe.isAnimated;
      media.frameCount = probe.frameCount;
      media.mediaFormat = probe.mediaFormat;
      media.kind = categorizeFile(media.mimeType, media.extension);
    }
  );

  // Deduplicate redundant static og:image fallbacks when the animated original with matching stem exists
  if (result.productIsolation?.isProductPage && result.images.some((i) => i.isAnimated)) {
    const animatedStems = new Set(
      result.images.filter((i) => i.isAnimated).map((i) => extractFilenameStem(i.url))
    );
    result.images = result.images.filter(
      (i) => i.isAnimated || i.sourceTag !== 'og:image' || !animatedStems.has(extractFilenameStem(i.url))
    );
  }

  return result;
}

export async function inspectTargetUrl(rawUrl: string): Promise<PageInspectionResult> {
  if (rawUrl === '/api/sample/portal' || rawUrl === 'sample://portal') {
    const html = getSamplePortalHtml();
    const parsed = parseHtmlDocument(html, 'https://sample.local/api/sample/portal', {
      requestedUrl: '/api/sample/portal',
      finalUrl: '/api/sample/portal',
      statusCode: 200,
      contentType: 'text/html; charset=utf-8',
      embeddable: true,
      allowSampleRelative: true,
    });
    return enrichInspectedMedia(parsed);
  }

  if (rawUrl.startsWith('/api/sample/')) {
    const probe = await probeMediaUrl(rawUrl);
    if (!probe) {
      throw Object.assign(new Error('Sample asset not found.'), { statusCode: 404 });
    }
    const category = categorizeFile(probe.mimeType, probe.extension);
    const filename = probe.filename || extractFilenameFromUrl(rawUrl, probe.extension);
    return {
      requestedUrl: rawUrl,
      finalUrl: rawUrl,
      statusCode: 200,
      contentType: probe.mimeType,
      embeddable: false,
      title: filename,
      description: `Direct ${category} sample resource (${probe.mimeType})`,
      isDirectFile: true,
      directFileInfo: {
        filename,
        mimeType: probe.mimeType,
        sizeBytes: probe.sizeBytes,
        supportsRange: true,
        extension: probe.extension,
        category,
        isAnimated: probe.isAnimated,
        frameCount: probe.frameCount,
        mediaFormat: probe.mediaFormat,
        width: probe.width,
        height: probe.height,
      },
      readerBlocks: [],
      images:
        category === 'image'
          ? [
              {
                id: 'direct_img',
                url: rawUrl,
                alt: filename,
                width: probe.width,
                height: probe.height,
                mimeType: probe.mimeType,
                extension: probe.extension,
                sourceTag: 'img',
                filename,
                sizeBytes: probe.sizeBytes,
                isAnimated: probe.isAnimated,
                frameCount: probe.frameCount,
                mediaFormat: probe.mediaFormat,
              },
            ]
          : [],
      mediaFiles: [
        {
          id: 'direct_media',
          url: rawUrl,
          title: filename,
          kind: category,
          mimeType: probe.mimeType,
          extension: probe.extension,
          sizeBytes: probe.sizeBytes,
          filename,
          isAnimated: probe.isAnimated,
          frameCount: probe.frameCount,
          mediaFormat: probe.mediaFormat,
        },
      ],
      links: [],
      fetchedAt: Date.now(),
    };
  }

  const { response, finalUrl } = await safeFetchWithRedirects(rawUrl, {
    method: 'GET',
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/apng,image/webp,image/gif,image/*,video/*,*/*;q=0.8',
    },
    timeoutMs: 12000,
  });

  const contentType = (response.headers.get('content-type') || 'application/octet-stream').toLowerCase();
  const framePolicy = checkFramePolicy(response.headers);

  // Respect website authentication / authorization / paywall / legal blocks transparently
  if ([401, 403, 407, 451].includes(response.status)) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel error
    }
    return {
      requestedUrl: rawUrl,
      finalUrl,
      statusCode: response.status,
      contentType,
      embeddable: false,
      embedBlockedReason: framePolicy.reason,
      accessRestricted: true,
      accessRestrictionReason:
        response.status === 401 || response.status === 407
          ? 'This resource requires authentication. Access credentials are not bypassed.'
          : response.status === 451
            ? 'This resource is unavailable due to legal restrictions.'
            : 'The destination website returned HTTP 403 Forbidden and restricts automated access.',
      title: new URL(finalUrl).hostname,
      description: '',
      isDirectFile: false,
      readerBlocks: [],
      images: [],
      mediaFiles: [],
      links: [],
      fetchedAt: Date.now(),
    };
  }

  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel error
    }
    throw Object.assign(new Error(`Destination server responded with HTTP ${response.status}.`), {
      statusCode: response.status >= 400 && response.status < 600 ? response.status : 502,
    });
  }

  const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml+xml');

  if (!isHtml) {
    // Direct file (image, animated media, video, pdf, zip, etc.) — read up to 4 MB for animated WebP/GIF frame counting
    const maxDirectInspectBytes = 4 * 1024 * 1024;
    const headChunks: Uint8Array[] = [];
    let headBytes = 0;
    const directReader = response.body?.getReader();
    const cleanHeaderMime = contentType.split(';')[0].trim().toLowerCase();
    const urlBase = path.basename(new URL(finalUrl).pathname) || 'download';
    const urlExt = getCleanPathExtension(finalUrl);
    const maybeFullScan =
      cleanHeaderMime === 'image/webp' ||
      cleanHeaderMime === 'image/gif' ||
      urlExt === 'webp' ||
      urlExt === 'gif' ||
      cleanHeaderMime === 'application/octet-stream';
    const byteBudget = maybeFullScan ? maxDirectInspectBytes : 64 * 1024;

    if (directReader) {
      try {
        while (headBytes < byteBudget) {
          const { done, value } = await directReader.read();
          if (done) break;
          if (value) {
            const need = byteBudget - headBytes;
            const part = value.byteLength > need ? value.subarray(0, need) : value;
            headChunks.push(part);
            headBytes += part.byteLength;
            if (headBytes >= byteBudget) {
              await directReader.cancel().catch(() => {});
              break;
            }
          }
        }
      } catch {
        // Ignore stream cancellation error
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }

    const cdName = parseContentDispositionFilename(response.headers.get('content-disposition'));
    const analysis = analyzeMediaBuffer(Buffer.concat(headChunks), cleanHeaderMime, urlExt);

    const effectiveUpstreamMime =
      analysis.detectedMimeType
        ? analysis.mediaFormat === 'apng' && cleanHeaderMime === 'image/png'
          ? 'image/png'
          : analysis.detectedMimeType
        : cleanHeaderMime;

    const preserved = resolvePreservedFilename(
      '',
      cdName,
      urlBase,
      effectiveUpstreamMime,
      Boolean(analysis.detectedMimeType)
    );
    const ext = preserved.extension || analysis.detectedExtension || 'bin';
    const filename = preserved.filename;
    const finalMime = preserved.effectiveMimeType;

    const contentLength = Number(response.headers.get('content-length') || '');
    const sizeBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : undefined;
    const supportsRange = (response.headers.get('accept-ranges') || '').toLowerCase().includes('bytes');
    const category = categorizeFile(finalMime, ext);

    let effectiveFinalUrl = finalUrl;
    let effectiveFinalMime = finalMime;
    let effectiveExt = ext;
    let effectiveFilename = filename;
    let effectiveSizeBytes = sizeBytes;
    let effectiveWidth = analysis.width;
    let effectiveHeight = analysis.height;
    let effectiveIsAnimated = analysis.isAnimated;
    let effectiveFrameCount = analysis.frameCount;
    let effectiveMediaFormat = analysis.mediaFormat;

    if (category === 'image') {
      const hdUpgrade = await resolveBestHdImageUrl(finalUrl, {
        currentProbe: {
          finalUrl,
          mimeType: finalMime,
          extension: ext,
          filename,
          sizeBytes,
          width: analysis.width,
          height: analysis.height,
          isAnimated: analysis.isAnimated,
          frameCount: analysis.frameCount,
          mediaFormat: analysis.mediaFormat,
        },
      });
      if (hdUpgrade.upgraded && hdUpgrade.probe) {
        const up = hdUpgrade.probe;
        const upBase = path.basename(new URL(up.finalUrl || hdUpgrade.url).pathname) || 'download';
        const upPreserved = resolvePreservedFilename(
          '',
          up.filename || null,
          upBase,
          up.mimeType,
          true
        );
        effectiveFinalUrl = up.finalUrl || hdUpgrade.url;
        effectiveFinalMime = upPreserved.effectiveMimeType;
        effectiveExt = upPreserved.extension || up.extension || ext;
        effectiveFilename = upPreserved.filename;
        effectiveSizeBytes = up.sizeBytes ?? effectiveSizeBytes;
        effectiveWidth = up.width || effectiveWidth;
        effectiveHeight = up.height || effectiveHeight;
        effectiveIsAnimated = up.isAnimated;
        effectiveFrameCount = up.frameCount;
        effectiveMediaFormat = up.mediaFormat;
      }
    }

    const images: DetectedImage[] =
      category === 'image'
        ? [
            {
              id: 'direct_img',
              url: effectiveFinalUrl,
              thumbnailUrl: effectiveFinalUrl !== finalUrl ? finalUrl : undefined,
              alt: effectiveFilename,
              width: effectiveWidth,
              height: effectiveHeight,
              mimeType: effectiveFinalMime,
              extension: effectiveExt,
              sourceTag: 'img',
              filename: effectiveFilename,
              sizeBytes: effectiveSizeBytes,
              isAnimated: effectiveIsAnimated,
              frameCount: effectiveFrameCount,
              mediaFormat: effectiveMediaFormat,
            },
          ]
        : [];

    const mediaFiles: DetectedMedia[] = [
      {
        id: 'direct_media',
        url: effectiveFinalUrl,
        title: effectiveFilename,
        kind: category,
        mimeType: effectiveFinalMime,
        extension: effectiveExt,
        sizeBytes: effectiveSizeBytes,
        filename: effectiveFilename,
        isAnimated: effectiveIsAnimated,
        frameCount: effectiveFrameCount,
        mediaFormat: effectiveMediaFormat,
      },
    ];

    return {
      requestedUrl: rawUrl,
      finalUrl: effectiveFinalUrl,
      statusCode: response.status,
      contentType: effectiveFinalMime,
      embeddable: framePolicy.embeddable,
      embedBlockedReason: framePolicy.reason,
      title: effectiveFilename,
      description: `Direct ${category} resource (${effectiveFinalMime})`,
      isDirectFile: true,
      directFileInfo: {
        filename: effectiveFilename,
        mimeType: effectiveFinalMime,
        sizeBytes: effectiveSizeBytes,
        supportsRange,
        extension: effectiveExt,
        category,
        isAnimated: effectiveIsAnimated,
        frameCount: effectiveFrameCount,
        mediaFormat: effectiveMediaFormat,
        width: effectiveWidth,
        height: effectiveHeight,
      },
      readerBlocks: [],
      images,
      mediaFiles,
      links: [],
      fetchedAt: Date.now(),
    };
  }

  // Cap HTML inspection read at 2.5 MB
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let totalRead = 0;
  const maxHtmlBytes = 2.5 * 1024 * 1024;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalRead += value.byteLength;
        if (totalRead > maxHtmlBytes) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
  }
  const html = Buffer.concat(chunks).toString('utf8');

  const parsed = parseHtmlDocument(html, finalUrl, {
    requestedUrl: rawUrl,
    finalUrl,
    statusCode: response.status,
    contentType,
    embeddable: framePolicy.embeddable,
    embedBlockedReason: framePolicy.reason,
  });

  if (!parsed.faviconUrl && /^https?:\/\//i.test(finalUrl)) {
    try {
      const originFaviconUrl = `${new URL(finalUrl).origin}/favicon.ico`;
      const favRes = await safeFetchWithRedirects(originFaviconUrl, {
        method: 'GET',
        headers: {
          Accept: 'image/x-icon,image/vnd.microsoft.icon,image/png,image/svg+xml,image/*;q=0.8',
        },
        timeoutMs: 3000,
      });
      const favType = (favRes.response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const favLen = favRes.response.headers.get('content-length');
      const isValidImage =
        favRes.response.ok &&
        favType.startsWith('image/') &&
        favLen !== '0';
      await favRes.response.body?.cancel().catch(() => {});
      if (isValidImage) {
        parsed.faviconUrl = favRes.finalUrl;
      }
    } catch {
      // No accessible /favicon.ico — leave undefined so UI shows clean fallback icon
    }
  }

  return enrichInspectedMedia(parsed);
}
