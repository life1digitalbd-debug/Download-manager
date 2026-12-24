import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  Film,
  Maximize2,
  Minimize2,
  Sparkles,
  X,
} from 'lucide-react';
import type { DetectedImage, DetectedMedia, SvgaConversionTarget } from '../types/browser';
import {
  formatBytes,
  formatMediaTypeLabel,
  getDisplayHost,
  getSafeImageSrc,
  getSafeVideoSrc,
} from '../services/urlUtils';

interface ImagePreviewModalProps {
  image: DetectedImage | null;
  video?: DetectedMedia | null;
  onClose: () => void;
  onDownload: (image: DetectedImage) => void;
  onDownloadDirectFile: (url: string, filename: string, mimeType?: string) => void;
  onCopyUrl: (url: string, label: string) => void;
  onDownloadAsSvga?: (target: SvgaConversionTarget) => void;
}

export function ImagePreviewModal({
  image,
  video,
  onClose,
  onDownload,
  onDownloadDirectFile,
  onCopyUrl,
  onDownloadAsSvga,
}: ImagePreviewModalProps) {
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [showCompanionVideo, setShowCompanionVideo] = useState(false);

  useEffect(() => {
    setNaturalSize(null);
    setZoomed(false);
    setLoadError(false);
    setShowCompanionVideo(Boolean(video && !image));
  }, [image, video]);

  useEffect(() => {
    if (!image && !video) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [image, video, onClose]);

  if (!image && !video) return null;

  const isVideoMode = Boolean(video && !image) || (showCompanionVideo && Boolean(image?.companionVideoUrl));
  const activeUrl = isVideoMode
    ? video?.url || image?.companionVideoUrl || ''
    : image?.url || video?.posterUrl || '';
  const activeFilename = isVideoMode
    ? video?.filename || image?.companionVideoFilename || 'video.mp4'
    : image?.filename || 'image';
  const isLocalBlob = activeUrl.startsWith('blob:');

  const displayW = naturalSize?.w || image?.width;
  const displayH = naturalSize?.h || image?.height;

  const headerMetaLabel = video && !image
    ? formatMediaTypeLabel(video)
    : image
      ? formatMediaTypeLabel(image)
      : '';

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-950/92 backdrop-blur-sm text-slate-100"
      role="dialog"
      aria-modal="true"
      aria-label="Media preview"
    >
      {/* Top bar */}
      <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3.5 border-b border-slate-800/80">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white truncate">{activeFilename}</h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>{headerMetaLabel}</span>
            {!isVideoMode && displayW && displayH && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  {displayW} x {displayH}
                </span>
              </>
            )}
            {(image?.sizeBytes || video?.sizeBytes) && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{formatBytes(image?.sizeBytes || video?.sizeBytes)}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="truncate">{getDisplayHost(activeUrl)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {image?.companionVideoUrl && (
            <button
              type="button"
              onClick={() => setShowCompanionVideo((prev) => !prev)}
              className="min-h-[40px] px-3 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Film className="w-3.5 h-3.5" />
              <span>{showCompanionVideo ? 'View Image' : 'Play Companion Video'}</span>
            </button>
          )}
          {!isVideoMode && (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              title={zoomed ? 'Fit to screen' : 'View actual scale'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-200 transition-colors"
            >
              {zoomed ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Static-preview-only notice banner */}
      {(image?.staticPreviewOnly || video?.staticPreviewOnly) && (
        <div className="px-4 sm:px-6 py-2.5 bg-amber-950/60 border-b border-amber-900/60 flex items-center gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            {image?.staticPreviewReason ||
              video?.staticPreviewReason ||
              'This website only exposes a static preview image instead of a downloadable animated stream.'}
          </span>
        </div>
      )}

      {/* Viewport */}
      <div
        className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8"
        onClick={onClose}
      >
        {isVideoMode ? (
          <video
            key={activeUrl}
            src={getSafeVideoSrc(activeUrl)}
            poster={video?.posterUrl ? getSafeImageSrc(video.posterUrl) : image?.thumbnailUrl ? getSafeImageSrc(image.thumbnailUrl) : undefined}
            controls
            autoPlay
            loop
            playsInline
            onClick={(e) => e.stopPropagation()}
            onError={() => setLoadError(true)}
            className="max-h-full max-w-full rounded-lg shadow-2xl bg-black"
          />
        ) : loadError ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center space-y-3"
          >
            <p className="text-sm font-medium text-slate-200">Unable to render preview inline</p>
            <p className="text-xs text-slate-400">
              The origin server may restrict inline media previews or require authentication. You can open the URL directly in a new tab.
            </p>
            {!isLocalBlob && (
              <a
                href={activeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Original URL</span>
              </a>
            )}
          </div>
        ) : (
          <img
            src={getSafeImageSrc(activeUrl)}
            alt={image?.alt || activeFilename}
            referrerPolicy="no-referrer"
            onClick={(e) => {
              e.stopPropagation();
              setZoomed((z) => !z);
            }}
            onLoad={(e) => {
              const target = e.currentTarget;
              if (target.naturalWidth && target.naturalHeight) {
                setNaturalSize({ w: target.naturalWidth, h: target.naturalHeight });
              }
            }}
            onError={() => setLoadError(true)}
            className={
              zoomed
                ? 'max-w-none cursor-zoom-out rounded-lg shadow-2xl'
                : image?.mediaFormat === 'svg' || image?.extension === 'svg'
                  ? 'min-w-[280px] sm:min-w-[420px] min-h-[200px] max-h-full max-w-full object-contain cursor-zoom-in rounded-lg shadow-2xl bg-slate-900/40'
                  : 'max-h-full max-w-full object-contain cursor-zoom-in rounded-lg shadow-2xl'
            }
          />
        )}
      </div>

      {/* Bottom action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-t border-slate-800/80 bg-slate-950/90 pb-safe">
        <p className="text-xs text-slate-400 truncate max-w-xl font-mono hidden sm:block">
          {isLocalBlob ? 'Playing verified local downloaded file bytes' : activeUrl}
        </p>
        <div className="flex flex-wrap items-center gap-2.5 ml-auto w-full sm:w-auto justify-end">
          {!isLocalBlob && (
            <>
              <button
                type="button"
                onClick={() => onCopyUrl(activeUrl, 'Media link copied')}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Link</span>
              </button>
              <a
                href={activeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open</span>
              </a>
            </>
          )}

          {image?.companionVideoUrl && !isLocalBlob && (
            <button
              type="button"
              onClick={() =>
                onDownloadDirectFile(
                  image.companionVideoUrl!,
                  image.companionVideoFilename || 'video.mp4',
                  image.companionVideoMimeType
                )
              }
              className="min-h-[42px] px-4 py-2 rounded-xl border border-emerald-700 bg-emerald-950/50 hover:bg-emerald-900/60 text-xs font-semibold text-emerald-300 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Film className="w-3.5 h-3.5" />
              <span>Download Video</span>
            </button>
          )}

          {onDownloadAsSvga && !isLocalBlob && activeUrl && (
            <button
              type="button"
              onClick={() => {
                onDownloadAsSvga({
                  url: activeUrl,
                  filename: activeFilename,
                  mimeType: isVideoMode ? video?.mimeType || image?.companionVideoMimeType : image?.mimeType,
                  companionVideoUrl: image?.companionVideoUrl,
                  companionVideoMimeType: image?.companionVideoMimeType,
                  isAnimated: isVideoMode || image?.isAnimated,
                });
              }}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-indigo-500/70 bg-indigo-950/60 hover:bg-indigo-900/70 text-xs font-semibold text-indigo-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Download as SVGA</span>
            </button>
          )}

          {isLocalBlob ? (
            <a
              href={activeUrl}
              download={activeFilename}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save File Copy</span>
            </a>
          ) : video && !image ? (
            <button
              type="button"
              onClick={() => onDownloadDirectFile(video.url, video.filename, video.mimeType)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Video</span>
            </button>
          ) : image ? (
            <button
              type="button"
              onClick={() => onDownload(image)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{image.isAnimated ? 'Download Animated Image' : 'Download Original Image'}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
