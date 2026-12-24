import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Request, Response } from 'express';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSamplePng(width: number, height: number, palette: 'cobalt' | 'emerald'): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 3;
      const fx = x / width;
      const fy = y / height;
      const ring = Math.hypot(fx - 0.5, fy - 0.5);
      if (palette === 'cobalt') {
        raw[idx] = Math.round(24 + 45 * fx + (ring < 0.25 ? 40 : 0));
        raw[idx + 1] = Math.round(70 + 100 * (1 - fy) + (ring < 0.25 ? 50 : 0));
        raw[idx + 2] = Math.round(165 + 80 * fx);
      } else {
        raw[idx] = Math.round(18 + 30 * fx);
        raw[idx + 1] = Math.round(115 + 95 * (1 - fy) + (ring < 0.28 ? 35 : 0));
        raw[idx + 2] = Math.round(95 + 75 * fx);
      }
    }
  }

  const compressed = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

function createSamplePdf(): Buffer {
  const lines = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    '4 0 obj << /Length 138 >> stream',
    'BT /F1 18 Tf 72 700 Td (Universal Browser & Download Manager) Tj 0 -28 Td /F1 12 Tf (Sample Authorized PDF Document for Download Verification) Tj ET',
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'xref',
    '0 6',
    '0000000000 65535 f ',
    '0000000009 00000 n ',
    '0000000058 00000 n ',
    '0000000115 00000 n ',
    '0000000241 00000 n ',
    '0000000430 00000 n ',
    'trailer << /Size 6 /Root 1 0 R >>',
    'startxref',
    '500',
    '%%EOF',
  ];
  return Buffer.from(lines.join('\n'), 'utf8');
}

function createSampleZip(): Buffer {
  const filename = Buffer.from('universal-browser-readme.txt', 'utf8');
  const content = Buffer.from(
    'Universal Browser & Download Manager\nSample authorized ZIP archive.\nGenerated cleanly for download verification.\n',
    'utf8'
  );
  const crc = crc32(content);

  // Local file header (30 bytes + filename)
  const local = Buffer.alloc(30 + filename.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8); // store
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(filename.length, 26);
  local.writeUInt16LE(0, 28);
  filename.copy(local, 30);

  const centralOffset = local.length + content.length;
  const central = Buffer.alloc(46 + filename.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42);
  filename.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([local, content, central, eocd]);
}

