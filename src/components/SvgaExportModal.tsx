import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Sparkles, X } from 'lucide-react';
import type { SvgaConversionTarget } from '../types/browser';
import type { ParsedSvgaMovie } from '../services/svgaEncoder';
import { sanitizeSvgaFilename } from '../services/svgaEncoder';
import {
  convertRemoteUrlToSvga,
  type SvgaConversionOutput,
  type SvgaFitMode,
  type SvgaFrameFormat,
  type SvgaQualityPreset,
  type SvgaSizePreset,
} from '../services/svgaMediaExtractor';
import { formatBytes, getDisplayHost } from '../services/urlUtils';
import { SvgaCanvasPlayer } from './SvgaCanvasPlayer';

interface SvgaExportModalProps {
  target: SvgaConversionTarget | null;
  onClose: () => void;
  onSaveSvga: (opts: {
    bytes: Uint8Array;
    filename: string;
    sourceUrl?: string;
    movie: ParsedSvgaMovie;
  }) => { started: boolean; message?: string };
}

export function SvgaExportModal({ target, onClose, onSaveSvga }: SvgaExportModalProps) {
  const [filename, setFilename] = useState('');
  const [fps, setFps] = useState(15);
  const [sizePreset, setSizePreset] = useState<SvgaSizePreset>('original');
  const [customWidth, setCustomWidth] = useState(720);
  const [customHeight, setCustomHeight] = useState(1280);
  const [fitMode, setFitMode] = useState<SvgaFitMode>('cover');
  const [qualityPreset, setQualityPreset] = useState<SvgaQualityPreset>('balanced');
  const [frameFormat, setFrameFormat] = useState<SvgaFrameFormat>('auto');
  const [includeAudio, setIncludeAudio] = useState(true);
  const [useCompanionVideo, setUseCompanionVideo] = useState(false);
  const [converting, setConverting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SvgaConversionOutput | null>(null);

  useEffect(() => {
    if (!target) return;
    setFilename(sanitizeSvgaFilename(target.filename));
    setFps(15);
    setSizePreset('original');
    setCustomWidth(720);
    setCustomHeight(1280);
    setFitMode('cover');
    setQualityPreset('balanced');
    setFrameFormat('auto');
    setIncludeAudio(true);
    setUseCompanionVideo(Boolean(target.companionVideoUrl && !target.isAnimated));
    setConverting(false);
    setProgress(0);
    setStage('');
    setError(null);
    setResult(null);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !converting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [converting, onClose, target]);

  if (!target) return null;

  const activeSourceUrl =
    useCompanionVideo && target.companionVideoUrl ? target.companionVideoUrl : target.url;

  const handleSizePresetChange = (next: SvgaSizePreset) => {
    setSizePreset(next);
    if (next === 'fullscreen-720' || next === 'fullscreen-1080') {
      setFitMode('cover');
    } else if (next === 'square-512' || next === 'avatar-360') {
      setFitMode('contain');
    }
  };

  const handleConvertAndDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (converting) return;

    const finalFilename = sanitizeSvgaFilename(filename || target.filename);
    setFilename(finalFilename);
    setConverting(true);
    setProgress(5);
    setStage('Starting SVGA 2.0 conversion...');
    setError(null);

    try {
      const output = await convertRemoteUrlToSvga(activeSourceUrl, {
        filename: finalFilename,
        fps,
        sizePreset,
        targetWidth: sizePreset === 'custom' ? customWidth : undefined,
        targetHeight: sizePreset === 'custom' ? customHeight : undefined,
        fitMode,
        qualityPreset,
        frameFormat,
        includeAudio,
        referer: target.referer,
        onProgress: (pct, st) => {
          setProgress(pct);
          setStage(st);
        },
      });
      setResult(output);
      onSaveSvga({
        bytes: output.svgaBytes,
        filename: output.filename,
        sourceUrl: activeSourceUrl,
        movie: output.movie,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to convert this media to SVGA.');
    } finally {
      setConverting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-0 sm:p-4"
      onClick={() => {
        if (!converting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Download as SVGA 2.0"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden pb-safe max-h-[92dvh] flex flex-col"
      >
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                Download as SVGA (.svga)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate font-mono">
                {getDisplayHost(activeSourceUrl)}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={converting}
            onClick={onClose}
            aria-label="Close SVGA export modal"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConvertAndDownload} className="p-5 space-y-4 overflow-y-auto">
          <div className="space-y-1.5">
            <label htmlFor="svga-modal-filename" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Output SVGA Filename
            </label>
            <input
              id="svga-modal-filename"
              type="text"
              value={filename}
              disabled={converting}
              onChange={(e) => setFilename(e.target.value)}
              placeholder="product-animation.svga"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:border-indigo-500"
            />
          </div>

          {target.companionVideoUrl && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={useCompanionVideo}
                disabled={converting}
                onChange={(e) => setUseCompanionVideo(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-slate-700 dark:text-slate-300">
                Use companion animated preview video stream instead of static poster for full motion SVGA frames.
              </span>
            </label>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="svga-modal-size-preset" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Canvas Size Preset
              </label>
              <select
                id="svga-modal-size-preset"
                value={sizePreset}
                disabled={converting}
                onChange={(e) => handleSizePresetChange(e.target.value as SvgaSizePreset)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="original">Original Size (Exact Source)</option>
                <option value="fullscreen-720">Full Screen (720 x 1280)</option>
                <option value="fullscreen-1080">Full Screen HD (1080 x 1920)</option>
                <option value="square-512">Square Gift (512 x 512)</option>
                <option value="avatar-360">Avatar Frame (360 x 360)</option>
                <option value="custom">Custom Width x Height</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="svga-modal-quality" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Compression &amp; Size
              </label>
              <select
                id="svga-modal-quality"
                value={qualityPreset}
                disabled={converting}
                onChange={(e) => setQualityPreset(e.target.value as SvgaQualityPreset)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="compact">Compact (Max 540px · Crisp)</option>
                <option value="balanced">Balanced HD (Max 720px · Recommended)</option>
                <option value="high">Ultra HD (Max 1080px · Largest)</option>
              </select>
            </div>
          </div>

          {sizePreset === 'custom' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="svga-modal-custom-w" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Width (px)
                </label>
                <input
                  id="svga-modal-custom-w"
                  type="number"
                  min={64}
                  max={1920}
                  value={customWidth}
                  disabled={converting}
                  onChange={(e) => setCustomWidth(Math.max(64, Math.min(1920, Number(e.target.value) || 64)))}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="svga-modal-custom-h" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Height (px)
                </label>
                <input
                  id="svga-modal-custom-h"
                  type="number"
                  min={64}
                  max={1920}
                  value={customHeight}
                  disabled={converting}
                  onChange={(e) => setCustomHeight(Math.max(64, Math.min(1920, Number(e.target.value) || 64)))}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="svga-modal-fps" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Frame Rate (FPS)
              </label>
              <select
                id="svga-modal-fps"
                value={fps}
                disabled={converting}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value={10}>10 FPS (Ultra Compact)</option>
                <option value={12}>12 FPS</option>
                <option value={15}>15 FPS (Standard)</option>
                <option value={24}>24 FPS (Smooth)</option>
                <option value={30}>30 FPS (High)</option>
              </select>
            </div>

            {sizePreset !== 'original' && (
              <div className="space-y-1.5">
                <label htmlFor="svga-modal-fit" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Screen Fit Mode
                </label>
                <select
                  id="svga-modal-fit"
                  value={fitMode}
                  disabled={converting}
                  onChange={(e) => setFitMode(e.target.value as SvgaFitMode)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="cover">Fill Full Screen (Cover)</option>
                  <option value="contain">Fit Inside (Contain)</option>
                  <option value="stretch">Stretch to Edges</option>
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="svga-modal-format" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Frame Format
              </label>
              <select
                id="svga-modal-format"
                value={frameFormat}
                disabled={converting}
                onChange={(e) => setFrameFormat(e.target.value as SvgaFrameFormat)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="auto">Auto Universal 100% PNG (Recommended · All Sites)</option>
                <option value="png">Full Universal PNG (Palette)</option>
                <option value="jpeg">Compact HD JPEG (No PNG Icon)</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={includeAudio}
                disabled={converting}
                onChange={(e) => setIncludeAudio(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-slate-700 dark:text-slate-300">
                Embed original video audio inside the .svga file (plays with preview)
              </span>
            </label>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
              Tip: If a gift upload site shows a blank preview with sound enabled, uncheck audio (some sites require Howler.js to render SVGA files with sound).
            </p>
          </div>

          {converting && (
            <div className="space-y-2 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-700 dark:text-slate-300 font-medium">{stage}</span>
                <span className="font-mono tabular-nums text-indigo-600 dark:text-indigo-400">{progress}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-600 transition-[width] duration-150"
                  style={{ width: `${Math.max(8, progress)}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {result && !converting && (
            <div className="space-y-3 pt-1">
              <div
                className={`p-3 rounded-xl border flex items-start gap-2 text-xs ${
                  result.audioIncluded || result.movie.audioKeys.length > 0
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                }`}
              >
                {result.audioIncluded || result.movie.audioKeys.length > 0 ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="font-semibold">
                    Verified SVGA {result.movie.version} saved as {result.filename}
                  </p>
                  <p className="font-mono tabular-nums mt-0.5">
                    {result.movie.width} x {result.movie.height} · {result.movie.frameCount} frames · {result.movie.fps} FPS · {formatBytes(result.svgaBytes.byteLength)}
                  </p>
                  <p className="text-[11px] opacity-85 mt-0.5">{result.compressionSummary}</p>
                  <p className="text-[11px] font-mono opacity-95 mt-0.5">
                    Audio in file:{' '}
                    {result.audioIncluded || result.movie.audioKeys.length > 0
                      ? `MP3 embedded (${result.audioDurationMs ? `${(result.audioDurationMs / 1000).toFixed(2)}s` : `${result.movie.audioKeys.length} track`}${result.audioByteLength ? ` · ${formatBytes(result.audioByteLength)}` : ''})`
                      : result.audioNote || 'No audio embedded'}
                  </p>
                </div>
              </div>
              <SvgaCanvasPlayer movie={result.movie} />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={converting}
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 transition-colors"
            >
              {result ? 'Done' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={converting}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>
                {converting
                  ? 'Building SVGA...'
                  : result
                    ? 'Download SVGA Again'
                    : 'Convert & Download .SVGA'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
