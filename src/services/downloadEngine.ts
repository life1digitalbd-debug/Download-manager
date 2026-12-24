import { useCallback, useEffect, useRef, useState } from 'react';
import type { DownloadItem, FileCategory } from '../types/browser';
import { getAndroidBridge, isAndroidNativeBridgeAvailable } from './androidBridge';
import { inspectDownloadedMediaBytes } from './mediaBinaryInspector';
import { authFetch } from './privateAuth';
import { uint8ArrayToBase64, type ParsedSvgaMovie } from './svgaEncoder';
import { categorizeFromUrlOrFilename, getDownloadEndpointUrl } from './urlUtils';

const STORAGE_KEY = 'ubdm_downloads_v1';

interface StartDownloadOptions {
  url: string;
  filename?: string;
  mimeType?: string;
  category?: FileCategory;
  referer?: string;
}

export interface StartDownloadOutcome {
  started: boolean;
  duplicate?: boolean;
  item?: DownloadItem;
  message?: string;
}

function loadPersistedDownloads(): DownloadItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as DownloadItem[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      // Streaming fetch handles do not survive full page reloads
      if (item.status === 'downloading' || item.status === 'queued') {
        return {
          ...item,
          status: 'paused' as const,
          speedBps: 0,
        };
      }
      return item;
    });
  } catch {
    return [];
  }
}