function createSampleResumableArchive(): Buffer {
  // 1.5 MB valid ZIP containing deterministic structured payload for Pause/Resume progress tests
  const filename = Buffer.from('sample-media-pack.txt', 'utf8');
  const line = Buffer.from('Universal Browser & Download Manager - Resumable Stream Verification Data Line.\n', 'utf8');
  const repeats = Math.floor((1.4 * 1024 * 1024) / line.length);
  const content = Buffer.concat(Array.from({ length: repeats }, () => line));
  const crc = crc32(content);

  const local = Buffer.alloc(30 + filename.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(filename.length, 26);
  filename.copy(local, 30);

  const centralOffset = local.length + content.length;
  const central = Buffer.alloc(46 + filename.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt32LE(0, 42);
  filename.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([local, content, central, eocd]);
}

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <circle cx="480" cy="270" r="150" fill="none" stroke="#60a5fa" stroke-width="4" opacity="0.6"/>
  <circle cx="480" cy="270" r="95" fill="none" stroke="#93c5fd" stroke-width="2" opacity="0.8"/>
  <text x="480" y="264" fill="#f8fafc" font-family="sans-serif" font-size="28" font-weight="600" text-anchor="middle">Universal Browser Sample Vector</text>
  <text x="480" y="302" fill="#bfdbfe" font-family="monospace" font-size="16" text-anchor="middle">960 x 540 · SVG Original Vector Asset</text>
</svg>`;

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Public Media &amp; Resource Sandbox — Universal Browser</title>
  <meta name="description" content="A clean, publicly accessible test page with animated GIF, animated WebP, APNG, MP4, WebM video, static images, SVG graphics, PDF documentation, and resumable ZIP archives." />
  <meta property="og:image" content="/api/sample/cobalt-horizon.png" />
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 860px; margin: 0 auto; padding: 24px; line-height: 1.6; color: #0f172a; background: #f8fafc; }
    h1 { font-size: 1.75rem; margin-bottom: 0.5rem; }
    h2 { font-size: 1.15rem; margin-top: 2rem; margin-bottom: 0.75rem; }
    .meta { color: #64748b; font-size: 0.875rem; margin-bottom: 1.5rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin: 16px 0; }
    figure { margin: 0; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; }
    img, video { width: 100%; height: auto; display: block; background: #0f172a; }
    figcaption { padding: 10px 12px; font-size: 0.85rem; color: #334155; }
    ul { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 28px; }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <article>
    <h1>Public Media &amp; Download Sandbox</h1>
    <p class="meta">Built-in accessible test page for animated media preservation, video previews, static-preview detection, and resumable downloads.</p>
    <p>This page is hosted cleanly by the application to demonstrate real webpage inspection, animated GIF/WebP/APNG preservation, MP4/WebM streaming, original-vs-thumbnail extraction, and byte-range resumable downloads.</p>

    <h2>Animated Images &amp; Motion Media</h2>
    <div class="grid">
      <figure>
        <a href="/api/sample/animated-orbit.gif">
          <img src="/api/sample/static-poster.jpg" data-original="/api/sample/animated-orbit.gif" width="320" height="240" alt="Animated Orbit GIF (wrapped with static JPEG thumbnail)" />
        </a>
        <figcaption>Animated Orbit GIF (wrapped with static JPEG poster thumbnail)</figcaption>
      </figure>
      <figure>
        <img src="/api/sample/animated-pulse.webp" width="320" height="240" alt="Animated Pulse WebP Graphic" />
        <figcaption>Animated Pulse (Animated WebP)</figcaption>
      </figure>
      <figure>
        <img src="/api/sample/animated-beacon.apng" width="320" height="240" alt="Animated Beacon APNG Sequence" />
        <figcaption>Animated Beacon (APNG)</figcaption>
      </figure>
    </div>

    <h2>Playable Video &amp; Static-Preview-Only Examples</h2>
    <div class="grid">
      <figure>
        <video poster="/api/sample/cobalt-horizon.png" controls loop muted playsinline>
          <source src="/api/sample/sample-motion.mp4" type="video/mp4" />
          <source src="/api/sample/sample-motion.webm" type="video/webm" />
        </video>
        <figcaption>Sample Motion Video (MP4 + WebM with audio)</figcaption>
      </figure>
      <figure>
        <video poster="/api/sample/static-poster.jpg" src="blob:https://example.org/protected-media-stream"></video>
        <figcaption>Streamed Blob Video (exposes static JPEG poster only)</figcaption>
      </figure>
    </div>

    <h2>Static Artwork &amp; Vector Images</h2>
    <div class="grid">
      <figure>
        <img src="/api/sample/cobalt-horizon.png" width="800" height="500" alt="Cobalt Horizon Procedural PNG Artwork" />
        <figcaption>Cobalt Horizon (800 x 500 PNG)</figcaption>
      </figure>
      <figure>
        <img src="/api/sample/emerald-wave.png" width="800" height="500" alt="Emerald Wave Procedural PNG Artwork" />
        <figcaption>Emerald Wave (800 x 500 PNG)</figcaption>
      </figure>
      <figure>
        <img src="/api/sample/static-poster.jpg" width="320" height="240" alt="Static Poster Reference JPEG" />
        <figcaption>Static Poster (320 x 240 JPG)</figcaption>
      </figure>
      <figure>
        <img src="/api/sample/vector-blueprint.svg" width="960" height="540" alt="Vector Blueprint SVG Diagram" />
        <figcaption>Vector Blueprint (960 x 540 SVG)</figcaption>
      </figure>
    </div>

    <h2>Downloadable Documents &amp; Archives</h2>
    <ul>
      <li><a href="/api/sample/reference-guide.pdf">Download Reference Guide (PDF)</a> — Valid PDF 1.4 document</li>
      <li><a href="/api/sample/starter-bundle.zip">Download Starter Bundle (ZIP)</a> — Compressed archive with README</li>
      <li><a href="/api/sample/resumable-media-pack.zip">Download Resumable Media Pack (1.4 MB ZIP)</a> — Supports HTTP Range Pause &amp; Resume</li>
      <li><a href="https://example.com">Visit Example.com (External Public Domain)</a></li>
    </ul>
  </article>
</body>
</html>`;

const assetCache = new Map<string, { buffer: Buffer; mimeType: string; filename: string }>();

function loadFixture(name: string): Buffer | null {
  try {
    const fixturesDir = path.resolve(process.cwd(), 'server', 'fixtures');
    const resolved = path.resolve(fixturesDir, name);
    if (!resolved.startsWith(fixturesDir + path.sep)) return null;
    return fs.readFileSync(resolved);
  } catch {
    return null;
  }
}

function getSampleAssets() {
  if (assetCache.size === 0) {
    assetCache.set('cobalt-horizon.png', {
      buffer: createSamplePng(800, 500, 'cobalt'),
      mimeType: 'image/png',
      filename: 'cobalt-horizon.png',
    });
    assetCache.set('emerald-wave.png', {
      buffer: createSamplePng(800, 500, 'emerald'),
      mimeType: 'image/png',
      filename: 'emerald-wave.png',
    });
    assetCache.set('vector-blueprint.svg', {
      buffer: Buffer.from(SAMPLE_SVG, 'utf8'),
      mimeType: 'image/svg+xml',
      filename: 'vector-blueprint.svg',
    });
    assetCache.set('reference-guide.pdf', {
      buffer: createSamplePdf(),
      mimeType: 'application/pdf',
      filename: 'reference-guide.pdf',
    });
    assetCache.set('starter-bundle.zip', {
      buffer: createSampleZip(),
      mimeType: 'application/zip',
      filename: 'starter-bundle.zip',
    });
    assetCache.set('resumable-media-pack.zip', {
      buffer: createSampleResumableArchive(),
      mimeType: 'application/zip',
      filename: 'resumable-media-pack.zip',
    });

    const fixtures: Array<{ name: string; mimeType: string }> = [
      { name: 'animated-orbit.gif', mimeType: 'image/gif' },
      { name: 'animated-pulse.webp', mimeType: 'image/webp' },
      { name: 'animated-beacon.apng', mimeType: 'image/apng' },
      { name: 'sample-motion.mp4', mimeType: 'video/mp4' },
      { name: 'sample-motion.webm', mimeType: 'video/webm' },
      { name: 'static-poster.jpg', mimeType: 'image/jpeg' },
    ];

    for (const f of fixtures) {
      const buf = loadFixture(f.name);
      if (buf) {
        assetCache.set(f.name, {
          buffer: buf,
          mimeType: f.mimeType,
          filename: f.name,
        });
      }
    }
  }
  return assetCache;
}

export function getSamplePortalHtml(): string {
  return SAMPLE_HTML;
}

export function getSampleAsset(name: string) {
  return getSampleAssets().get(name);
}

export async function handleSampleRequest(req: Request, res: Response) {
  const assetName = req.params.asset;

  if (assetName === 'portal') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(SAMPLE_HTML);
  }

  const asset = getSampleAsset(assetName);
  if (!asset) {
    return res.status(404).json({ error: 'Sample asset not found.' });
  }

  const total = asset.buffer.length;
  const isAttachment = req.query.download === '1';
  const throttle = req.query.throttle === '1';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('X-Supports-Range', 'true');
  res.setHeader('X-Resolved-Filename', asset.filename);
  res.setHeader('X-Total-Bytes', String(total));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('X-Original-Mime-Type', asset.mimeType);

  if (asset.mimeType === 'image/svg+xml' && !isAttachment) {
    res.setHeader('Content-Security-Policy', 'sandbox');
  }

  if (isAttachment) {
    res.setHeader('Content-Disposition', `attachment; filename="${asset.filename}"`);
  }

  const rangeHeader = req.headers.range;
  let start = 0;
  let end = total - 1;
  let status = 200;

  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return res.status(416).set('Content-Range', `bytes */${total}`).end();
    }
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start >= total || start > end) {
      return res.status(416).set('Content-Range', `bytes */${total}`).end();
    }
    status = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  }

  const slice = asset.buffer.subarray(start, end + 1);
  res.setHeader('Content-Length', String(slice.length));
  res.status(status);

  if (!throttle) {
    return res.send(slice);
  }

  // Stream in chunks when throttle=1 so pause/resume can be demonstrated interactively
  const chunkSize = 64 * 1024;
  let offset = 0;
  let closed = false;
  req.on('close', () => {
    closed = true;
  });

  while (offset < slice.length && !closed) {
    const next = slice.subarray(offset, Math.min(offset + chunkSize, slice.length));
    res.write(next);
    offset += next.length;
    if (offset < slice.length) {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  if (!closed) {
    res.end();
  }
}
