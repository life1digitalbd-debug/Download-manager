import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Layers,
  Lock,
  MoreVertical,
  Music,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type {
  ContextMenuTarget,
  DetectedImage,
  DetectedLink,
  DetectedMedia,
  PageInspectionResult,
  SvgaConversionTarget,
  ViewMode,
} from '../types/browser';
import {
  formatBytes,
  formatMediaTypeLabel,
  getDisplayHost,
  getSafeImageSrc,
  getSafeVideoSrc,
} from '../services/urlUtils';
import { useLongPress } from './LongPressContextMenu';

interface WebsiteViewerProps {
  currentUrl: string;
  inspection: PageInspectionResult | null;
  loading: boolean;
  error: string | null;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  onRetry: () => void;
  onNavigateUrl: (url: string) => void;
  onDownloadImage: (image: DetectedImage) => void;
  onDownloadMedia: (media: DetectedMedia) => void;
  onDownloadDirectFile: (url: string, filename: string, mimeType?: string) => void;
  onPreviewImage: (image: DetectedImage) => void;
  onPreviewVideo: (media: DetectedMedia) => void;
  onCopyUrl: (url: string, label: string) => void;
  onOpenContextMenu: (target: ContextMenuTarget, x: number, y: number) => void;
  onDownloadAsSvga?: (target: SvgaConversionTarget) => void;
  nativeBrowserMode?: boolean;
  nativeBrowserTitle?: string;
  nativeBrowserUrl?: string;
  nativeBrowserLoading?: boolean;
  nativeBrowserProgress?: number;
  nativeBrowserError?: { url: string; code: number; message: string } | null;
  nativeMediaOverlayOpen?: boolean;
  onToggleNativeMediaOverlay?: (open: boolean) => void;
  onViewportRectChange?: (rect: { left: number; top: number; width: number; height: number }) => void;
}

function SiteIcon({ url, faviconUrl }: { url: string; faviconUrl?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const isHttps = url.startsWith('https://');
  if (faviconUrl && failedUrl !== faviconUrl) {
    return (
      <img
        key={faviconUrl}
        src={getSafeImageSrc(faviconUrl)}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(faviconUrl)}
        className="w-4 h-4 rounded-sm object-contain shrink-0"
      />
    );
  }
  return isHttps ? (
    <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
  ) : (
    <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
  );
}