function triggerBrowserSave(blobUrl: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

async function buildSvgaThumbnailDataUrl(movie: ParsedSvgaMovie): Promise<string | undefined> {
  const metaByKey = new Map(movie.assetMetadata.map((m) => [m.key, m]));
  let iconKey: string | null = null;
  if (movie.images.has('img_0') && !metaByKey.get('img_0')?.isAudio) {
    iconKey = 'img_0';
  } else {
    const firstImgMeta = movie.assetMetadata.find((m) => !m.isAudio);
    if (firstImgMeta && movie.images.has(firstImgMeta.key)) {
      iconKey = firstImgMeta.key;
    } else {
      for (const key of movie.images.keys()) {
        if (!key.startsWith('audio_')) {
          iconKey = key;
          break;
        }
      }
    }
  }
  if (!iconKey) return undefined;
  const rawBytes = movie.images.get(iconKey);
  if (!rawBytes || rawBytes.byteLength === 0) return undefined;

  const meta = metaByKey.get(iconKey);
  const mime =
    meta?.format === 'JPEG'
      ? 'image/jpeg'
      : meta?.format === 'WebP'
        ? 'image/webp'
        : meta?.format === 'GIF'
          ? 'image/gif'
          : 'image/png';

  try {
    const blob = new Blob([rawBytes as BlobPart], { type: mime });
    const bmp = await createImageBitmap(blob);
    try {
      const maxThumb = 96;
      const scale = Math.min(1, maxThumb / Math.max(1, bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const pngUrl = canvas.toDataURL('image/png');
      if (pngUrl.length <= 36 * 1024) return pngUrl;
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      bmp.close();
    }
  } catch {
    if (rawBytes.byteLength <= 24 * 1024) {
      return `data:${mime};base64,${uint8ArrayToBase64(rawBytes)}`;
    }
    return undefined;
  }
}

export function useDownloadManager(autoSaveCompleted: boolean) {
  const [downloads, setDownloads] = useState<DownloadItem[]>(() => loadPersistedDownloads());
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const chunksRef = useRef<Map<string, Uint8Array[]>>(new Map());
  const completedBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const activeUrlsRef = useRef<Set<string>>(new Set());
  const autoSaveRef = useRef(autoSaveCompleted);
  autoSaveRef.current = autoSaveCompleted;

  useEffect(() => {
    const activeSet = new Set<string>();
    for (const d of downloads) {
      if (d.status === 'downloading' || d.status === 'queued' || d.status === 'paused' || d.status === 'native') {
        activeSet.add(d.url);
      }
    }
    activeUrlsRef.current = activeSet;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(downloads.slice(0, 100)));
    } catch {
      // Ignore storage quota issues
    }
  }, [downloads]);

  // Listen for native Android WebView progress & completion callbacks
  useEffect(() => {
    window.onAndroidDownloadProgress = ({ downloadId, downloadedBytes, totalBytes, progress }) => {
      setDownloads((prev) =>
        prev.map((item) =>
          item.nativeDownloadId === downloadId
            ? {
                ...item,
                status: 'native',
                downloadedBytes,
                totalBytes: totalBytes ?? item.totalBytes,
                progress,
              }
            : item
        )
      );
    };

    window.onAndroidDownloadComplete = ({ downloadId, totalBytes }) => {
      setDownloads((prev) =>
        prev.map((item) =>
          item.nativeDownloadId === downloadId
            ? {
                ...item,
                status: 'completed',
                downloadedBytes: totalBytes ?? item.downloadedBytes,
                totalBytes: totalBytes ?? item.totalBytes,
                progress: 100,
                speedBps: 0,
                completedAt: Date.now(),
              }
            : item
        )
      );
    };

    window.onAndroidDownloadError = ({ downloadId, message }) => {
      setDownloads((prev) =>
        prev.map((item) =>
          item.nativeDownloadId === downloadId
            ? {
                ...item,
                status: 'failed',
                speedBps: 0,
                error: message || 'Android DownloadManager reported an error.',
              }
            : item
        )
      );
    };

    return () => {
      delete window.onAndroidDownloadProgress;
      delete window.onAndroidDownloadComplete;
      delete window.onAndroidDownloadError;
    };
  }, []);

  const runFetchDownload = useCallback(async (item: DownloadItem, resumeOffset: number) => {
    const controller = new AbortController();
    controllersRef.current.set(item.id, controller);

    const isSample = item.url.startsWith('/api/sample/');
    const endpoint = getDownloadEndpointUrl(item.url, item.filename, isSample, item.referer);
    const headers: Record<string, string> = {};
    if (resumeOffset > 0 && item.supportsRange) {
      headers.Range = `bytes=${resumeOffset}-`;
    }

    try {
      const response = await authFetch(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      if (!response.ok && response.status !== 206) {
        let errorMsg = `Download failed (HTTP ${response.status}).`;
        try {
          const json = (await response.json()) as { error?: string };
          if (json?.error) errorMsg = json.error;
        } catch {
          // Ignore non-JSON error
        }
        throw new Error(errorMsg);
      }

      const resolvedFilename = response.headers.get('X-Resolved-Filename') || item.filename;
      const mimeType = (
        response.headers.get('X-Original-Mime-Type') ||
        response.headers.get('Content-Type') ||
        item.mimeType ||
        'application/octet-stream'
      )
        .split(';')[0]
        .trim()
        .toLowerCase();
      const resolvedMeta = categorizeFromUrlOrFilename(item.url, resolvedFilename, mimeType);
      const supportsRange =
        response.headers.get('X-Supports-Range') === 'true' ||
        (response.headers.get('Accept-Ranges') || '').toLowerCase().includes('bytes') ||
        response.status === 206;

      const headerTotal = Number(response.headers.get('X-Total-Bytes') || response.headers.get('Content-Length') || '0');
      const isPartial = response.status === 206;

      // If server did not honor Range (returned 200 instead of 206), reset chunk buffer cleanly
      if (resumeOffset > 0 && !isPartial) {
        chunksRef.current.set(item.id, []);
        resumeOffset = 0;
      }

      const existingChunks = chunksRef.current.get(item.id) || [];
      let receivedBytes = resumeOffset;
      const totalBytes =
        Number.isFinite(headerTotal) && headerTotal > 0
          ? isPartial && !response.headers.get('X-Total-Bytes')
            ? resumeOffset + headerTotal
            : headerTotal
          : item.totalBytes;

      setDownloads((prev) =>
        prev.map((d) =>
          d.id === item.id
            ? {
                ...d,
                filename: resolvedFilename,
                mimeType,
                extension: resolvedMeta.extension,
                category: resolvedMeta.category,
                supportsRange,
                totalBytes,
                status: 'downloading',
                error: undefined,
              }
            : d
        )
      );

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('Browser did not provide a readable download stream.');
      }

      let windowBytes = 0;
      let windowStart = performance.now();
      let lastUiUpdate = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          existingChunks.push(value);
          chunksRef.current.set(item.id, existingChunks);
          receivedBytes += value.byteLength;
          windowBytes += value.byteLength;

          const now = performance.now();
          if (now - lastUiUpdate >= 120) {
            const elapsedSec = Math.max((now - windowStart) / 1000, 0.1);
            const speedBps = Math.round(windowBytes / elapsedSec);
            if (elapsedSec > 1.2) {
              windowBytes = 0;
              windowStart = now;
            }
            const progress = totalBytes && totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0;

            setDownloads((prev) =>
              prev.map((d) =>
                d.id === item.id
                  ? {
                      ...d,
                      downloadedBytes: receivedBytes,
                      totalBytes,
                      progress,
                      speedBps,
                    }
                  : d
              )
            );
            lastUiUpdate = now;
          }
        }
      }

      const binaryInspection = inspectDownloadedMediaBytes(existingChunks, mimeType, resolvedFilename);
      const finalMime = binaryInspection.detectedMimeType || mimeType;
      const detectedExt = binaryInspection.detectedExtension;
      let finalFilename = resolvedFilename;
      let finalExt = resolvedMeta.extension;
      if (
        detectedExt &&
        finalExt !== detectedExt &&
        !(finalExt === 'png' && detectedExt === 'apng') &&
        !(finalExt === 'apng' && detectedExt === 'png') &&
        !(finalExt === 'jpeg' && detectedExt === 'jpg')
      ) {
        const dotIdx = finalFilename.lastIndexOf('.');
        const stem = dotIdx > 0 ? finalFilename.slice(0, dotIdx) : finalFilename;
        finalFilename = `${stem}.${detectedExt}`;
        finalExt = detectedExt;
      }
      const finalMeta = categorizeFromUrlOrFilename(item.url, finalFilename, finalMime);

      const blob = new Blob(existingChunks as BlobPart[], { type: finalMime });
      const prevBlobUrl = completedBlobUrlsRef.current.get(item.id);
      if (prevBlobUrl) URL.revokeObjectURL(prevBlobUrl);
      const blobUrl = URL.createObjectURL(blob);
      completedBlobUrlsRef.current.set(item.id, blobUrl);
      chunksRef.current.delete(item.id);
      controllersRef.current.delete(item.id);

      setDownloads((prev) =>
        prev.map((d) =>
          d.id === item.id
            ? {
                ...d,
                filename: finalFilename,
                mimeType: finalMime,
                extension: finalExt || finalMeta.extension,
                category: finalMeta.category,
                status: 'completed',
                downloadedBytes: receivedBytes,
                totalBytes: totalBytes || receivedBytes,
                progress: 100,
                speedBps: 0,
                completedAt: Date.now(),
                verifiedFormat: binaryInspection.mediaFormat,
                verifiedMimeType: binaryInspection.detectedMimeType,
                verifiedIsAnimated: binaryInspection.isAnimated,
                verifiedFrameCount: binaryInspection.frameCount,
                verifiedWidth: binaryInspection.width,
                verifiedHeight: binaryInspection.height,
              }
            : d
        )
      );

      if (autoSaveRef.current) {
        triggerBrowserSave(blobUrl, finalFilename);
      }
    } catch (err) {
      controllersRef.current.delete(item.id);
      if (err instanceof DOMException && err.name === 'AbortError') {
        // Pause or cancel handled explicitly by caller
        return;
      }
      const message = err instanceof Error ? err.message : 'Network error during download.';
      setDownloads((prev) =>
        prev.map((d) =>
          d.id === item.id
            ? {
                ...d,
                status: 'failed',
                speedBps: 0,
                error: message,
              }
            : d
        )
      );
    }
  }, []);

  const startDownload = useCallback(
    (opts: StartDownloadOptions): StartDownloadOutcome => {
      const normalizedUrl = opts.url.trim();
      if (!normalizedUrl) {
        return { started: false, message: 'No download URL provided.' };
      }

      const lowerUrl = normalizedUrl.toLowerCase();
      if (lowerUrl.startsWith('blob:') || lowerUrl.startsWith('mediastream:')) {
        return {
          started: false,
          message: 'This resource uses a browser blob/MediaSource stream and cannot be downloaded directly without website support.',
        };
      }

      const cleanUrlPath = lowerUrl.split('?')[0].split('#')[0];
      if (cleanUrlPath.endsWith('.m3u8') || cleanUrlPath.endsWith('.mpd')) {
        return {
          started: false,
          message: 'Segmented HLS/DASH streams are not bypassed. Only direct MP4/WebM files or static preview posters are supported.',
        };
      }

      const existingActive = downloads.find(
        (d) =>
          d.url === normalizedUrl &&
          (d.status === 'downloading' || d.status === 'queued' || d.status === 'paused' || d.status === 'native')
      );
      if (existingActive || activeUrlsRef.current.has(normalizedUrl)) {
        return {
          started: false,
          duplicate: true,
          item: existingActive,
          message: `"${existingActive?.filename || opts.filename || 'Resource'}" is already in your active download queue.`,
        };
      }
      activeUrlsRef.current.add(normalizedUrl);

      const meta = categorizeFromUrlOrFilename(normalizedUrl, opts.filename, opts.mimeType);
      const filename = opts.filename || meta.defaultFilename;
      const mimeType = opts.mimeType || 'application/octet-stream';
      const category = opts.category || meta.category;

      // Support inline SVG XML and raster data URLs losslessly on Web (preserving <animate>, CSS, or canvas snapshots)
      if (/^data:image\/(?:svg\+xml|png|jpeg|jpg|webp|gif|apng|bmp|avif)(?:;|,)/i.test(lowerUrl) && !isAndroidNativeBridgeAvailable()) {
        try {
          const commaIdx = normalizedUrl.indexOf(',');
          if (commaIdx < 0) throw new Error('Invalid inline image payload.');
          const metaPart = normalizedUrl.slice(0, commaIdx).toLowerCase();
          const dataMime = metaPart.slice(5).split(';')[0] || 'image/png';
          const bodyPart = normalizedUrl.slice(commaIdx + 1);
          let bytes: Uint8Array;
          if (metaPart.includes(';base64')) {
            const bin = atob(bodyPart);
            bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) {
              bytes[i] = bin.charCodeAt(i);
            }
          } else {
            bytes = new TextEncoder().encode(decodeURIComponent(bodyPart));
          }

          const extFromDataMime =
            dataMime === 'image/svg+xml'
              ? 'svg'
              : dataMime === 'image/webp'
                ? 'webp'
                : dataMime === 'image/gif'
                  ? 'gif'
                  : dataMime === 'image/jpeg' || dataMime === 'image/jpg'
                    ? 'jpg'
                    : dataMime === 'image/apng'
                      ? 'apng'
                      : 'png';
          const inspection = inspectDownloadedMediaBytes([bytes], dataMime, opts.filename || `image.${extFromDataMime}`);
          const baseName = opts.filename || `image.${extFromDataMime}`;
          const safeName = baseName.toLowerCase().endsWith(`.${extFromDataMime}`)
            ? baseName
            : `${baseName.replace(/\.[^.]+$/, '')}.${extFromDataMime}`;
          const blob = new Blob([bytes as BlobPart], { type: inspection.detectedMimeType || dataMime });
          const blobUrl = URL.createObjectURL(blob);
          const dataId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          completedBlobUrlsRef.current.set(dataId, blobUrl);
          const dataItem: DownloadItem = {
            id: dataId,
            url: normalizedUrl,
            filename: safeName,
            mimeType: inspection.detectedMimeType || dataMime,
            extension: inspection.detectedExtension || extFromDataMime,
            category: 'image',
            status: 'completed',
            downloadedBytes: bytes.byteLength,
            totalBytes: bytes.byteLength,
            progress: 100,
            speedBps: 0,
            supportsRange: false,
            createdAt: Date.now(),
            completedAt: Date.now(),
            verifiedFormat: inspection.mediaFormat,
            verifiedMimeType: inspection.detectedMimeType || dataMime,
            verifiedIsAnimated: inspection.isAnimated,
            verifiedFrameCount: inspection.frameCount,
            verifiedWidth: inspection.width,
            verifiedHeight: inspection.height,
          };
          setDownloads((prev) => [dataItem, ...prev]);
          if (autoSaveRef.current) triggerBrowserSave(blobUrl, safeName);
          return {
            started: true,
            item: dataItem,
            message: `Saved "${safeName}" cleanly.`,
          };
        } catch (err) {
          return {
            started: false,
            message: err instanceof Error ? err.message : 'Unable to save inline image.',
          };
        }
      }

      // Use Android Native DownloadManager when running inside an Android WebView bridge
      if (isAndroidNativeBridgeAvailable()) {
        const bridge = getAndroidBridge()!;
        const absoluteUrl = normalizedUrl.startsWith('/') ? `${window.location.origin}${normalizedUrl}` : normalizedUrl;
        try {
          const headersJson = opts.referer ? JSON.stringify({ Referer: opts.referer }) : '';
          const nativeId =
            headersJson && typeof bridge.downloadFileWithHeaders === 'function'
              ? bridge.downloadFileWithHeaders(absoluteUrl, filename, mimeType, headersJson)
              : bridge.downloadFile(absoluteUrl, filename, mimeType);
          const nativeItem: DownloadItem = {
            id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            url: normalizedUrl,
            filename,
            mimeType,
            extension: meta.extension,
            category,
            status: 'native',
            downloadedBytes: 0,
            progress: 0,
            speedBps: 0,
            supportsRange: true,
            createdAt: Date.now(),
            viaAndroidNative: true,
            nativeDownloadId: nativeId,
            isLocalSample: normalizedUrl.startsWith('/api/sample/'),
          };
          setDownloads((prev) => [nativeItem, ...prev]);
          return {
            started: true,
            item: nativeItem,
            message: `Handed "${filename}" to Android Native DownloadManager.`,
          };
        } catch (err) {
          return {
            started: false,
            message: err instanceof Error ? err.message : 'Android native download bridge rejected the request.',
          };
        }
      }

      const newItem: DownloadItem = {
        id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        url: normalizedUrl,
        filename,
        mimeType,
        extension: meta.extension,
        category,
        status: 'queued',
        downloadedBytes: 0,
        progress: 0,
        speedBps: 0,
        supportsRange: true,
        createdAt: Date.now(),
        isLocalSample: normalizedUrl.startsWith('/api/sample/'),
        referer: opts.referer,
      };

      chunksRef.current.set(newItem.id, []);
      setDownloads((prev) => [newItem, ...prev]);
      void runFetchDownload(newItem, 0);

      return {
        started: true,
        item: newItem,
        message: `Started downloading "${filename}".`,
      };
    },
    [downloads, runFetchDownload]
  );

  const pauseDownload = useCallback((id: string) => {
    const target = downloads.find((d) => d.id === id);
    if (!target) return;

    if (target.viaAndroidNative && target.nativeDownloadId) {
      getAndroidBridge()?.pauseDownload?.(target.nativeDownloadId);
    }

    const controller = controllersRef.current.get(id);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(id);
    }

    setDownloads((prev) =>
      prev.map((d) => (d.id === id ? { ...d, status: 'paused', speedBps: 0 } : d))
    );
  }, [downloads]);

  const resumeDownload = useCallback(
    (id: string) => {
      const target = downloads.find((d) => d.id === id);
      if (!target) return;

      if (target.viaAndroidNative && target.nativeDownloadId) {
        getAndroidBridge()?.resumeDownload?.(target.nativeDownloadId);
        setDownloads((prev) => prev.map((d) => (d.id === id ? { ...d, status: 'native' } : d)));
        return;
      }

      const hasInMemoryChunks = (chunksRef.current.get(id)?.length || 0) > 0;
      const offset = target.supportsRange && hasInMemoryChunks ? target.downloadedBytes : 0;
      if (offset === 0) {
        chunksRef.current.set(id, []);
      }

      setDownloads((prev) =>
        prev.map((d) =>
          d.id === id
            ? {
                ...d,
                status: 'downloading',
                downloadedBytes: offset,
                progress: offset === 0 ? 0 : d.progress,
                error: undefined,
              }
            : d
        )
      );
      void runFetchDownload(target, offset);
    },
    [downloads, runFetchDownload]
  );

  const cancelDownload = useCallback(
    (id: string) => {
      const target = downloads.find((d) => d.id === id);
      if (!target) return;

      if (target.viaAndroidNative && target.nativeDownloadId) {
        getAndroidBridge()?.cancelDownload?.(target.nativeDownloadId);
      }

      const controller = controllersRef.current.get(id);
      if (controller) {
        controller.abort();
        controllersRef.current.delete(id);
      }
      chunksRef.current.delete(id);

      setDownloads((prev) =>
        prev.map((d) => (d.id === id ? { ...d, status: 'cancelled', speedBps: 0 } : d))
      );
    },
    [downloads]
  );

  const retryDownload = useCallback(
    (id: string) => {
      const target = downloads.find((d) => d.id === id);
      if (!target) return;

      chunksRef.current.set(id, []);
      const resetItem: DownloadItem = {
        ...target,
        status: 'queued',
        downloadedBytes: 0,
        progress: 0,
        speedBps: 0,
        error: undefined,
      };
      setDownloads((prev) => prev.map((d) => (d.id === id ? resetItem : d)));
      void runFetchDownload(resetItem, 0);
    },
    [downloads, runFetchDownload]
  );

  const openDownloadedFile = useCallback(
    (id: string): boolean => {
      const target = downloads.find((d) => d.id === id);
      if (!target) return false;

      if (target.viaAndroidNative && target.nativeDownloadId) {
        return Boolean(getAndroidBridge()?.openDownloadedFile?.(target.nativeDownloadId));
      }

      const blobUrl = completedBlobUrlsRef.current.get(id);
      if (blobUrl) {
        triggerBrowserSave(blobUrl, target.filename);
        return true;
      }
      return false;
    },
    [downloads]
  );

  const hasSessionFile = useCallback((id: string): boolean => {
    return completedBlobUrlsRef.current.has(id);
  }, []);

  const getDownloadedPreview = useCallback(
    (id: string): { blobUrl: string; item: DownloadItem } | null => {
      const target = downloads.find((d) => d.id === id);
      const blobUrl = completedBlobUrlsRef.current.get(id);
      if (!target || !blobUrl) return null;
      return { blobUrl, item: target };
    },
    [downloads]
  );

  const removeDownload = useCallback((id: string) => {
    const controller = controllersRef.current.get(id);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(id);
    }
    chunksRef.current.delete(id);
    const blobUrl = completedBlobUrlsRef.current.get(id);
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      completedBlobUrlsRef.current.delete(id);
    }
    setDownloads((prev) => prev.filter((d) => d.id !== id));
  }, []);

  const clearHistory = useCallback(() => {
    setDownloads((prev) =>
      prev.filter((d) => d.status === 'downloading' || d.status === 'queued' || d.status === 'paused' || d.status === 'native')
    );
  }, []);

  const registerExternalNativeDownload = useCallback(
    (payload: { nativeDownloadId: string; url: string; filename: string; mimeType: string }) => {
      const meta = categorizeFromUrlOrFilename(payload.url, payload.filename, payload.mimeType);
      setDownloads((prev) => {
        if (prev.some((d) => d.nativeDownloadId === payload.nativeDownloadId)) {
          return prev;
        }
        const entry: DownloadItem = {
          id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          url: payload.url,
          filename: payload.filename || meta.defaultFilename,
          mimeType: payload.mimeType || 'application/octet-stream',
          extension: meta.extension,
          category: meta.category,
          status: 'native',
          downloadedBytes: 0,
          progress: 0,
          speedBps: 0,
          supportsRange: true,
          createdAt: Date.now(),
          viaAndroidNative: true,
          nativeDownloadId: payload.nativeDownloadId,
        };
        return [entry, ...prev];
      });
    },
    []
  );

  const saveGeneratedSvgaFile = useCallback(
    (opts: {
      bytes: Uint8Array;
      filename: string;
      sourceUrl?: string;
      movie: ParsedSvgaMovie;
    }): StartDownloadOutcome => {
      const safeName = opts.filename.toLowerCase().endsWith('.svga')
        ? opts.filename
        : `${opts.filename.replace(/\.[^.]+$/, '')}.svga`;
      const mimeType = 'application/x-svga';
      const totalBytes = opts.bytes.byteLength;

      if (isAndroidNativeBridgeAvailable()) {
        const bridge = getAndroidBridge()!;
        try {
          let nativeId: string;
          if (
            typeof bridge.beginChunkedFileSave === 'function' &&
            typeof bridge.appendFileChunk === 'function' &&
            typeof bridge.finishChunkedFileSave === 'function'
          ) {
            nativeId = bridge.beginChunkedFileSave(safeName, 'application/octet-stream');
            const chunkRawSize = 192 * 1024; // Divisible by 3; produces ~256 KB base64 per Binder call
            for (let offset = 0; offset < opts.bytes.byteLength; offset += chunkRawSize) {
              const slice = opts.bytes.subarray(offset, Math.min(opts.bytes.byteLength, offset + chunkRawSize));
              const ok = bridge.appendFileChunk(nativeId, uint8ArrayToBase64(slice));
              if (!ok) {
                throw new Error('Failed to write SVGA chunk to Android storage.');
              }
            }
            const finished = bridge.finishChunkedFileSave(nativeId, 'application/octet-stream');
            if (!finished) {
              throw new Error('Failed to finalize SVGA file in Android Downloads.');
            }
          } else {
            const dataUrl = `data:${mimeType};base64,${uint8ArrayToBase64(opts.bytes)}`;
            nativeId = bridge.downloadFile(dataUrl, safeName, mimeType);
          }

          const nativeItemId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const nativeItem: DownloadItem = {
            id: nativeItemId,
            url: opts.sourceUrl || safeName,
            filename: safeName,
            mimeType,
            extension: 'svga',
            category: 'other',
            status: 'native',
            downloadedBytes: totalBytes,
            totalBytes,
            progress: 100,
            speedBps: 0,
            supportsRange: false,
            createdAt: Date.now(),
            viaAndroidNative: true,
            nativeDownloadId: nativeId,
            verifiedFormat: 'svga',
            verifiedMimeType: mimeType,
            verifiedIsAnimated: opts.movie.frameCount > 1,
            verifiedFrameCount: opts.movie.frameCount,
            verifiedWidth: opts.movie.width,
            verifiedHeight: opts.movie.height,
          };
          setDownloads((prev) => [nativeItem, ...prev]);
          void buildSvgaThumbnailDataUrl(opts.movie).then((thumb) => {
            if (!thumb) return;
            setDownloads((prev) =>
              prev.map((d) => (d.id === nativeItemId ? { ...d, thumbnailDataUrl: thumb } : d))
            );
          });
          return {
            started: true,
            item: nativeItem,
            message: `Saved "${safeName}" to Android Downloads.`,
          };
        } catch (err) {
          return {
            started: false,
            message: err instanceof Error ? err.message : 'Android native storage rejected the SVGA file.',
          };
        }
      }

      const blob = new Blob([opts.bytes as BlobPart], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      completedBlobUrlsRef.current.set(id, blobUrl);

      const entry: DownloadItem = {
        id,
        url: opts.sourceUrl || blobUrl,
        filename: safeName,
        mimeType,
        extension: 'svga',
        category: 'other',
        status: 'completed',
        downloadedBytes: totalBytes,
        totalBytes,
        progress: 100,
        speedBps: 0,
        supportsRange: false,
        createdAt: Date.now(),
        completedAt: Date.now(),
        verifiedFormat: 'svga',
        verifiedMimeType: mimeType,
        verifiedIsAnimated: opts.movie.frameCount > 1,
        verifiedFrameCount: opts.movie.frameCount,
        verifiedWidth: opts.movie.width,
        verifiedHeight: opts.movie.height,
      };
      setDownloads((prev) => [entry, ...prev]);
      void buildSvgaThumbnailDataUrl(opts.movie).then((thumb) => {
        if (!thumb) return;
        setDownloads((prev) =>
          prev.map((d) => (d.id === id ? { ...d, thumbnailDataUrl: thumb } : d))
        );
      });
      triggerBrowserSave(blobUrl, safeName);
      return {
        started: true,
        item: entry,
        message: `Downloaded "${safeName}" (${opts.movie.frameCount} frames, ${opts.movie.width}x${opts.movie.height}).`,
      };
    },
    []
  );

  return {
    downloads,
    startDownload,
    saveGeneratedSvgaFile,
    registerExternalNativeDownload,
    pauseDownload,
    resumeDownload,
    cancelDownload,
    retryDownload,
    openDownloadedFile,
    hasSessionFile,
    getDownloadedPreview,
    removeDownload,
    clearHistory,
  };
}
