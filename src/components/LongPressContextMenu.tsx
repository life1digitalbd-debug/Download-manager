import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Globe,
  Info,
  Link2,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  ContextMenuTarget,
  DetectedImage,
  DetectedLink,
  DetectedMedia,
  SvgaConversionTarget,
} from '../types/browser';
import {
  formatBytes,
  formatMediaTypeLabel,
  getDisplayHost,
  getSafeImageSrc,
} from '../services/urlUtils';

interface UseLongPressOptions {
  delayMs?: number;
  onLongPress: (clientX: number, clientY: number) => void;
}

export function useLongPress({ delayMs = 480, onLongPress }: UseLongPressOptions) {
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const triggeredRef = useRef(false);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPosRef.current = null;
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button === 2) return;
      triggeredRef.current = false;
      const x = e.clientX;
      const y = e.clientY;
      startPosRef.current = { x, y };
      clear();
      timerRef.current = window.setTimeout(() => {
        triggeredRef.current = true;
        onLongPress(x, y);
      }, delayMs);
    },
    [clear, delayMs, onLongPress]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!startPosRef.current) return;
      const dx = Math.abs(e.clientX - startPosRef.current.x);
      const dy = Math.abs(e.clientY - startPosRef.current.y);
      if (dx > 10 || dy > 10) {
        clear();
      }
    },
    [clear]
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      clear();
      triggeredRef.current = true;
      onLongPress(e.clientX, e.clientY);
    },
    [clear, onLongPress]
  );

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu,
    wasLongPressTriggered: () => {
      const val = triggeredRef.current;
      triggeredRef.current = false;
      return val;
    },
  };
}

interface LongPressContextMenuProps {
  target: ContextMenuTarget | null;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onDownloadImage: (image: DetectedImage) => void;
  onDownloadDirectFile: (url: string, filename: string, mimeType?: string) => void;
  onPreviewImage: (image: DetectedImage) => void;
  onPreviewVideo?: (media: DetectedMedia) => void;
  onCopyUrl: (url: string, label: string) => void;
  onOpenLink: (url: string) => void;
  onDownloadMedia: (media: DetectedMedia) => void;
  onDownloadLinkFile: (link: DetectedLink) => void;
  onDownloadAsSvga?: (target: SvgaConversionTarget) => void;
}