function ImageTile({
  image,
  onPreview,
  onDownload,
  onDownloadDirectFile,
  onDownloadAsSvga,
  onCopy,
  onOpenMenu,
}: {
  image: DetectedImage;
  onPreview: (img: DetectedImage) => void;
  onDownload: (img: DetectedImage) => void;
  onDownloadDirectFile: (url: string, filename: string, mimeType?: string) => void;
  onDownloadAsSvga?: (target: SvgaConversionTarget) => void;
  onCopy: (url: string, label: string) => void;
  onOpenMenu: (target: ContextMenuTarget, x: number, y: number) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(
    image.width && image.height ? { w: image.width, h: image.height } : null
  );

  const longPress = useLongPress({
    onLongPress: (x, y) =>
      onOpenMenu({ kind: 'image', image: dims ? { ...image, width: dims.w, height: dims.h } : image }, x, y),
  });

  const primaryLabel = image.isAnimated ? 'Download Animated Image' : 'Download Original Image';

  return (
    <div
      className="group rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col select-none"
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onPointerLeave={longPress.onPointerLeave}
      onContextMenu={longPress.onContextMenu}
    >
      <div className="relative aspect-[4/3] bg-slate-100 dark:bg-slate-800 overflow-hidden">
        {failed ? (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 p-4 text-center text-slate-400">
            <ImageIcon className="w-7 h-7" />
            <span className="text-xs line-clamp-2">{image.filename}</span>
          </div>
        ) : (
          <img
            src={getSafeImageSrc(image.url)}
            alt={image.alt}
            referrerPolicy="no-referrer"
            draggable={false}
            onClick={() => {
              if (longPress.wasLongPressTriggered()) return;
              onPreview(dims ? { ...image, width: dims.w, height: dims.h } : image);
            }}
            onLoad={(e) => {
              const target = e.currentTarget;
              if (target.naturalWidth && target.naturalHeight) {
                setDims({ w: target.naturalWidth, h: target.naturalHeight });
              }
            }}
            onError={() => setFailed(true)}
            className={`w-full h-full cursor-pointer transition-transform duration-200 group-hover:scale-[1.02] ${
              image.mediaFormat === 'svg' || image.extension === 'svg'
                ? 'object-contain p-2 bg-slate-900/5 dark:bg-slate-950/60'
                : 'object-cover'
            }`}
          />
        )}

        <button
          type="button"
          aria-label={`More actions for ${image.filename}`}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenMenu(
              { kind: 'image', image: dims ? { ...image, width: dims.w, height: dims.h } : image },
              rect.left,
              rect.bottom + 6
            );
          }}
          className="absolute top-2 right-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-slate-950/70 text-white hover:bg-slate-950 transition-colors"
        >
          <MoreVertical className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{image.filename}</p>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
            <span>{formatMediaTypeLabel(image)}</span>
            {dims && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {dims.w} x {dims.h}
                </span>
              </>
            )}
            {image.sizeBytes && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatBytes(image.sizeBytes)}</span>
              </>
            )}
          </div>
          {image.thumbnailUrl && (
            <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
              Original file extracted instead of page thumbnail
            </p>
          )}
          {image.staticPreviewOnly && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400 flex items-start gap-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{image.staticPreviewReason || 'Static preview only available'}</span>
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDownload(image)}
              className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{primaryLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => onPreview(dims ? { ...image, width: dims.w, height: dims.h } : image)}
              aria-label={`Preview ${image.filename}`}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors shrink-0"
            >
              <Eye className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onCopy(image.url, 'Image link copied')}
              aria-label={`Copy URL for ${image.filename}`}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors shrink-0"
            >
              <Copy className="w-4 h-4" />
            </button>
          </div>

          {image.companionVideoUrl && (
            <button
              type="button"
              onClick={() =>
                onDownloadDirectFile(
                  image.companionVideoUrl!,
                  image.companionVideoFilename || 'video.mp4',
                  image.companionVideoMimeType
                )
              }
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Film className="w-3.5 h-3.5 shrink-0" />
              <span>Download Video</span>
            </button>
          )}

          {onDownloadAsSvga && (
            <button
              type="button"
              onClick={() =>
                onDownloadAsSvga({
                  url: image.url,
                  filename: image.filename,
                  mimeType: image.mimeType,
                  companionVideoUrl: image.companionVideoUrl,
                  companionVideoMimeType: image.companionVideoMimeType,
                  isAnimated: image.isAnimated,
                })
              }
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 text-xs font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{image.isAnimated ? 'Convert Animation to SVGA' : 'Convert Image to SVGA'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ReaderInlineImage({
  image,
  onPreview,
  onOpenMenu,
  onDownload,
  onDownloadAsSvga,
}: {
  image: DetectedImage;
  onPreview: (img: DetectedImage) => void;
  onOpenMenu: (target: ContextMenuTarget, x: number, y: number) => void;
  onDownload: (img: DetectedImage) => void;
  onDownloadAsSvga?: (target: SvgaConversionTarget) => void;
}) {
  const [failed, setFailed] = useState(false);
  const longPress = useLongPress({
    onLongPress: (x, y) => onOpenMenu({ kind: 'image', image }, x, y),
  });

  if (failed) return null;

  return (
    <figure
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden select-none"
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onPointerLeave={longPress.onPointerLeave}
      onContextMenu={longPress.onContextMenu}
    >
      <div className="relative bg-slate-100 dark:bg-slate-800">
        <img
          src={getSafeImageSrc(image.url)}
          alt={image.alt}
          referrerPolicy="no-referrer"
          draggable={false}
          onClick={() => {
            if (longPress.wasLongPressTriggered()) return;
            onPreview(image);
          }}
          onError={() => setFailed(true)}
          className="w-full max-h-80 object-contain mx-auto cursor-pointer"
        />
      </div>
      <figcaption className="px-3.5 py-2.5 flex items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
            {image.alt || image.filename}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {formatMediaTypeLabel(image)}
            {image.sizeBytes ? ` · ${formatBytes(image.sizeBytes)}` : ''}
            {image.staticPreviewOnly ? ' · Static preview only' : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onDownload(image)}
            aria-label={`${image.isAnimated ? 'Download Animated Image' : 'Download Original Image'}: ${image.filename}`}
            className="min-h-[38px] px-3 flex items-center justify-center gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{image.isAnimated ? 'Animated' : 'Original'}</span>
          </button>
          {onDownloadAsSvga && (
            <button
              type="button"
              onClick={() =>
                onDownloadAsSvga({
                  url: image.url,
                  filename: image.filename,
                  mimeType: image.mimeType,
                  companionVideoUrl: image.companionVideoUrl,
                  companionVideoMimeType: image.companionVideoMimeType,
                  isAnimated: image.isAnimated,
                })
              }
              aria-label={`Download ${image.filename} as SVGA`}
              className="min-h-[38px] px-2.5 flex items-center justify-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/40 hover:bg-indigo-600 hover:text-white text-xs font-semibold text-indigo-700 dark:text-indigo-300 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>SVGA</span>
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onOpenMenu({ kind: 'image', image }, rect.left, rect.bottom + 6);
            }}
            aria-label={`Options for ${image.filename}`}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>
        </div>
      </figcaption>
    </figure>
  );
}

function InteractiveLinkRow({
  link,
  onOpenLink,
  onOpenMenu,
}: {
  link: DetectedLink;
  onOpenLink: (url: string) => void;
  onOpenMenu: (target: ContextMenuTarget, x: number, y: number) => void;
}) {
  const longPress = useLongPress({
    onLongPress: (x, y) => onOpenMenu({ kind: 'link', link }, x, y),
  });

  return (
    <div
      className="py-2.5 px-3 rounded-xl hover:bg-slate-100/80 dark:hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-3 select-none"
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onPointerLeave={longPress.onPointerLeave}
      onContextMenu={longPress.onContextMenu}
    >
      <button
        type="button"
        onClick={() => {
          if (longPress.wasLongPressTriggered()) return;
          onOpenLink(link.url);
        }}
        className="min-w-0 text-left flex-1"
      >
        <p className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline truncate">
          {link.text}
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">{link.url}</p>
      </button>
      <button
        type="button"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onOpenMenu({ kind: 'link', link }, rect.left, rect.bottom + 6);
        }}
        aria-label={`Link options for ${link.text}`}
        className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-700 shrink-0 transition-colors"
      >
        <MoreVertical className="w-4 h-4" />
      </button>
    </div>
  );
}

function getMediaIcon(kind: DetectedMedia['kind']) {
  switch (kind) {
    case 'video':
      return Film;
    case 'audio':
      return Music;
    case 'archive':
      return FileArchive;
    case 'image':
      return ImageIcon;
    default:
      return FileText;
  }
}

export function WebsiteViewer({
  currentUrl,
  inspection,
  loading,
  error,
  viewMode,
  onChangeViewMode,
  onRetry,
  onNavigateUrl,
  onDownloadImage,
  onDownloadMedia,
  onDownloadDirectFile,
  onPreviewImage,
  onPreviewVideo,
  onCopyUrl,
  onOpenContextMenu,
  onDownloadAsSvga,
  nativeBrowserMode = false,
  nativeBrowserTitle,
  nativeBrowserUrl,
  nativeBrowserLoading = false,
  nativeBrowserProgress = 0,
  nativeBrowserError = null,
  nativeMediaOverlayOpen = false,
  onToggleNativeMediaOverlay,
  onViewportRectChange,
}: WebsiteViewerProps) {
  const [mediaFilter, setMediaFilter] = useState<'all' | 'animated' | 'original' | 'videos' | 'files'>('all');
  const [iframeLoading, setIframeLoading] = useState(false);
  const nativeViewportRef = useRef<HTMLDivElement | null>(null);

  const isNativeWebActive = nativeBrowserMode && !nativeMediaOverlayOpen;
  const resolvedUrl = (nativeBrowserMode ? nativeBrowserUrl : inspection?.finalUrl) || currentUrl;
  const externalHref = resolvedUrl.startsWith('/') ? `${window.location.origin}${resolvedUrl}` : resolvedUrl;

  useEffect(() => {
    if (!isNativeWebActive || nativeBrowserError || !onViewportRectChange) return;
    const measure = () => {
      const el = nativeViewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      onViewportRectChange({
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };

    measure();
    const rafId = window.requestAnimationFrame(measure);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nativeViewportRef.current) {
      ro = new ResizeObserver(() => measure());
      ro.observe(nativeViewportRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [isNativeWebActive, nativeBrowserError, onViewportRectChange, resolvedUrl]);

  useEffect(() => {
    if (
      nativeBrowserMode ||
      viewMode !== 'embedded' ||
      loading ||
      !inspection ||
      !inspection.embeddable ||
      inspection.accessRestricted ||
      inspection.isDirectFile ||
      error
    ) {
      setIframeLoading(false);
      return;
    }
    setIframeLoading(true);
    const timer = window.setTimeout(() => setIframeLoading(false), 12_000);
    return () => window.clearTimeout(timer);
  }, [error, inspection, loading, nativeBrowserMode, resolvedUrl, viewMode]);

  const animatedImages = useMemo(
    () => (inspection?.images || []).filter((img) => Boolean(img.isAnimated)),
    [inspection]
  );
  const originalStaticImages = useMemo(
    () => (inspection?.images || []).filter((img) => !img.isAnimated),
    [inspection]
  );
  const videoEntries = useMemo(
    () => (inspection?.mediaFiles || []).filter((m) => m.kind === 'video'),
    [inspection]
  );
  const otherFiles = useMemo(
    () => (inspection?.mediaFiles || []).filter((m) => m.kind !== 'video'),
    [inspection]
  );

  const filteredImages = useMemo(() => {
    if (!inspection) return [];
    if (mediaFilter === 'animated') return animatedImages;
    if (mediaFilter === 'original') return originalStaticImages;
    if (mediaFilter === 'videos' || mediaFilter === 'files') return [];
    return inspection.images;
  }, [animatedImages, inspection, mediaFilter, originalStaticImages]);

  const filteredVideos = useMemo(() => {
    if (!inspection) return [];
    if (mediaFilter === 'animated' || mediaFilter === 'original' || mediaFilter === 'files') return [];
    return videoEntries;
  }, [inspection, mediaFilter, videoEntries]);

  const filteredFiles = useMemo(() => {
    if (!inspection) return [];
    if (mediaFilter === 'animated' || mediaFilter === 'original' || mediaFilter === 'videos') return [];
    return otherFiles;
  }, [inspection, mediaFilter, otherFiles]);

  if (nativeBrowserMode && !nativeMediaOverlayOpen) {
    return (
      <div className="flex flex-col h-full">
        {/* Real Native WebView Progress Bar */}
        {nativeBrowserLoading && (
          <div className="h-0.5 w-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0">
            <div
              className="h-full bg-blue-600 transition-all duration-200"
              style={{ width: `${Math.max(12, Math.min(100, nativeBrowserProgress || 20))}%` }}
            />
          </div>
        )}

        {/* Compact Native Browser Sub-Toolbar */}
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 sm:px-5 py-2 flex items-center justify-between gap-2.5 shrink-0">
          <div className="min-w-0 flex items-center gap-2 flex-1">
            <SiteIcon url={resolvedUrl} faviconUrl={inspection?.faviconUrl} />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {nativeBrowserTitle || getDisplayHost(resolvedUrl)}
              </p>
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                {resolvedUrl}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onToggleNativeMediaOverlay && (
              <button
                type="button"
                onClick={() => onToggleNativeMediaOverlay(true)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Page Media</span>
              </button>
            )}
          </div>
        </div>

        {/* Native WebView Viewport Host / Offline Error View */}
        <div className="flex-1 min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950">
          {nativeBrowserError ? (
            <div className="max-w-xl mx-auto my-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Unable to load webpage
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {nativeBrowserError.message}
                  </p>
                  <p className="text-xs font-mono text-slate-400 truncate pt-1">
                    {nativeBrowserError.url}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onRetry}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              ref={nativeViewportRef}
              aria-label="In-app browser viewport"
              className="flex-1 w-full min-h-[260px] bg-white dark:bg-slate-950"
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Linear progress bar */}
      {(loading || iframeLoading) && (
        <div className="h-0.5 w-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0">
          <div className="h-full w-2/5 bg-blue-600 animate-[pulse_1s_ease-in-out_infinite]" />
        </div>
      )}

      {/* Viewer Sub-Toolbar */}
      <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5 flex-1">
          {nativeBrowserMode && nativeMediaOverlayOpen && onToggleNativeMediaOverlay && (
            <button
              type="button"
              onClick={() => onToggleNativeMediaOverlay(false)}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Website</span>
            </button>
          )}
          <SiteIcon url={resolvedUrl} faviconUrl={inspection?.faviconUrl} />
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {inspection?.title || nativeBrowserTitle || getDisplayHost(currentUrl)}
            </p>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="font-mono truncate max-w-[200px] sm:max-w-md">{resolvedUrl}</span>
              {inspection && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {inspection.images.length} images · {inspection.mediaFiles.length} media &amp; files
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {!nativeBrowserMode && (
          <div className="flex items-center gap-2 shrink-0 overflow-x-auto max-w-full">
            {/* View Mode Segmented Controls */}
            <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onChangeViewMode('embedded')}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'embedded'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Actual Website
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode('reader')}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'reader'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Reader & Media
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode('media')}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === 'media'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Images & Files ({(inspection?.images.length || 0) + (inspection?.mediaFiles.length || 0)})
              </button>
            </div>

            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">External</span>
            </a>
          </div>
        )}
      </div>

      {/* Main Viewport Content */}
      <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950">
        {loading && !inspection && (
          <div className="max-w-4xl mx-auto p-6 space-y-4">
            <div className="h-8 w-2/3 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse" />
            <div className="h-4 w-full rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
            <div className="h-4 w-5/6 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4">
              <div className="aspect-[4/3] rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="aspect-[4/3] rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="aspect-[4/3] rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
            </div>
          </div>
        )}

        {error && !loading && (
          <div className="max-w-xl mx-auto my-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">Unable to load destination</h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">{error}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Try Again</span>
              </button>
              {currentUrl.startsWith('http') && (
                <a
                  href={currentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open in External Browser</span>
                </a>
              )}
            </div>
          </div>
        )}

        {/* Access Restricted State */}
        {!loading && !error && inspection?.accessRestricted && (
          <div className="max-w-xl mx-auto my-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Website Access Policy ({inspection.statusCode})
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {inspection.accessRestrictionReason}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={externalHref}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in External Browser</span>
              </a>
            </div>
          </div>
        )}

        {/* Direct File Resource View */}
        {!loading && !error && inspection?.isDirectFile && inspection.directFileInfo && (
          <div className="max-w-2xl mx-auto my-8 px-4 space-y-6">
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="space-y-1">
                <p className="text-xs font-medium text-blue-600 dark:text-blue-400">Direct Resource</p>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white break-all">
                  {inspection.directFileInfo.filename}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>{formatMediaTypeLabel(inspection.directFileInfo)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{inspection.directFileInfo.mimeType}</span>
                  {inspection.directFileInfo.width && inspection.directFileInfo.height && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {inspection.directFileInfo.width} x {inspection.directFileInfo.height}
                      </span>
                    </>
                  )}
                  {inspection.directFileInfo.sizeBytes && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(inspection.directFileInfo.sizeBytes)}</span>
                    </>
                  )}
                </div>
              </div>

              {inspection.directFileInfo.category === 'image' && (
                <div className="rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <img
                    src={getSafeImageSrc(inspection.finalUrl)}
                    alt={inspection.directFileInfo.filename}
                    referrerPolicy="no-referrer"
                    className="max-h-96 w-full object-contain mx-auto"
                  />
                </div>
              )}

              {inspection.directFileInfo.category === 'video' && (
                <div className="rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-700">
                  <video
                    src={getSafeVideoSrc(inspection.finalUrl, inspection.requestedUrl)}
                    controls
                    loop
                    playsInline
                    preload="metadata"
                    className="max-h-96 w-full mx-auto"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    onDownloadDirectFile(
                      inspection.finalUrl,
                      inspection.directFileInfo!.filename,
                      inspection.directFileInfo!.mimeType
                    )
                  }
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {inspection.directFileInfo.category === 'video'
                      ? 'Download Video'
                      : inspection.directFileInfo.category === 'image' && inspection.directFileInfo.isAnimated
                        ? 'Download Animated Image'
                        : inspection.directFileInfo.category === 'image'
                          ? 'Download Original Image'
                          : 'Download Original File'}
                  </span>
                </button>
                {onDownloadAsSvga &&
                  (inspection.directFileInfo.category === 'image' || inspection.directFileInfo.category === 'video') && (
                    <button
                      type="button"
                      onClick={() =>
                        onDownloadAsSvga({
                          url: inspection.finalUrl,
                          filename: inspection.directFileInfo!.filename,
                          mimeType: inspection.directFileInfo!.mimeType,
                          isAnimated: inspection.directFileInfo!.isAnimated,
                        })
                      }
                      className="min-h-[44px] px-4 py-2.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>Download as SVGA</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => onCopyUrl(inspection.finalUrl, 'Resource URL copied')}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <Copy className="w-4 h-4" />
                  <span>Copy URL</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Mode 1: Actual Website (Embedded Frame) */}
        {!loading && inspection && !error && !inspection.accessRestricted && !inspection.isDirectFile && viewMode === 'embedded' && (
          <div className="h-full min-h-[520px] flex flex-col">
            {!inspection.embeddable ? (
              <div className="max-w-xl mx-auto my-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      Website Blocks Embedded Framing (HTTP {inspection.statusCode})
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {inspection.title || getDisplayHost(resolvedUrl)}
                      </span>{' '}
                      is online, but its security policy prevents displaying inside a cross-origin web iframe.
                    </p>
                    <p className="text-xs font-mono text-amber-700 dark:text-amber-400">
                      {inspection.embedBlockedReason || 'Blocked by X-Frame-Options or Content-Security-Policy frame-ancestors.'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                      Open the full interactive website in a new browser tab, or use the Android app&apos;s built-in full-page WebView where frame policies do not block top-level navigation. Reader &amp; Media is available separately only if you want extracted text and media.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <a
                    href={externalHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open Full Website</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => onChangeViewMode('reader')}
                    className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    Reader &amp; Media (Optional)
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeViewMode('media')}
                    className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    Images &amp; Files ({inspection.images.length + inspection.mediaFiles.length})
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative flex-1 flex flex-col">
                <div className="px-4 py-1.5 bg-slate-100 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <span>
                    Showing the live website. Optional tools: Reader &amp; Media and Images &amp; Files.
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => onChangeViewMode('media')}
                      className="font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      Inspect Media
                    </button>
                  </div>
                </div>
                <div className="relative flex-1 flex flex-col min-h-[540px]">
                  {iframeLoading && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/80 dark:bg-slate-950/80 backdrop-blur-[1px] pointer-events-none">
                      <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                        <RefreshCw className="w-4 h-4 animate-spin text-blue-600" />
                        <span>Loading website frame...</span>
                      </div>
                    </div>
                  )}
                  <iframe
                    key={resolvedUrl}
                    src={resolvedUrl}
                    title={inspection?.title || 'Embedded Website'}
                    allow="autoplay; fullscreen; picture-in-picture"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                    referrerPolicy="no-referrer"
                    onLoad={() => setIframeLoading(false)}
                    onError={() => setIframeLoading(false)}
                    className="w-full flex-1 min-h-[540px] bg-white border-0"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mode 2: Mobile-Friendly Reader & Media View */}
        {!loading && !error && inspection && !inspection.accessRestricted && !inspection.isDirectFile && viewMode === 'reader' && (
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-8">
            {/* Page Header */}
            <header className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{getDisplayHost(inspection.finalUrl)}</span>
                <span aria-hidden="true">·</span>
                <span>Reader &amp; Media View</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
                {inspection.title}
              </h1>
              {inspection.description && (
                <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
                  {inspection.description}
                </p>
              )}
            </header>

            {/* Product URL Isolation Notice */}
            {inspection.productIsolation?.isProductPage && (
              <div
                className={`rounded-2xl border px-4 py-3 text-xs flex items-start gap-2.5 ${
                  inspection.productIsolation.identified
                    ? 'border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                }`}
              >
                {inspection.productIsolation.identified ? (
                  <Eye className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                )}
                <span>
                  {inspection.productIsolation.reason ||
                    (inspection.productIsolation.identified
                      ? `Showing isolated media for ${inspection.productIsolation.productTitle || 'requested product'}.`
                      : 'Could not reliably identify the main product media for this URL.')}
                </span>
              </div>
            )}

            {/* Quick Accessible Images Strip */}
            {inspection.images.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Accessible Page Images ({inspection.images.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => onChangeViewMode('media')}
                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Open Full Gallery
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {inspection.images.slice(0, 6).map((img) => (
                    <ReaderInlineImage
                      key={img.id}
                      image={img}
                      onPreview={onPreviewImage}
                      onOpenMenu={onOpenContextMenu}
                      onDownload={onDownloadImage}
                      onDownloadAsSvga={onDownloadAsSvga}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Downloadable Videos & Files */}
            {inspection.mediaFiles.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Downloadable Media &amp; Files ({inspection.mediaFiles.length})
                </h2>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                  {inspection.mediaFiles.map((media) => {
                    const Icon = getMediaIcon(media.kind);
                    return (
                      <div key={media.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {media.filename}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              <span>{formatMediaTypeLabel(media)}</span>
                              {media.sizeBytes ? ` · ${formatBytes(media.sizeBytes)}` : ''}
                            </p>
                            {media.staticPreviewOnly && media.staticPreviewReason && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                                {media.staticPreviewReason}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {media.kind === 'video' && !media.staticPreviewOnly ? (
                            <>
                              <button
                                type="button"
                                onClick={() => onPreviewVideo(media)}
                                className="min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onDownloadMedia(media)}
                                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Download Video</span>
                              </button>
                            </>
                          ) : media.staticPreviewOnly && media.posterUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                onDownloadDirectFile(
                                  media.posterUrl!,
                                  media.posterUrl!.split('?')[0].split('/').pop() || 'static-poster.jpg'
                                )
                              }
                              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download Original Image</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onDownloadMedia(media)}
                              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>
                                {media.isAnimated
                                  ? 'Download Animated Image'
                                  : media.kind === 'image'
                                    ? 'Download Original Image'
                                    : 'Download File'}
                              </span>
                            </button>
                          )}
                          {onDownloadAsSvga && (media.kind === 'video' || media.kind === 'image' || media.posterUrl) && (
                            <button
                              type="button"
                              onClick={() => {
                                const usePoster = Boolean(media.staticPreviewOnly && media.posterUrl);
                                const posterName =
                                  usePoster && media.posterUrl
                                    ? media.posterUrl.split('?')[0].split('/').pop() || 'static-poster.jpg'
                                    : media.filename;
                                onDownloadAsSvga({
                                  url: usePoster ? media.posterUrl! : media.url,
                                  filename: posterName,
                                  mimeType: usePoster ? undefined : media.mimeType,
                                  posterUrl: media.posterUrl,
                                  isAnimated: usePoster ? false : media.isAnimated,
                                });
                              }}
                              className="min-h-[40px] px-3 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>{media.staticPreviewOnly ? 'Poster to SVGA' : 'SVGA'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Readable Page Content */}
            <article className="space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Page Content</h2>
              {inspection.readerBlocks.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No structured article text was detected on this page. Check the Images &amp; Files tab or open the website externally.
                </p>
              ) : (
                <div className="space-y-4 text-slate-800 dark:text-slate-200 leading-relaxed">
                  {inspection.readerBlocks.map((block, index) => {
                    if (block.type === 'heading') {
                      return (
                        <h3 key={index} className="text-lg font-semibold text-slate-900 dark:text-white pt-2">
                          {block.text}
                        </h3>
                      );
                    }
                    if (block.type === 'quote') {
                      return (
                        <blockquote
                          key={index}
                          className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 italic text-sm text-slate-700 dark:text-slate-300"
                        >
                          {block.text}
                        </blockquote>
                      );
                    }
                    if (block.type === 'list' && block.items) {
                      return (
                        <ul key={index} className="list-disc pl-6 space-y-1.5 text-sm sm:text-[15px]">
                          {block.items.map((item, liIdx) => (
                            <li key={liIdx}>{item}</li>
                          ))}
                        </ul>
                      );
                    }
                    return (
                      <p key={index} className="text-sm sm:text-[15px] max-w-[72ch]">
                        {block.text}
                      </p>
                    );
                  })}
                </div>
              )}
            </article>

            {/* Page Links */}
            {inspection.links.length > 0 && (
              <section className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Page Links ({inspection.links.length})
                  </h2>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Long-press or tap menu for options
                  </span>
                </div>
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 divide-y divide-slate-100 dark:divide-slate-800">
                  {inspection.links.slice(0, 25).map((link) => (
                    <InteractiveLinkRow
                      key={link.id}
                      link={link}
                      onOpenLink={onNavigateUrl}
                      onOpenMenu={onOpenContextMenu}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* Mode 3: Detected Images & Media Files Gallery */}
        {!loading && !error && inspection && !inspection.accessRestricted && !inspection.isDirectFile && viewMode === 'media' && (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Detected Images, Animation &amp; Videos
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Animated GIF, animated WebP, APNG, and playable video previews preserve their original motion and file format.
                </p>
              </div>

              <div className="flex items-center p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800 overflow-x-auto max-w-full">
                {(
                  [
                    { id: 'all', label: `All (${inspection.images.length + inspection.mediaFiles.length})` },
                    { id: 'animated', label: `Animated Images (${animatedImages.length})` },
                    { id: 'original', label: `Original Images (${originalStaticImages.length})` },
                    { id: 'videos', label: `Videos (${videoEntries.length})` },
                    { id: 'files', label: `Files (${otherFiles.length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMediaFilter(tab.id)}
                    className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      mediaFilter === tab.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {inspection.productIsolation?.isProductPage && (
              <div
                className={`rounded-2xl border px-4 py-3 text-xs flex items-start gap-2.5 ${
                  inspection.productIsolation.identified
                    ? 'border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                }`}
              >
                {inspection.productIsolation.identified ? (
                  <Eye className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                )}
                <span>
                  {inspection.productIsolation.reason ||
                    (inspection.productIsolation.identified
                      ? `Showing isolated media for ${inspection.productIsolation.productTitle || 'requested product'}.`
                      : 'Could not reliably identify the main product media for this URL.')}
                </span>
              </div>
            )}

            {filteredImages.length === 0 && filteredVideos.length === 0 && filteredFiles.length === 0 && (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
                <ImageIcon className="w-7 h-7 text-slate-400 mx-auto" />
                <p className="text-sm font-medium text-slate-900 dark:text-white">
                  {inspection.productIsolation?.isProductPage && !inspection.productIsolation.identified
                    ? 'Main product media could not be identified'
                    : 'No accessible media matched'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  {inspection.productIsolation?.isProductPage && !inspection.productIsolation.identified
                    ? inspection.productIsolation.reason
                    : 'Switch filter tabs or try inspecting a page with publicly accessible images, animations, or direct video links.'}
                </p>
              </div>
            )}

            {/* Video Streams & Static-Preview Notices */}
            {filteredVideos.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Videos &amp; Motion Streams
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredVideos.map((media) => (
                    <div
                      key={media.id}
                      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col"
                    >
                      <div className="aspect-video bg-slate-950 relative overflow-hidden">
                        {media.staticPreviewOnly ? (
                          media.posterUrl ? (
                            <img
                              src={getSafeImageSrc(media.posterUrl)}
                              alt={media.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-400">
                              <Film className="w-8 h-8" />
                            </div>
                          )
                        ) : (
                          <video
                            src={getSafeVideoSrc(media.url, inspection.finalUrl)}
                            poster={media.posterUrl ? getSafeImageSrc(media.posterUrl) : undefined}
                            controls
                            loop
                            playsInline
                            preload="metadata"
                            className="w-full h-full object-contain bg-slate-950"
                          />
                        )}
                      </div>

                      <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {media.filename}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            <span>{media.staticPreviewOnly ? 'Static Preview Only' : formatMediaTypeLabel(media)}</span>
                            {media.sizeBytes ? ` · ${formatBytes(media.sizeBytes)}` : ''}
                            {' · '}
                            {getDisplayHost(media.url)}
                          </p>
                          {media.staticPreviewOnly && media.staticPreviewReason && (
                            <p className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1.5 pt-1">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <span>{media.staticPreviewReason}</span>
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {!media.staticPreviewOnly ? (
                            <>
                              <button
                                type="button"
                                onClick={() => onDownloadMedia(media)}
                                className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Download Video</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onPreviewVideo(media)}
                                aria-label={`Fullscreen preview ${media.filename}`}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                            </>
                          ) : media.posterUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                onDownloadDirectFile(
                                  media.posterUrl!,
                                  media.posterUrl!.split('?')[0].split('/').pop() || 'static-poster.jpg'
                                )
                              }
                              className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download Original Image (Static Poster)</span>
                            </button>
                          ) : null}

                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              onOpenContextMenu({ kind: 'media', media }, rect.left, rect.bottom + 6);
                            }}
                            aria-label={`More actions for ${media.filename}`}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {onDownloadAsSvga && (!media.staticPreviewOnly || media.posterUrl) && (
                            <button
                              type="button"
                              onClick={() => {
                                const usePoster = Boolean(media.staticPreviewOnly && media.posterUrl);
                                const posterName =
                                  usePoster && media.posterUrl
                                    ? media.posterUrl.split('?')[0].split('/').pop() || 'static-poster.jpg'
                                    : media.filename;
                                onDownloadAsSvga({
                                  url: usePoster ? media.posterUrl! : media.url,
                                  filename: posterName,
                                  mimeType: usePoster ? undefined : media.mimeType,
                                  posterUrl: media.posterUrl,
                                  isAnimated: usePoster ? false : media.isAnimated,
                                });
                              }}
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>
                                {media.staticPreviewOnly ? 'Convert Static Poster to SVGA' : 'Convert to SVGA'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Other Downloadable Audio, Documents & Archives */}
            {filteredFiles.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Audio, Documents &amp; Archives</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredFiles.map((media) => {
                    const Icon = getMediaIcon(media.kind);
                    return (
                      <div
                        key={media.id}
                        className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                            <Icon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {media.filename}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              <span>{formatMediaTypeLabel(media)}</span>
                              {media.sizeBytes ? ` · ${formatBytes(media.sizeBytes)}` : ''}
                              {' · '}
                              {getDisplayHost(media.url)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onDownloadMedia(media)}
                            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              onOpenContextMenu({ kind: 'media', media }, rect.left, rect.bottom + 6);
                            }}
                            aria-label={`More actions for ${media.filename}`}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Animated & Original Images Grid */}
            {filteredImages.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {mediaFilter === 'animated'
                    ? 'Animated Images (GIF, WebP, APNG)'
                    : mediaFilter === 'original'
                      ? 'Original Static & Vector Images'
                      : 'Accessible Images'}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredImages.map((img) => (
                    <ImageTile
                      key={img.id}
                      image={img}
                      onPreview={onPreviewImage}
                      onDownload={onDownloadImage}
                      onDownloadDirectFile={onDownloadDirectFile}
                      onDownloadAsSvga={onDownloadAsSvga}
                      onCopy={onCopyUrl}
                      onOpenMenu={onOpenContextMenu}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
