import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { SearchResultItem } from './src/types/browser.ts';
import { getHdCandidateUrls, resolveBestHdImageUrl } from './server/hdUrlUpgrader.ts';
import { inspectTargetUrl } from './server/inspector.ts';
import { analyzeMediaBuffer } from './server/mediaProbe.ts';
import { handleSampleRequest } from './server/sampleAssets.ts';
import { extractMp3AudioFromBuffer, extractMp3AudioFromUrl } from './server/audioExtractor.ts';
import {
  convertVideoBufferToSvga,
  convertVideoUrlToSvga,
  type VideoSvgaFitMode,
  type VideoSvgaFrameFormat,
  type VideoSvgaQualityPreset,
  type VideoSvgaSizePreset,
} from './server/videoSvgaConverter.ts';
import {
  handleAuthLogin,
  handleAuthLogout,
  handleAuthStatus,
  requireAuth,
} from './server/auth.ts';
import {
  inferExtensionFromMime,
  isAllowedDownloadContentType,
  parseContentDispositionFilename,
  resolvePreservedFilename,
  safeFetchWithRedirects,
  validatePublicUrl,
} from './server/security.ts';

const HEAD_PEEK_BYTES = 64 * 1024;

async function peekStreamHead(nodeStream: Readable, maxBytes = HEAD_PEEK_BYTES): Promise<{
  headBuf: Buffer;
  remainderStream: Readable;
}> {
  const chunks: Buffer[] = [];
  let collected = 0;

  while (collected < maxBytes) {
    if (nodeStream.readableEnded) break;
    const result = await new Promise<{ done: boolean; chunk?: Buffer }>((resolve, reject) => {
      const existing = nodeStream.read() as Buffer | null;
      if (existing) {
        resolve({ done: false, chunk: existing });
        return;
      }
      if (nodeStream.readableEnded) {
        resolve({ done: true });
        return;
      }

      const cleanup = () => {
        nodeStream.removeListener('readable', onReadable);
        nodeStream.removeListener('end', onEnd);
        nodeStream.removeListener('error', onError);
      };
      const onReadable = () => {
        const nextChunk = nodeStream.read() as Buffer | null;
        if (nextChunk) {
          cleanup();
          resolve({ done: false, chunk: nextChunk });
        }
      };
      const onEnd = () => {
        cleanup();
        resolve({ done: true });
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      nodeStream.once('readable', onReadable);
      nodeStream.once('end', onEnd);
      nodeStream.once('error', onError);
    });

    if (result.done || !result.chunk) break;
    chunks.push(result.chunk);
    collected += result.chunk.length;
  }

  return {
    headBuf: Buffer.concat(chunks),
    remainderStream: nodeStream,
  };
}

const PORT = Number(process.env.PORT || 3000);
const MAX_DOWNLOAD_BYTES = Number(process.env.MAX_DOWNLOAD_SIZE_MB || 150) * 1024 * 1024;

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  // Private password auth endpoints (unauthenticated by design)
  app.get('/api/auth/status', handleAuthStatus);
  app.post('/api/auth/login', handleAuthLogin);
  app.post('/api/auth/logout', handleAuthLogout);

  // Protect all remaining /api/* routes with private auth session
  app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/auth/')) {
      return next();
    }
    return requireAuth(req, res, next);
  });

  // Extract real MP3 audio track from uploaded video bytes or public video URL for SVGA 2.0 embedding
  app.post(
    '/api/svga/extract-audio',
    express.raw({
      type: ['video/*', 'application/mp4', 'application/x-matroska', 'application/octet-stream'],
      limit: '80mb',
    }),
    async (req, res) => {
      try {
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          const extHint = typeof req.query.ext === 'string' ? req.query.ext : 'mp4';
          const bitrateKbps = Number(req.query.bitrate || 64);
          const result = await extractMp3AudioFromBuffer(req.body, extHint, bitrateKbps);
          if (!result.hasAudio || !result.mp3Bytes) {
            return res.json({ hasAudio: false });
          }
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('X-Has-Audio', 'true');
          res.setHeader('X-Audio-Duration-Ms', String(result.durationMs));
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'no-store');
          return res.send(result.mp3Bytes);
        }

        const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        const referer = typeof req.body?.referer === 'string' ? req.body.referer.trim() : undefined;
        const bitrateKbps = Number(req.body?.bitrateKbps || 64);
        if (!rawUrl) {
          return res.status(400).json({ error: 'Missing video bytes or url.' });
        }

        const result = await extractMp3AudioFromUrl(rawUrl, referer, bitrateKbps);
        if (!result.hasAudio || !result.mp3Bytes) {
          return res.json({ hasAudio: false });
        }
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('X-Has-Audio', 'true');
        res.setHeader('X-Audio-Duration-Ms', String(result.durationMs));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(result.mp3Bytes);
      } catch (err) {
        const error = err as Error & { statusCode?: number };
        console.error('[svga/extract-audio] failed:', error.message || error);
        const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 502;
        return res.status(status).json({ error: error.message || 'Audio extraction failed.' });
      }
    }
  );

  // Fast single-pass server-side video -> SVGA 2.0 converter (parallel ffmpeg frames + exact MP3 audio)
  app.post(
    '/api/svga/convert-video',
    express.raw({
      type: ['video/*', 'application/mp4', 'application/x-matroska', 'application/octet-stream'],
      limit: '80mb',
    }),
    async (req, res) => {
      try {
        const parseOpts = (src: Record<string, unknown>) => ({
          extHint: typeof src.ext === 'string' ? src.ext : undefined,
          fps: src.fps !== undefined ? Number(src.fps) : undefined,
          sizePreset: typeof src.sizePreset === 'string' ? (src.sizePreset as VideoSvgaSizePreset) : 'original',
          targetWidth: src.targetWidth !== undefined ? Number(src.targetWidth) : undefined,
          targetHeight: src.targetHeight !== undefined ? Number(src.targetHeight) : undefined,
          fitMode: typeof src.fitMode === 'string' ? (src.fitMode as VideoSvgaFitMode) : undefined,
          qualityPreset: typeof src.qualityPreset === 'string' ? (src.qualityPreset as VideoSvgaQualityPreset) : 'balanced',
          frameFormat: typeof src.frameFormat === 'string' ? (src.frameFormat as VideoSvgaFrameFormat) : 'auto',
          includeAudio: String(src.includeAudio ?? 'true') !== 'false',
        });

        let result;
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          const opts = parseOpts(req.query as Record<string, unknown>);
          result = await convertVideoBufferToSvga(req.body, opts);
        } else {
          const body = (req.body || {}) as Record<string, unknown>;
          const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
          const referer = typeof body.referer === 'string' ? body.referer.trim() : undefined;
          if (!rawUrl) {
            return res.status(400).json({ error: 'Missing video bytes or url.' });
          }
          result = await convertVideoUrlToSvga(rawUrl, referer, parseOpts(body));
        }

        res.setHeader('Content-Type', 'application/x-svga');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Svga-Width', String(result.width));
        res.setHeader('X-Svga-Height', String(result.height));
        res.setHeader('X-Svga-Fps', String(result.fps));
        res.setHeader('X-Svga-Frames', String(result.frameCount));
        res.setHeader('X-Svga-Has-Audio', String(result.hasAudio));
        res.setHeader('X-Svga-Audio-Duration-Ms', String(result.audioDurationMs));
        res.setHeader('X-Svga-Audio-Bytes', String(result.audioByteLength));
        res.setHeader('X-Svga-Summary', encodeURIComponent(result.summary));
        if (result.audioNote) {
          res.setHeader('X-Svga-Audio-Note', encodeURIComponent(result.audioNote));
        }
        return res.send(result.svgaBytes);
      } catch (err) {
        const error = err as Error & { statusCode?: number };
        console.error('[svga/convert-video] failed:', error.message || error);
        const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 502;
        return res.status(status).json({ error: error.message || 'Video SVGA conversion failed.' });
      }
    }
  );

  // Built-in local sample assets & portal for deterministic testing
  app.get('/api/sample/:asset', handleSampleRequest);

  // Public web search endpoint (Wikipedia OpenSearch + DuckDuckGo Instant Answer)
  app.get('/api/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!query || query.length > 300) {
      return res.status(400).json({ error: 'Please enter a valid search query (1-300 characters).' });
    }

    const results: SearchResultItem[] = [];

    try {
      const [wikiRes, ddgRes] = await Promise.allSettled([
        fetch(
          `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=8&namespace=0&format=json`,
          {
            headers: { 'User-Agent': 'UniversalBrowserManager/1.0' },
            signal: AbortSignal.timeout(5000),
          }
        ),
        fetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
          {
            headers: { 'User-Agent': 'UniversalBrowserManager/1.0' },
            signal: AbortSignal.timeout(5000),
          }
        ),
      ]);

      if (ddgRes.status === 'fulfilled' && ddgRes.value.ok) {
        const ddgData = (await ddgRes.value.json()) as {
          AbstractURL?: string;
          Heading?: string;
          AbstractText?: string;
          RelatedTopics?: Array<{ FirstURL?: string; Text?: string }>;
        };
        if (ddgData.AbstractURL && ddgData.Heading) {
          results.push({
            title: ddgData.Heading,
            url: ddgData.AbstractURL,
            snippet: ddgData.AbstractText || 'Instant reference result',
            source: 'DuckDuckGo Reference',
          });
        }
        if (Array.isArray(ddgData.RelatedTopics)) {
          for (const topic of ddgData.RelatedTopics.slice(0, 4)) {
            if (topic.FirstURL && topic.Text) {
              results.push({
                title: topic.Text.split(' - ')[0].slice(0, 80),
                url: topic.FirstURL,
                snippet: topic.Text,
                source: 'DuckDuckGo',
              });
            }
          }
        }
      }

      if (wikiRes.status === 'fulfilled' && wikiRes.value.ok) {
        const wikiTuple = (await wikiRes.value.json()) as [string, string[], string[], string[]];
        const titles = wikiTuple[1] || [];
        const snippets = wikiTuple[2] || [];
        const urls = wikiTuple[3] || [];
        for (let i = 0; i < urls.length; i += 1) {
          if (urls[i] && !results.some((r) => r.url === urls[i])) {
            results.push({
              title: titles[i] || urls[i],
              url: urls[i],
              snippet: snippets[i] || 'Wikipedia encyclopedia article',
              source: 'Wikipedia',
            });
          }
        }
      }
    } catch {
      // Fall back gracefully to direct search links below
    }

    // Always append direct web search launch options
    const fallbackLinks: SearchResultItem[] = [
      {
        title: `Search DuckDuckGo for "${query}"`,
        url: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
        snippet: 'Open live search results on DuckDuckGo.',
        source: 'DuckDuckGo Web',
      },
      {
        title: `Search Wikimedia Commons for "${query}"`,
        url: `https://commons.wikimedia.org/w/index.php?search=${encodeURIComponent(query)}&title=Special:MediaSearch&type=image`,
        snippet: 'Browse publicly licensed images and media files.',
        source: 'Wikimedia Commons',
      },
    ];

    res.json({
      query,
      results: [...results, ...fallbackLinks],
    });
  });

  // Safe URL & webpage metadata/media inspection endpoint
  app.get('/api/inspect', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing url parameter.' });
    }

    try {
      const result = await inspectTargetUrl(rawUrl);
      res.json(result);
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 502;
      res.status(status).json({ error: error.message || 'Unable to inspect destination URL.' });
    }
  });

  // Safe image preview proxy (prevents CORS broken thumbnails while enforcing SSRF, image MIME, and SVG sandboxing)
  app.get('/api/image-preview', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing image url.' });
    }

    const check = await validatePublicUrl(rawUrl);
    if (!check.ok) {
      return res.status(check.statusCode).json({ error: check.reason });
    }

    try {
      const { response } = await safeFetchWithRedirects(check.url.toString(), {
        method: 'GET',
        headers: { Accept: 'image/apng,image/avif,image/webp,image/gif,image/png,image/jpeg,image/svg+xml,image/*;q=0.8' },
        timeoutMs: 12000,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({ error: `Image server returned HTTP ${response.status}.` });
      }

      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > 25 * 1024 * 1024) {
        await response.body?.cancel().catch(() => {});
        return res.status(413).json({ error: 'Image exceeds 25 MB preview limit.' });
      }

      if (!response.body) {
        return res.status(502).end();
      }

      const rawNodeStream = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      let headBuf: Buffer = Buffer.alloc(0);
      let effectiveContentType = contentType;
      const isGenericOrMissing = !contentType || contentType === 'application/octet-stream' || contentType === 'binary/octet-stream';

      if (!contentType.startsWith('image/')) {
        if (!isGenericOrMissing) {
          rawNodeStream.destroy();
          return res.status(415).json({ error: 'URL did not return a supported image content type.' });
        }
        const peeked = await peekStreamHead(rawNodeStream);
        headBuf = peeked.headBuf;
        const urlExt = path.extname(new URL(check.url.toString()).pathname).replace('.', '').toLowerCase();
        const analysis = analyzeMediaBuffer(headBuf, contentType, urlExt);
        if (!analysis.detectedMimeType || !analysis.detectedMimeType.startsWith('image/')) {
          rawNodeStream.destroy();
          return res.status(415).json({ error: 'URL did not return a supported image content type.' });
        }
        effectiveContentType = analysis.detectedMimeType;
      }

      res.setHeader('Content-Type', effectiveContentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=300');
      if (effectiveContentType === 'image/svg+xml') {
        res.setHeader('Content-Security-Policy', 'sandbox');
      }

      let streamed = headBuf.length;
      req.on('close', () => {
        rawNodeStream.destroy();
      });
      rawNodeStream.on('data', (chunk: Buffer) => {
        streamed += chunk.length;
        if (streamed > 25 * 1024 * 1024) {
          rawNodeStream.destroy(new Error('Image preview exceeded size limit.'));
        }
      });
      rawNodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });

      if (headBuf.length > 0) {
        if (rawNodeStream.readableEnded) {
          res.end(headBuf);
        } else {
          const outStream = new PassThrough();
          outStream.pipe(res);
          outStream.write(headBuf);
          rawNodeStream.pipe(outStream);
        }
      } else {
        rawNodeStream.pipe(res);
      }
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      if (!res.headersSent) {
        res.status(error.statusCode || 502).json({ error: error.message || 'Unable to load image preview.' });
      }
    }
  });

  // Same-origin media bytes proxy for client-side SVGA conversion (images, animations, .svga)
  app.get('/api/media-bytes', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const referer = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing media url.' });
    }

    const check = await validatePublicUrl(rawUrl);
    if (!check.ok) {
      return res.status(check.statusCode).json({ error: check.reason });
    }

    const reqHeaders: Record<string, string> = {
      Accept: 'image/apng,image/webp,image/gif,image/avif,image/png,image/jpeg,image/svg+xml,application/x-svga,*/*;q=0.8',
    };
    if (referer && /^https?:\/\//i.test(referer)) {
      reqHeaders.Referer = referer;
    }

    try {
      const { response, finalUrl } = await safeFetchWithRedirects(check.url.toString(), {
        method: 'GET',
        headers: reqHeaders,
        timeoutMs: 20000,
      });

      if ([401, 403, 407, 451].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({
          error: 'This resource is access-restricted or requires authentication.',
        });
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({ error: `Media server returned HTTP ${response.status}.` });
      }

      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > 45 * 1024 * 1024) {
        await response.body?.cancel().catch(() => {});
        return res.status(413).json({ error: 'Media file exceeds 45 MB conversion limit.' });
      }

      if (!response.body) {
        return res.status(502).end();
      }

      const upstreamContentType = (response.headers.get('content-type') || 'application/octet-stream')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const urlExt = path.extname(new URL(finalUrl).pathname).replace('.', '').toLowerCase();
      if (!isAllowedDownloadContentType(upstreamContentType, urlExt)) {
        await response.body?.cancel().catch(() => {});
        return res.status(415).json({ error: 'Executable file types are blocked for security.' });
      }

      const rawNodeStream = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      const peeked = await peekStreamHead(rawNodeStream);
      const analysis = analyzeMediaBuffer(peeked.headBuf, upstreamContentType, urlExt);
      const effectiveMime = analysis.detectedMimeType || upstreamContentType || 'application/octet-stream';

      res.setHeader('Content-Type', effectiveMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=120');

      let streamed = peeked.headBuf.length;
      req.on('close', () => {
        rawNodeStream.destroy();
      });
      rawNodeStream.on('data', (chunk: Buffer) => {
        streamed += chunk.length;
        if (streamed > 45 * 1024 * 1024) {
          rawNodeStream.destroy(new Error('Media exceeded 45 MB limit.'));
        }
      });
      rawNodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });

      if (peeked.headBuf.length > 0) {
        if (rawNodeStream.readableEnded) {
          res.end(peeked.headBuf);
        } else {
          const outStream = new PassThrough();
          outStream.pipe(res);
          outStream.write(peeked.headBuf);
          rawNodeStream.pipe(outStream);
        }
      } else {
        rawNodeStream.pipe(res);
      }
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      if (!res.headersSent) {
        res.status(error.statusCode || 502).json({ error: error.message || 'Unable to load media bytes.' });
      }
    }
  });

  // Range-capable video preview proxy for inline MP4/WebM/OGV playback
  app.get('/api/video-preview', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing video url.' });
    }

    const check = await validatePublicUrl(rawUrl);
    if (!check.ok) {
      return res.status(check.statusCode).json({ error: check.reason });
    }

    const rawReferer = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';
    const forwardHeaders: Record<string, string> = {
      Accept: '*/*',
    };
    if (rawReferer && /^https?:\/\//i.test(rawReferer)) {
      const cleanedRef = rawReferer.replace(/[\r\n]/g, '').slice(0, 1024);
      try {
        const refParsed = new URL(cleanedRef);
        if (refParsed.protocol === 'http:' || refParsed.protocol === 'https:') {
          forwardHeaders.Referer = refParsed.toString();
        }
      } catch {
        // Ignore malformed referer
      }
    }
    const clientRange = req.headers.range;
    if (typeof clientRange === 'string' && /^bytes=\d+-\d*$/i.test(clientRange.trim())) {
      forwardHeaders.Range = clientRange.trim();
    }

    try {
      const { response, finalUrl } = await safeFetchWithRedirects(check.url.toString(), {
        method: 'GET',
        headers: forwardHeaders,
        timeoutMs: 20000,
      });

      if ([401, 403, 407, 451].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({
          error: 'This video is access-restricted or requires authorization.',
        });
      }

      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({ error: `Video server returned HTTP ${response.status}.` });
      }

      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const urlExt = path.extname(new URL(finalUrl).pathname).replace('.', '').toLowerCase();
      const isKnownVideoExt = ['mp4', 'webm', 'mov', 'ogv', 'm4v', 'mkv'].includes(urlExt);
      const isGenericMime = !contentType || contentType === 'application/octet-stream' || contentType === 'binary/octet-stream';

      if (!response.body) {
        return res.status(502).end();
      }

      const rawNodeStream = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      let headBuf: Buffer = Buffer.alloc(0);
      let effectiveMime = contentType;

      if (!contentType.startsWith('video/')) {
        if (!isGenericMime) {
          rawNodeStream.destroy();
          return res.status(415).json({ error: 'URL did not return a directly playable video stream.' });
        }
        if (isKnownVideoExt) {
          effectiveMime = `video/${urlExt === 'mov' ? 'quicktime' : urlExt === 'ogv' ? 'ogg' : urlExt || 'mp4'}`;
        } else if (!forwardHeaders.Range) {
          const peeked = await peekStreamHead(rawNodeStream);
          headBuf = peeked.headBuf;
          const analysis = analyzeMediaBuffer(headBuf, contentType, urlExt);
          if (!analysis.detectedMimeType || !analysis.detectedMimeType.startsWith('video/')) {
            rawNodeStream.destroy();
            return res.status(415).json({ error: 'URL did not return a directly playable video stream.' });
          }
          effectiveMime = analysis.detectedMimeType;
        } else {
          rawNodeStream.destroy();
          return res.status(415).json({ error: 'URL did not return a directly playable video stream.' });
        }
      }

      const contentLengthHeader = response.headers.get('content-length');
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
      const contentRange = response.headers.get('content-range');
      const acceptRanges =
        (response.headers.get('accept-ranges') || '').toLowerCase().includes('bytes') || response.status === 206;

      res.status(response.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', effectiveMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=300');
      if (acceptRanges) {
        res.setHeader('Accept-Ranges', 'bytes');
      }
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
      if (contentLength && Number.isFinite(contentLength)) {
        res.setHeader('Content-Length', String(contentLength));
      }

      let streamed = headBuf.length;

      req.on('close', () => {
        rawNodeStream.destroy();
      });

      rawNodeStream.on('data', (chunk: Buffer) => {
        streamed += chunk.length;
        if (streamed > MAX_DOWNLOAD_BYTES) {
          rawNodeStream.destroy(new Error('Video preview exceeded size limit.'));
        }
      });

      rawNodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });

      if (headBuf.length > 0) {
        if (rawNodeStream.readableEnded) {
          res.end(headBuf);
        } else {
          const outStream = new PassThrough();
          outStream.pipe(res);
          outStream.write(headBuf);
          rawNodeStream.pipe(outStream);
        }
      } else {
        rawNodeStream.pipe(res);
      }
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      if (!res.headersSent) {
        res.status(error.statusCode || 502).json({ error: error.message || 'Unable to load video preview.' });
      }
    }
  });

  // Resumable, SSRF-safe authorized file & media download endpoint
  app.get('/api/download', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const requestedFilename = typeof req.query.filename === 'string' ? req.query.filename.trim() : '';

    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing download url.' });
    }

    const check = await validatePublicUrl(rawUrl);
    if (!check.ok) {
      return res.status(check.statusCode).json({ error: check.reason });
    }

    const rawReferer = typeof req.query.referer === 'string' ? req.query.referer.trim() : '';
    let safeReferer: string | undefined;
    if (rawReferer && /^https?:\/\//i.test(rawReferer)) {
      const cleanedRef = rawReferer.replace(/[\r\n]/g, '').slice(0, 1024);
      try {
        const refParsed = new URL(cleanedRef);
        if (refParsed.protocol === 'http:' || refParsed.protocol === 'https:') {
          safeReferer = refParsed.toString();
        }
      } catch {
        safeReferer = undefined;
      }
    }

    const forwardHeaders: Record<string, string> = {
      // Neutral Accept prevents CDNs from transcoding JPG/PNG masters into lossy WebP/AVIF on the fly
      Accept: '*/*',
    };
    if (safeReferer) {
      forwardHeaders.Referer = safeReferer;
    }
    const clientRange = req.headers.range;
    if (typeof clientRange === 'string' && /^bytes=\d+-\d*$/i.test(clientRange.trim())) {
      forwardHeaders.Range = clientRange.trim();
    }

    let downloadUrl = check.url.toString();
    let upgradedToHd = false;
    // On offset-0 non-Range downloads of known thumbnail CDN patterns, verify & stream the full-HD master
    if (!forwardHeaders.Range && getHdCandidateUrls(downloadUrl).length > 0) {
      try {
        const hd = await resolveBestHdImageUrl(downloadUrl, {
          referer: safeReferer,
          maxCandidates: 3,
        });
        if (hd.upgraded && hd.url) {
          downloadUrl = hd.url;
          upgradedToHd = true;
        }
      } catch {
        // Never break a working download if HD candidate probing fails
      }
    }

    try {
      const { response, finalUrl } = await safeFetchWithRedirects(downloadUrl, {
        method: 'GET',
        headers: forwardHeaders,
        timeoutMs: 30000,
      });

      if ([401, 403, 407, 451].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({
          error: 'This resource is access-restricted or requires authentication. Protected files cannot be downloaded without authorization.',
        });
      }

      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        return res.status(response.status).json({ error: `Remote server returned HTTP ${response.status}.` });
      }

      if (!response.body) {
        return res.status(502).end();
      }

      const contentLengthHeader = response.headers.get('content-length');
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
      if (contentLength && contentLength > MAX_DOWNLOAD_BYTES) {
        await response.body?.cancel().catch(() => {});
        return res.status(413).json({
          error: `File exceeds the maximum allowed size limit (${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB).`,
        });
      }

      const upstreamContentType = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const cdName = parseContentDispositionFilename(response.headers.get('content-disposition'));
      const urlBase = path.basename(new URL(finalUrl).pathname) || 'download';
      const urlExt = path.extname(urlBase).replace('.', '').toLowerCase();

      const rawNodeStream = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      let headBuf: Buffer = Buffer.alloc(0);
      let verifiedMime = upstreamContentType;
      let signatureVerified = false;

      // Peek initial bytes on full-file (offset-0) transfers to verify real binary format without modifying stream bytes
      if (!forwardHeaders.Range) {
        const peeked = await peekStreamHead(rawNodeStream);
        headBuf = peeked.headBuf;
        const analysis = analyzeMediaBuffer(headBuf, upstreamContentType, urlExt);
        if (analysis.detectedMimeType) {
          verifiedMime = analysis.detectedMimeType;
          signatureVerified = true;
        }
      }

      const preserved = resolvePreservedFilename(
        requestedFilename,
        cdName,
        urlBase,
        verifiedMime,
        signatureVerified
      );
      const resolvedFilename = preserved.filename;
      const resolvedExt = preserved.extension || inferExtensionFromMime(verifiedMime);
      const effectiveMimeType = preserved.effectiveMimeType;

      if (!isAllowedDownloadContentType(effectiveMimeType, resolvedExt)) {
        rawNodeStream.destroy();
        return res.status(415).json({ error: 'Executable file types are blocked for security.' });
      }

      const acceptRanges = (response.headers.get('accept-ranges') || '').toLowerCase().includes('bytes') || response.status === 206;
      const contentRange = response.headers.get('content-range');
      let totalBytes = contentLength;
      if (contentRange) {
        const totalMatch = /\/(\d+)$/.exec(contentRange);
        if (totalMatch?.[1]) {
          totalBytes = Number(totalMatch[1]);
        }
      }

      res.status(response.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', effectiveMimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${resolvedFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Resolved-Filename', resolvedFilename);
      res.setHeader('X-Original-Mime-Type', effectiveMimeType);
      res.setHeader('X-Signature-Verified', String(signatureVerified));
      res.setHeader('X-Supports-Range', String(acceptRanges));
      if (upgradedToHd) {
        res.setHeader('X-Upgraded-HD', 'true');
      }
      if (totalBytes && Number.isFinite(totalBytes)) {
        res.setHeader('X-Total-Bytes', String(totalBytes));
      }
      if (contentLength && Number.isFinite(contentLength)) {
        res.setHeader('Content-Length', String(contentLength));
      }
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
      if (acceptRanges) {
        res.setHeader('Accept-Ranges', 'bytes');
      }

      let transferred = headBuf.length;

      req.on('close', () => {
        rawNodeStream.destroy();
      });

      rawNodeStream.on('data', (chunk: Buffer) => {
        transferred += chunk.length;
        if (transferred > MAX_DOWNLOAD_BYTES) {
          rawNodeStream.destroy(new Error('Download exceeded maximum allowed file size.'));
        }
      });

      rawNodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });

      if (headBuf.length > 0) {
        if (rawNodeStream.readableEnded) {
          res.end(headBuf);
        } else {
          const outStream = new PassThrough();
          outStream.pipe(res);
          outStream.write(headBuf);
          rawNodeStream.pipe(outStream);
        }
      } else {
        rawNodeStream.pipe(res);
      }
    } catch (err) {
      const error = err as Error & { statusCode?: number };
      if (!res.headersSent) {
        res.status(error.statusCode || 502).json({ error: error.message || 'Download failed.' });
      }
    }
  });

  // Vite dev middleware or production static assets
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Universal Browser & Download Manager server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
