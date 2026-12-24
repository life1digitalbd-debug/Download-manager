import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  FileUp,
  Globe,
  Layers,
  Music,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  inspectSvgaFile,
  sanitizeSvgaFilename,
  type ParsedSvgaMovie,
  type SvgaCheckReport,
} from '../services/svgaEncoder';
import { authFetch } from '../services/privateAuth';
import { formatBytes, parseOmniboxInput } from '../services/urlUtils';
import { SvgaCanvasPlayer } from './SvgaCanvasPlayer';

interface SvgaCheckerViewProps {
  onDownloadCheckedSvga?: (opts: {
    bytes: Uint8Array;
    filename: string;
    sourceUrl?: string;
    movie: ParsedSvgaMovie;
  }) => { started: boolean; message?: string };
}

interface CheckedFileState {
  filename: string;
  sourceLabel: string;
  sourceUrl?: string;
  byteLength: number;
  bytes: Uint8Array;
  report: SvgaCheckReport;
  checkedAt: number;
}

interface AssetPreviewEntry {
  key: string;
  format: string;
  byteLength: number;
  isAudio: boolean;
  previewUrl?: string;
}

export function SvgaCheckerView({ onDownloadCheckedSvga }: SvgaCheckerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [inputMode, setInputMode] = useState<'file' | 'url'>('file');
  const [dragging, setDragging] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checked, setChecked] = useState<CheckedFileState | null>(null);

  const inspectRawBytes = (
    bytes: Uint8Array,
    filename: string,
    sourceLabel: string,
    sourceUrl?: string
  ) => {
    const report = inspectSvgaFile(bytes);
    setChecked({
      filename: filename || 'unknown.svga',
      sourceLabel,
      sourceUrl,
      byteLength: bytes.byteLength,
      bytes,
      report,
      checkedAt: Date.now(),
    });
  };

  const handleLocalFile = async (file: File) => {
    setLoadError(null);
    setLoading(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      inspectRawBytes(bytes, file.name, 'Local file');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to read the selected file.');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckRemoteUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadError(null);

    const parsed = parseOmniboxInput(urlInput);
    if (parsed.kind !== 'url') {
      setLoadError(
        parsed.kind === 'invalid'
          ? parsed.error
          : 'Enter a valid http:// or https:// URL pointing to an .svga file.'
      );
      return;
    }

    setLoading(true);
    try {
      const res = await authFetch(`/api/media-bytes?url=${encodeURIComponent(parsed.url)}`);
      if (!res.ok) {
        let message = `Failed to fetch file (HTTP ${res.status}).`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) message = data.error;
        } catch {
          // Ignore non-JSON error body
        }
        throw new Error(message);
      }

      const bytes = new Uint8Array(await res.arrayBuffer());
      const pathTail = parsed.url.split('?')[0].split('#')[0].split('/').pop() || 'checked.svga';
      inspectRawBytes(bytes, pathTail, 'Remote URL', parsed.url);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to fetch remote SVGA file.');
    } finally {
      setLoading(false);
    }
  };

  const assetPreviews = useMemo<AssetPreviewEntry[]>(() => {
    if (!checked?.report.valid || !checked.report.movie) return [];
    const movie = checked.report.movie;
    const list: AssetPreviewEntry[] = [];

    for (const meta of movie.assetMetadata) {
      const bytes = movie.images.get(meta.key);
      let previewUrl: string | undefined;
      if (bytes && !meta.isAudio) {
        const mime =
          meta.format === 'JPEG'
            ? 'image/jpeg'
            : meta.format === 'WebP'
              ? 'image/webp'
              : meta.format === 'GIF'
                ? 'image/gif'
                : 'image/png';
        previewUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
      }
      list.push({
        key: meta.key,
        format: meta.format,
        byteLength: meta.byteLength,
        isAudio: meta.isAudio,
        previewUrl,
      });
    }
    return list;
  }, [checked]);

  useEffect(() => {
    return () => {
      for (const item of assetPreviews) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, [assetPreviews]);

  const handleSaveAsset = (entry: AssetPreviewEntry) => {
    if (!entry.previewUrl) return;
    const ext =
      entry.format === 'JPEG'
        ? 'jpg'
        : entry.format === 'WebP'
          ? 'webp'
          : entry.format === 'GIF'
            ? 'gif'
            : 'png';
    const a = document.createElement('a');
    a.href = entry.previewUrl;
    a.download = `${entry.key.replace(/[^a-zA-Z0-9._-]+/g, '_')}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const movie = checked?.report.movie;
  const durationSec = movie ? (movie.frameCount / Math.max(1, movie.fps)).toFixed(2) : '0.00';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
            <FileCheck2 className="w-5 h-5" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              SVGA File Checker
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Verify any .svga file (SVGA 2.0 or SVGA 1.x), detect corrupted or renamed files, scrub frame-by-frame playback, and inspect embedded sprite assets.
          </p>
        </div>

        {checked && (
          <button
            type="button"
            onClick={() => {
              setChecked(null);
              setLoadError(null);
            }}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-center transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear File</span>
          </button>
        )}
      </div>

      {/* Input Panel: Local File Upload OR Direct SVGA URL */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl p-1 bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setInputMode('file')}
              className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                inputMode === 'file'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Upload .svga File
            </button>
            <button
              type="button"
              onClick={() => setInputMode('url')}
              className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                inputMode === 'url'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Check .svga URL
            </button>
          </div>

          <span className="text-xs text-slate-500 dark:text-slate-400">
            Supports SVGA 2.0 (zlib+protobuf) &amp; SVGA 1.x (ZIP+spec)
          </span>
        </div>

        {inputMode === 'file' ? (
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".svga,application/x-svga,application/octet-stream,application/zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleLocalFile(file);
                e.currentTarget.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleLocalFile(file);
              }}
              className={`w-full rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                dragging
                  ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20'
                  : 'border-slate-300 dark:border-slate-700 hover:border-emerald-500 dark:hover:border-emerald-500'
              }`}
            >
              <FileUp className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {loading
                  ? 'Reading SVGA file...'
                  : checked && checked.sourceLabel === 'Local file'
                    ? `Checked: ${checked.filename} (${formatBytes(checked.byteLength)})`
                    : 'Choose or drop any .svga file to check'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Inspects binary header, zlib/ZIP integrity, frames, FPS, layers, and embedded images
              </p>
            </button>
          </div>
        ) : (
          <form onSubmit={handleCheckRemoteUrl} className="flex flex-col sm:flex-row gap-2">
            <div className="flex-1 flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 focus-within:border-emerald-500">
              <Globe className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/animation.svga"
                aria-label="Direct SVGA file URL"
                className="w-full bg-transparent text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-xs font-semibold text-white whitespace-nowrap transition-colors"
            >
              {loading ? 'Checking...' : 'Fetch & Check'}
            </button>
          </form>
        )}

        {loadError && (
          <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
        )}
      </div>

      {/* Results View */}
      {checked && (
        <div className="space-y-6">
          {/* Verification Status Banner */}
          {checked.report.valid && movie ? (
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Valid SVGA {movie.version} Animation
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                    <span className="font-mono">{checked.filename}</span>
                    <span aria-hidden="true">·</span>
                    <span>{checked.report.detectedSignature}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {movie.width} × {movie.height} px · {movie.frameCount} frames · {movie.fps} FPS ({durationSec}s)
                    </span>
                  </div>
                </div>
              </div>

              {onDownloadCheckedSvga && checked.sourceUrl && (
                <button
                  type="button"
                  onClick={() =>
                    onDownloadCheckedSvga({
                      bytes: checked.bytes,
                      filename: sanitizeSvgaFilename(checked.filename),
                      sourceUrl: checked.sourceUrl,
                      movie,
                    })
                  }
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Save .SVGA</span>
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-5 space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-6 h-6 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm sm:text-base font-bold text-rose-900 dark:text-rose-200">
                    Invalid or Corrupted SVGA File
                  </p>
                  <p className="text-xs text-rose-700 dark:text-rose-300">
                    {checked.report.error || 'This file cannot be decoded as a valid SVGA 1.x or 2.0 movie.'}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-rose-200/80 dark:border-rose-900/50 text-xs">
                <div>
                  <span className="text-rose-600/80 dark:text-rose-400 block">Filename</span>
                  <span className="font-mono text-rose-950 dark:text-rose-100 break-all">{checked.filename}</span>
                </div>
                <div>
                  <span className="text-rose-600/80 dark:text-rose-400 block">Detected File Signature</span>
                  <span className="font-mono text-rose-950 dark:text-rose-100">{checked.report.detectedSignature}</span>
                </div>
                <div>
                  <span className="text-rose-600/80 dark:text-rose-400 block">File Size</span>
                  <span className="font-mono tabular-nums text-rose-950 dark:text-rose-100">
                    {formatBytes(checked.byteLength)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Warnings if any */}
          {checked.report.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 px-4 py-3 space-y-1">
              {checked.report.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Live Player + Technical Inspector */}
          {checked.report.valid && movie && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Live Playback &amp; Frame Scrubber
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {movie.width} × {movie.height} px
                  </span>
                </div>
                <SvgaCanvasPlayer movie={movie} showAdvancedControls />
              </div>

              <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  File &amp; Structure Diagnostics
                </h2>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">SVGA Version</span>
                    <span className="font-mono text-slate-900 dark:text-slate-100">
                      v{movie.version} ({movie.containerFormat === 'svga2-zlib-protobuf' ? 'Protobuf + Zlib' : 'ZIP + movie.spec'})
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Canvas Dimensions</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {movie.width} × {movie.height} px
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Frames &amp; Rate</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {movie.frameCount} frames @ {movie.fps} FPS
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Duration</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {durationSec} seconds
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Compressed Size</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatBytes(movie.compressedSize)}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Decoded Payload</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatBytes(movie.uncompressedSize)}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Sprite Layers</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {movie.sprites.length}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Embedded Assets</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {movie.images.size}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Vector Shapes / Masks</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {movie.totalShapeCount} shapes · {movie.clipPathCount} clips
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400">Audio Tracks</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 text-right">
                      {movie.audios && movie.audios.length > 0
                        ? `${movie.audios.length} (${movie.audios.map((a) => `${a.audioKey}: f${a.startFrame}-${a.endFrame}, ${(a.totalTime / 1000).toFixed(1)}s`).join('; ')})`
                        : movie.audioKeys.length}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Embedded Sprite Assets Table / Gallery */}
          {checked.report.valid && movie && (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Embedded Assets ({assetPreviews.length})
                  </h2>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  All image &amp; audio keys packed inside this SVGA
                </span>
              </div>

              {assetPreviews.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
                  This animation uses vector shapes only and contains no embedded bitmap images.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[360px] overflow-y-auto pr-1">
                  {assetPreviews.map((asset) => (
                    <div
                      key={asset.key}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 flex items-center gap-3 bg-slate-50/70 dark:bg-slate-950/60"
                    >
                      <div className="w-12 h-12 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                        {asset.previewUrl ? (
                          <img
                            src={asset.previewUrl}
                            alt={asset.key}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Music className="w-5 h-5 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                          {asset.key}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                          {asset.format} · {formatBytes(asset.byteLength)}
                        </p>
                      </div>
                      {asset.previewUrl && (
                        <button
                          type="button"
                          onClick={() => handleSaveAsset(asset)}
                          aria-label={`Extract ${asset.key}`}
                          className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0 transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