export function LongPressContextMenu({
  target,
  position,
  onClose,
  onDownloadImage,
  onDownloadDirectFile,
  onPreviewImage,
  onPreviewVideo,
  onCopyUrl,
  onOpenLink,
  onDownloadMedia,
  onDownloadLinkFile,
  onDownloadAsSvga,
}: LongPressContextMenuProps) {
  const [showImageInfo, setShowImageInfo] = useState(false);

  useEffect(() => {
    setShowImageInfo(false);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  const menuTitle =
    target.kind === 'image'
      ? target.image.filename
      : target.kind === 'media'
        ? target.media.filename
        : target.link.text;

  const menuUrl =
    target.kind === 'image'
      ? target.image.url
      : target.kind === 'media'
        ? target.media.posterUrl && target.media.staticPreviewOnly
          ? target.media.posterUrl
          : target.media.url
        : target.link.url;

  const clampedX = position ? Math.min(Math.max(position.x, 16), window.innerWidth - 332) : 24;
  const clampedY = position ? Math.min(Math.max(position.y, 16), window.innerHeight - 380) : 24;

  const previewThumbUrl =
    target.kind === 'image'
      ? target.image.url
      : target.kind === 'media' && target.media.posterUrl
        ? target.media.posterUrl
        : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:block bg-slate-950/45 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Resource context actions"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={
          typeof window !== 'undefined' && window.innerWidth >= 768 && position
            ? { position: 'fixed', left: clampedX, top: clampedY }
            : undefined
        }
        className="w-full md:w-[324px] rounded-t-3xl md:rounded-2xl bg-white dark:bg-slate-900 border-t md:border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-in fade-in duration-150 pb-safe"
      >
        {/* Mobile grab handle */}
        <div className="md:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header preview */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
          {previewThumbUrl ? (
            <img
              src={getSafeImageSrc(previewThumbUrl)}
              alt={menuTitle}
              referrerPolicy="no-referrer"
              className="w-11 h-11 rounded-lg object-cover bg-slate-100 dark:bg-slate-800 shrink-0 border border-slate-200 dark:border-slate-700"
            />
          ) : (
            <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 text-slate-600 dark:text-slate-300">
              {target.kind === 'media' && target.media.kind === 'video' ? (
                <Film className="w-5 h-5" />
              ) : target.kind === 'media' ? (
                <FileText className="w-5 h-5" />
              ) : (
                <Link2 className="w-5 h-5" />
              )}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{menuTitle}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate font-mono">
              {target.kind === 'image'
                ? `${formatMediaTypeLabel(target.image)} · ${getDisplayHost(menuUrl)}`
                : target.kind === 'media'
                  ? `${formatMediaTypeLabel(target.media)} · ${getDisplayHost(menuUrl)}`
                  : getDisplayHost(menuUrl)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Image Info drawer */}
        {target.kind === 'image' && showImageInfo && (
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs space-y-1.5">
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Format</span>
              <span className="font-mono text-slate-900 dark:text-slate-100">
                {formatMediaTypeLabel(target.image)}
              </span>
            </div>
            {target.image.mimeType && (
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 dark:text-slate-400">MIME Type</span>
                <span className="font-mono text-slate-900 dark:text-slate-100">{target.image.mimeType}</span>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Dimensions</span>
              <span className="font-mono text-slate-900 dark:text-slate-100">
                {target.image.width && target.image.height ? `${target.image.width} x ${target.image.height} px` : 'Auto / Original'}
              </span>
            </div>
            {target.image.sizeBytes && (
              <div className="flex justify-between gap-4">
                <span className="text-slate-500 dark:text-slate-400">File Size</span>
                <span className="font-mono text-slate-900 dark:text-slate-100">{formatBytes(target.image.sizeBytes)}</span>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Source Tag</span>
              <span className="font-mono text-slate-900 dark:text-slate-100">&lt;{target.image.sourceTag}&gt;</span>
            </div>
            {target.image.thumbnailUrl && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 pt-0.5">
                Resolved original media URL instead of static page thumbnail.
              </p>
            )}
            {target.image.staticPreviewOnly && target.image.staticPreviewReason && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400 pt-0.5">
                {target.image.staticPreviewReason}
              </p>
            )}
            <div className="pt-1">
              <p className="text-slate-500 dark:text-slate-400 mb-0.5">Direct URL</p>
              <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all line-clamp-3">
                {target.image.url}
              </p>
            </div>
          </div>
        )}

        {/* Action buttons */}
        <div className="p-2 space-y-1">
          {target.kind === 'image' && (
            <>
              {target.image.isAnimated ? (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadImage(target.image);
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    Download Animated Image ({target.image.extension.toUpperCase()}
                    {target.image.sizeBytes ? ` · ${formatBytes(target.image.sizeBytes)}` : ''})
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadImage(target.image);
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    Download Original Image ({target.image.extension.toUpperCase()}
                    {target.image.sizeBytes ? ` · ${formatBytes(target.image.sizeBytes)}` : ''})
                  </span>
                </button>
              )}

              {target.image.companionVideoUrl && (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadDirectFile(
                      target.image.companionVideoUrl!,
                      target.image.companionVideoFilename || 'video.mp4',
                      target.image.companionVideoMimeType
                    );
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
                >
                  <Film className="w-4 h-4 shrink-0" />
                  <span>Download Video</span>
                </button>
              )}

              {onDownloadAsSvga && (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadAsSvga({
                      url: target.image.url,
                      filename: target.image.filename,
                      mimeType: target.image.mimeType,
                      companionVideoUrl: target.image.companionVideoUrl,
                      companionVideoMimeType: target.image.companionVideoMimeType,
                      isAnimated: target.image.isAnimated,
                    });
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>Download as SVGA (.svga)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onPreviewImage(target.image);
                  onClose();
                }}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Eye className="w-4 h-4 shrink-0" />
                <span>{target.image.isAnimated ? 'Preview Animated Image' : 'Preview Image'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCopyUrl(target.image.url, 'Image link copied');
                  onClose();
                }}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Copy className="w-4 h-4 shrink-0" />
                <span>Copy Image Link</span>
              </button>
              <button
                type="button"
                onClick={() => setShowImageInfo((prev) => !prev)}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Info className="w-4 h-4 shrink-0" />
                <span>{showImageInfo ? 'Hide Image Information' : 'View Image Information'}</span>
              </button>
            </>
          )}

          {target.kind === 'link' && (
            <>
              <button
                type="button"
                onClick={() => {
                  onOpenLink(target.link.url);
                  onClose();
                }}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
              >
                <Globe className="w-4 h-4 shrink-0" />
                <span>Open Link</span>
              </button>
              <a
                href={target.link.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onClose}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <ExternalLink className="w-4 h-4 shrink-0" />
                <span>Open in New Tab</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  onCopyUrl(target.link.url, 'Link copied');
                  onClose();
                }}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Copy className="w-4 h-4 shrink-0" />
                <span>Copy Link</span>
              </button>
              {target.link.isDownloadable && (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadLinkFile(target.link);
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Download Linked File ({target.link.extension?.toUpperCase() || 'File'})</span>
                </button>
              )}
            </>
          )}

          {target.kind === 'media' && (
            <>
              {target.media.staticPreviewOnly && (
                <div className="mx-1 mb-1.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{target.media.staticPreviewReason || 'Only a static preview image is available.'}</span>
                </div>
              )}

              {target.media.kind === 'video' && !target.media.staticPreviewOnly && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onDownloadMedia(target.media);
                      onClose();
                    }}
                    className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>
                      Download Video ({target.media.extension.toUpperCase()}
                      {target.media.sizeBytes ? ` · ${formatBytes(target.media.sizeBytes)}` : ''})
                    </span>
                  </button>

                  {onPreviewVideo && (
                    <button
                      type="button"
                      onClick={() => {
                        onPreviewVideo(target.media);
                        onClose();
                      }}
                      className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Eye className="w-4 h-4 shrink-0" />
                      <span>Preview Video Player</span>
                    </button>
                  )}
                </>
              )}

              {target.media.kind === 'video' && target.media.posterUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const posterBase = target.media.posterUrl!.split('?')[0].split('/').pop() || 'poster-preview.jpg';
                    onDownloadDirectFile(target.media.posterUrl!, posterBase);
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Download Original Image (Static Poster)</span>
                </button>
              )}

              {target.media.kind !== 'video' && (
                <button
                  type="button"
                  onClick={() => {
                    onDownloadMedia(target.media);
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    {target.media.isAnimated
                      ? 'Download Animated Image'
                      : target.media.kind === 'image'
                        ? 'Download Original Image'
                        : 'Download File'}
                    {target.media.sizeBytes ? ` (${formatBytes(target.media.sizeBytes)})` : ''}
                  </span>
                </button>
              )}

              {onDownloadAsSvga && (target.media.kind === 'video' || target.media.kind === 'image' || target.media.posterUrl) && (
                <button
                  type="button"
                  onClick={() => {
                    const chosenUrl =
                      target.media.staticPreviewOnly && target.media.posterUrl
                        ? target.media.posterUrl
                        : target.media.url;
                    onDownloadAsSvga({
                      url: chosenUrl,
                      filename: target.media.filename,
                      mimeType: target.media.mimeType,
                      posterUrl: target.media.posterUrl,
                      isAnimated: target.media.isAnimated,
                    });
                    onClose();
                  }}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>Download as SVGA (.svga)</span>
                </button>
              )}

              {!target.media.staticPreviewOnly && (
                <a
                  href={target.media.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={onClose}
                  className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  <span>Open in New Tab</span>
                </a>
              )}

              <button
                type="button"
                onClick={() => {
                  onCopyUrl(menuUrl, 'Media link copied');
                  onClose();
                }}
                className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-3 rounded-xl text-left text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Copy className="w-4 h-4 shrink-0" />
                <span>Copy Media Link</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
