import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Film,
  Globe,
  Image as ImageIcon,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { PageInspectionResult } from '../types/browser';
import {
  parseSvgaBinary,
  sanitizeSvgaFilename,
  type ParsedSvgaMovie,
} from '../services/svgaEncoder';
import { authFetch } from '../services/privateAuth';
import {
  convertBlobToSvga,
  convertRemoteUrlToSvga,
  type SvgaConversionOutput,
  type SvgaFitMode,
  type SvgaFrameFormat,
  type SvgaQualityPreset,
  type SvgaSizePreset,
} from '../services/svgaMediaExtractor';
import { formatBytes, formatMediaTypeLabel, getSafeImageSrc, parseOmniboxInput } from '../services/urlUtils';
import { SvgaCanvasPlayer } from './SvgaCanvasPlayer';

interface SvgaStudioViewProps {
  onSaveSvga: (opts: {
    bytes: Uint8Array;
    filename: string;
    sourceUrl?: string;
    movie: ParsedSvgaMovie;
  }) => { started: boolean; message?: string };
}

interface StudioCandidate {
  id: string;
  label: string;
  url: string;
  filename: string;
  kind: 'image' | 'video';
  formatLabel: string;
  previewUrl?: string;
}

export function SvgaStudioView({ onSaveSvga }: SvgaStudioViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<'file' | 'url'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [urlLoading, setUrlLoading] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<StudioCandidate[]>([]);
  const [selectedCandidateUrl, setSelectedCandidateUrl] = useState<string>('');

  const [outputFilename, setOutputFilename] = useState('animation.svga');
  const [fps, setFps] = useState(15);
  const [sizePreset, setSizePreset] = useState<SvgaSizePreset>('original');
  const [customWidth, setCustomWidth] = useState(720);
  const [customHeight, setCustomHeight] = useState(1280);
  const [fitMode, setFitMode] = useState<SvgaFitMode>('cover');
  const [qualityPreset, setQualityPreset] = useState<SvgaQualityPreset>('balanced');
  const [frameFormat, setFrameFormat] = useState<SvgaFrameFormat>('auto');
  const [includeAudio, setIncludeAudio] = useState(true);

  const [converting, setConverting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [convertError, setConvertError] = useState<string | null>(null);
  const [output, setOutput] = useState<SvgaConversionOutput | null>(null);
  const [localVideoPreviewUrl, setLocalVideoPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedFile) {
      setLocalVideoPreviewUrl(null);
      return;
    }
    const isVideo =
      selectedFile.type.startsWith('video/') ||
      /\.(mp4|webm|mov|ogv|m4v|mkv|avi|3gp)$/i.test(selectedFile.name);
    if (!isVideo) {
      setLocalVideoPreviewUrl(null);
      return;
    }
    const objUrl = URL.createObjectURL(selectedFile);
    setLocalVideoPreviewUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [selectedFile]);

  const handleSelectLocalFile = async (file: File) => {
    setSelectedFile(file);
    setOutput(null);
    setConvertError(null);
    setOutputFilename(sanitizeSvgaFilename(file.name));

    // If user uploaded an existing .svga file, inspect and preview immediately
    if (file.name.toLowerCase().endsWith('.svga')) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const movie = parseSvgaBinary(bytes);
        setOutput({
          filename: sanitizeSvgaFilename(file.name),
          svgaBytes: bytes,
          movie,
          sourceKind: 'svga',
          wasPassthrough: true,
          compressionSummary: 'Original SVGA binary',
          audioIncluded: movie.audioKeys.length > 0,
        });
      } catch (err) {
        setConvertError(err instanceof Error ? err.message : 'Uploaded .svga file could not be parsed.');
      }
    }
  };

  const handleInspectUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    setCandidates([]);
    setSelectedCandidateUrl('');
    setOutput(null);

    const parsed = parseOmniboxInput(urlInput);
    if (parsed.kind !== 'url') {
      setUrlError(
        parsed.kind === 'invalid'
          ? parsed.error
          : 'Enter a valid http:// or https:// product or media URL.'
      );
      return;
    }

    setUrlLoading(true);
    try {
      const res = await authFetch(`/api/inspect?url=${encodeURIComponent(parsed.url)}`);
      const data = (await res.json()) as PageInspectionResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Inspection failed (HTTP ${res.status}).`);
      }

      const items: StudioCandidate[] = [];
      const seen = new Set<string>();

      for (const m of data.mediaFiles || []) {
        if ((m.kind === 'video' || m.kind === 'image') && !m.staticPreviewOnly && !seen.has(m.url)) {
          seen.add(m.url);
          items.push({
            id: m.id,
            label: m.filename,
            url: m.url,
            filename: m.filename,
            kind: m.kind === 'video' ? 'video' : 'image',
            formatLabel: formatMediaTypeLabel(m),
            previewUrl: m.posterUrl || (m.kind === 'image' ? m.url : undefined),
          });
        }
      }

      for (const img of data.images || []) {
        if (img.companionVideoUrl && !seen.has(img.companionVideoUrl)) {
          seen.add(img.companionVideoUrl);
          items.push({
            id: `${img.id}_vid`,
            label: img.companionVideoFilename || 'companion-video.mp4',
            url: img.companionVideoUrl,
            filename: img.companionVideoFilename || 'companion-video.mp4',
            kind: 'video',
            formatLabel: 'Companion Preview Video',
            previewUrl: img.url,
          });
        }
        if (!seen.has(img.url)) {
          seen.add(img.url);
          items.push({
            id: img.id,
            label: img.filename,
            url: img.url,
            filename: img.filename,
            kind: 'image',
            formatLabel: formatMediaTypeLabel(img),
            previewUrl: img.url,
          });
        }
      }

      if (items.length === 0) {
        setUrlError('No convertible images, animations, or direct video files were found at this URL.');
        return;
      }

      setCandidates(items);
      setSelectedCandidateUrl(items[0].url);
      setOutputFilename(sanitizeSvgaFilename(items[0].filename));
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : 'Unable to inspect URL.');
    } finally {
      setUrlLoading(false);
    }
  };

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

    const cleanName = sanitizeSvgaFilename(outputFilename || 'animation.svga');
    setOutputFilename(cleanName);
    setConvertError(null);
    setConverting(true);
    setProgress(5);
    setStage('Preparing media...');

    const conversionOptions = {
      filename: cleanName,
      fps,
      sizePreset,
      targetWidth: sizePreset === 'custom' ? customWidth : undefined,
      targetHeight: sizePreset === 'custom' ? customHeight : undefined,
      fitMode,
      qualityPreset,
      frameFormat,
      includeAudio,
      onProgress: (pct: number, st: string) => {
        setProgress(pct);
        setStage(st);
      },
    };

    try {
      let conversion: SvgaConversionOutput;
      if (sourceMode === 'file') {
        if (!selectedFile) {
          throw new Error('Choose a local video, GIF, WebP, PNG, JPG, SVG, or SVGA file first.');
        }
        conversion = await convertBlobToSvga(selectedFile, conversionOptions);
      } else {
        const targetUrl = selectedCandidateUrl || urlInput.trim();
        if (!targetUrl) {
          throw new Error('Inspect a URL and choose a media item to convert.');
        }
        conversion = await convertRemoteUrlToSvga(targetUrl, {
          ...conversionOptions,
          referer: urlInput.trim().startsWith('http') ? urlInput.trim() : undefined,
        });
      }

      setOutput(conversion);
      onSaveSvga({
        bytes: conversion.svgaBytes,
        filename: conversion.filename,
        sourceUrl: sourceMode === 'url' ? selectedCandidateUrl || urlInput.trim() : selectedFile?.name,
        movie: conversion.movie,
      });
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'SVGA conversion failed.');
    } finally {
      setConverting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
            <Sparkles className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            <span>SVGA Studio</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
            Convert any local video, GIF, WebP, PNG, JPG, SVG, or product URL into a genuine SVGA 2.0 binary file.
          </p>
        </div>

        <div className="flex items-center p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setSourceMode('file')}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              sourceMode === 'file'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>Local File</span>
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('url')}
            className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              sourceMode === 'url'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>From URL</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Input + Export Settings */}
        <div className="lg:col-span-7 space-y-5">
          {sourceMode === 'file' ? (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*,.svga,.webp,.gif,.apng,.svg,.mp4,.webm"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleSelectLocalFile(file);
                }}
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleSelectLocalFile(file);
                }}
                className="w-full min-h-[156px] rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-500 dark:hover:border-indigo-500 bg-slate-50 dark:bg-slate-950/60 p-6 flex flex-col items-center justify-center gap-2.5 text-center transition-colors"
              >
                <div className="w-11 h-11 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <FileUp className="w-5 h-5" />
                </div>
                {selectedFile ? (
                  <>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white break-all">
                      {selectedFile.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {formatBytes(selectedFile.size)} · Tap to choose another file
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Tap or drop a video, GIF, WebP, PNG, JPG, SVG, or SVGA file
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Animated WebP, GIF, APNG, and MP4/WebM motion frames are preserved cleanly
                    </p>
                  </>
                )}
              </button>

              {localVideoPreviewUrl && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950/95 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between px-1 text-[11px] text-slate-300">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Source Video Preview (Play to check original sound)</span>
                    </span>
                  </div>
                  <video
                    src={localVideoPreviewUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full max-h-56 rounded-lg bg-black object-contain"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
              <form onSubmit={handleInspectUrl} className="space-y-2.5">
                <label htmlFor="svga-studio-url" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Product Webpage or Direct Media URL
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="svga-studio-url"
                    type="text"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://example.com/product or direct .webp / .mp4 URL"
                    className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={urlLoading}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-xs font-semibold text-white dark:text-slate-900 transition-colors whitespace-nowrap shrink-0"
                  >
                    {urlLoading ? 'Scanning...' : 'Load Media'}
                  </button>
                </div>
              </form>

              {urlError && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{urlError}</span>
                </div>
              )}

              {candidates.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Select Media Item ({candidates.length} found)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                    {candidates.map((cand) => {
                      const active = selectedCandidateUrl === cand.url;
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => {
                            setSelectedCandidateUrl(cand.url);
                            setOutputFilename(sanitizeSvgaFilename(cand.filename));
                            setOutput(null);
                          }}
                          className={`p-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                            active
                              ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40'
                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          {cand.previewUrl ? (
                            <img
                              src={getSafeImageSrc(cand.previewUrl)}
                              alt={cand.label}
                              referrerPolicy="no-referrer"
                              className="w-11 h-11 rounded-lg object-cover bg-slate-100 dark:bg-slate-800 shrink-0"
                            />
                          ) : (
                            <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-slate-500">
                              {cand.kind === 'video' ? <Film className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {cand.label}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {cand.formatLabel}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Export Form */}
          <form
            onSubmit={handleConvertAndDownload}
            className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="space-y-1.5">
              <label htmlFor="svga-studio-filename" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Output SVGA Filename
              </label>
              <input
                id="svga-studio-filename"
                type="text"
                value={outputFilename}
                disabled={converting}
                onChange={(e) => setOutputFilename(e.target.value)}
                placeholder="my-animation.svga"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="svga-studio-size-preset" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Canvas Size Preset
                </label>
                <select
                  id="svga-studio-size-preset"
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
                <label htmlFor="svga-studio-quality" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Compression &amp; App Size
                </label>
                <select
                  id="svga-studio-quality"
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
                  <label htmlFor="svga-studio-custom-w" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Exact Width (px)
                  </label>
                  <input
                    id="svga-studio-custom-w"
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
                  <label htmlFor="svga-studio-custom-h" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Exact Height (px)
                  </label>
                  <input
                    id="svga-studio-custom-h"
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
                <label htmlFor="svga-studio-fps" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Target Frame Rate
                </label>
                <select
                  id="svga-studio-fps"
                  value={fps}
                  disabled={converting}
                  onChange={(e) => setFps(Number(e.target.value))}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value={10}>10 FPS (Ultra Compact)</option>
                  <option value={12}>12 FPS</option>
                  <option value={15}>15 FPS (Standard SVGA)</option>
                  <option value={20}>20 FPS</option>
                  <option value={24}>24 FPS</option>
                  <option value={30}>30 FPS</option>
                </select>
              </div>

              {sizePreset !== 'original' && (
                <div className="space-y-1.5">
                  <label htmlFor="svga-studio-fit" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Screen Fit Mode
                  </label>
                  <select
                    id="svga-studio-fit"
                    value={fitMode}
                    disabled={converting}
                    onChange={(e) => setFitMode(e.target.value as SvgaFitMode)}
                    className="w-full min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="cover">Fill Full Screen (Cover)</option>
                    <option value="contain">Fit Inside (Keep Full Frame)</option>
                    <option value="stretch">Stretch to Exact Edges</option>
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="svga-studio-format" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Frame Format (App Compatibility)
                </label>
                <select
                  id="svga-studio-format"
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

            {convertError && (
              <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{convertError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={converting}
              className="w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-xs sm:text-sm font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>{converting ? 'Converting to SVGA 2.0...' : 'Convert & Download .SVGA'}</span>
            </button>
          </form>
        </div>

        {/* Right Column: Live Verified SVGA Preview & Inspector */}
        <div className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              SVGA 2.0 Preview &amp; Inspector
            </h2>
            {output && (
              <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Valid v{output.movie.version}</span>
              </span>
            )}
          </div>

          {output ? (
            <div className="space-y-4">
              <SvgaCanvasPlayer movie={output.movie} showAdvancedControls />

              {output.audioIncluded || output.movie.audioKeys.length > 0 ? (
                <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/35 flex items-start gap-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                  <Volume2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">
                      Sound Embedded Inside .SVGA (MP3
                      {output.audioDurationMs ? ` · ${(output.audioDurationMs / 1000).toFixed(1)}s` : ''}
                      {output.audioByteLength ? ` · ${formatBytes(output.audioByteLength)}` : ''})
                    </p>
                    <p className="text-[11px] text-emerald-700/90 dark:text-emerald-300/90">
                      This file carries real MP3 audio synced with the animation. If your phone browser pauses sound automatically, tap the orange &ldquo;Tap for Sound&rdquo; button on the preview.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <VolumeX className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">No Sound Embedded Inside .SVGA</p>
                    <p className="text-[11px] text-amber-700/90 dark:text-amber-300/90">
                      {output.audioNote || 'No audio track was found in this source media.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Filename</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 truncate">{output.filename}</span>
                </div>
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Canvas ViewBox</span>
                  <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {output.movie.width} x {output.movie.height} px
                  </span>
                </div>
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Animation</span>
                  <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {output.movie.frameCount} frames · {output.movie.fps} FPS
                  </span>
                </div>
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Binary Size</span>
                  <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatBytes(output.svgaBytes.byteLength)}
                  </span>
                </div>
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Packing</span>
                  <span className="text-right text-slate-700 dark:text-slate-300">
                    {output.compressionSummary}
                  </span>
                </div>
                <div className="px-3.5 py-2.5 flex justify-between gap-3">
                  <span className="text-slate-500 dark:text-slate-400">Audio Track</span>
                  <span className="text-right font-mono text-slate-900 dark:text-slate-100">
                    {output.audioIncluded || output.movie.audioKeys.length > 0
                      ? `MP3 (${output.audioDurationMs ? `${(output.audioDurationMs / 1000).toFixed(1)}s` : `${output.movie.audioKeys.length} track`}${output.audioByteLength ? ` · ${formatBytes(output.audioByteLength)}` : ''})`
                      : output.audioNote || 'None'}
                  </span>
                </div>
              </div>

              {output.svgaBytes.byteLength > 3 * 1024 * 1024 && (
                <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    File exceeds 3 MB. If your target app rejects large uploads, switch Compression to Compact or lower FPS to 12.
                  </span>
                </div>
              )}

              <button
                type="button"
                onClick={() =>
                  onSaveSvga({
                    bytes: output.svgaBytes,
                    filename: output.filename,
                    sourceUrl: sourceMode === 'url' ? selectedCandidateUrl || urlInput.trim() : selectedFile?.name,
                    movie: output.movie,
                  })
                }
                className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download {output.filename}</span>
              </button>
            </div>
          ) : (
            <div className="py-12 px-4 text-center space-y-2 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              <Sparkles className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                Ready to encode SVGA 2.0
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                Choose a local file or load media from a URL on the left, set your size preset, and click Convert &amp; Download .SVGA.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
