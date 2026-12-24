import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  Globe,
  Home,
  Info,
  Moon,
  RotateCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  ContextMenuTarget,
  DetectedImage,
  DetectedLink,
  DetectedMedia,
  HistoryEntry,
  PageInspectionResult,
  SearchResultItem,
  SvgaConversionTarget,
  ViewMode,
  WorkspaceTab,
} from './types/browser';
import { categorizeFromUrlOrFilename, getSafeImageSrc, parseOmniboxInput } from './services/urlUtils';
import type { ParsedSvgaMovie } from './services/svgaEncoder';
import {
  getAndroidBrowserBridge,
  isAndroidNativeBrowserAvailable,
  type AndroidBrowserErrorEvent,
  type AndroidBrowserLongPressPayload,
  type AndroidBrowserMediaSnapshotPayload,
  type AndroidBrowserStateEvent,
} from './services/androidBridge';
import { useDownloadManager } from './services/downloadEngine';
import { HomeScreen } from './components/HomeScreen';
import { WebsiteViewer } from './components/WebsiteViewer';
import { DownloadManagerView } from './components/DownloadManagerView';
import { HistoryView } from './components/HistoryView';
import { SettingsView } from './components/SettingsView';
import { LongPressContextMenu } from './components/LongPressContextMenu';
import { ImagePreviewModal } from './components/ImagePreviewModal';
import { SvgaStudioView } from './components/SvgaStudioView';
import { SvgaCheckerView } from './components/SvgaCheckerView';
import { SvgaExportModal } from './components/SvgaExportModal';
import { PrivateLockScreen } from './components/PrivateLockScreen';
import {
  authFetch,
  fetchAuthStatus,
  lockPrivateApp,
  type AuthStatusState,
} from './services/privateAuth';

const SETTINGS_KEY = 'ubdm_settings_v1';
const HISTORY_KEY = 'ubdm_history_v1';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  defaultViewMode: 'embedded',
  autoSaveCompleted: true,
  searchEngine: 'built-in',
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as HistoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [authState, setAuthState] = useState<AuthStatusState>({
    configured: false,
    authenticated: false,
    isAndroidNative: false,
  });

  // Navigation stack
  const [navStack, setNavStack] = useState<string[]>(['about:home']);
  const [navIndex, setNavIndex] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('browser');
  const [omniboxValue, setOmniboxValue] = useState<string>('');

  // Website inspection state
  const [inspection, setInspection] = useState<PageInspectionResult | null>(null);
  const [pageLoading, setPageLoading] = useState<boolean>(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('embedded');
  const loadRequestIdRef = useRef<number>(0);

  // Search state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Overlays & toast
  const [contextTarget, setContextTarget] = useState<ContextMenuTarget | null>(null);
  const [contextPos, setContextPos] = useState<{ x: number; y: number } | null>(null);
  const [previewImage, setPreviewImage] = useState<DetectedImage | null>(null);
  const [previewVideo, setPreviewVideo] = useState<DetectedMedia | null>(null);
  const [svgaExportTarget, setSvgaExportTarget] = useState<SvgaConversionTarget | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'success' | 'error' } | null>(null);
  const [omniboxFaviconFailedUrl, setOmniboxFaviconFailedUrl] = useState<string | null>(null);

  // Native Android dual-WebView browser state
  const hasNativeBrowser = isAndroidNativeBrowserAvailable();
  const [nativeBrowserState, setNativeBrowserState] = useState<AndroidBrowserStateEvent | null>(null);
  const [nativeBrowserError, setNativeBrowserError] = useState<AndroidBrowserErrorEvent | null>(null);
  const [nativeMediaOverlayOpen, setNativeMediaOverlayOpen] = useState<boolean>(false);
  const [nativeViewportRect, setNativeViewportRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const longPressRefererRef = useRef<string | undefined>(undefined);

  const {
    downloads,
    startDownload,
    saveGeneratedSvgaFile,
    pauseDownload,
    resumeDownload,
    cancelDownload,
    retryDownload,
    openDownloadedFile,
    hasSessionFile,
    getDownloadedPreview,
    removeDownload,
    clearHistory: clearDownloadHistory,
    registerExternalNativeDownload,
  } = useDownloadManager(settings.autoSaveCompleted);

  const currentUrl = navStack[navIndex] || 'about:home';
  const isNativeHttpSession = hasNativeBrowser && currentUrl.startsWith('http');
  const canGoBack = isNativeHttpSession ? Boolean(nativeBrowserState?.canGoBack || navIndex > 0) : navIndex > 0;
  const canGoForward = isNativeHttpSession
    ? Boolean(nativeBrowserState?.canGoForward)
    : navIndex < navStack.length - 1;
  const shouldShowNativeViewport =
    authState.authenticated &&
    hasNativeBrowser &&
    activeTab === 'browser' &&
    currentUrl.startsWith('http') &&
    !nativeMediaOverlayOpen &&
    !nativeBrowserError &&
    !contextTarget &&
    !previewImage &&
    !previewVideo &&
    !svgaExportTarget;

  const showToast = useCallback(
    (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
      setToast({ message, tone });
      if (shouldShowNativeViewport) {
        getAndroidBrowserBridge()?.showToast(message);
      }
    },
    [shouldShowNativeViewport]
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Verify persistent private auth state once on startup
  useEffect(() => {
    let active = true;
    void fetchAuthStatus()
      .then((status) => {
        if (!active) return;
        setAuthState(status);
      })
      .catch(() => {
        if (!active) return;
        setAuthState({
          configured: true,
          authenticated: false,
          isAndroidNative: false,
        });
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Re-verify 24-hour session on tab resume and auto-lock as soon as it expires
  useEffect(() => {
    if (!authState.authenticated) return;

    const refreshStatus = () => {
      void fetchAuthStatus()
        .then((status) => {
          setAuthState(status);
        })
        .catch(() => {
          setAuthState((prev) => ({ ...prev, authenticated: false }));
        });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshStatus();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    let expiryTimer: number | undefined;
    if (authState.expiresAt && authState.expiresAt > Date.now()) {
      const remainingMs = authState.expiresAt - Date.now();
      // Clamp to safe max setTimeout delay (~24.8 days)
      expiryTimer = window.setTimeout(() => {
        refreshStatus();
      }, Math.min(remainingMs + 500, 2_147_000_000));
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer);
    };
  }, [authState.authenticated, authState.expiresAt]);

  const handleLockApp = useCallback(async () => {
    if (hasNativeBrowser) {
      getAndroidBrowserBridge()?.clearAndHide();
    }
    await lockPrivateApp();
    const refreshed = await fetchAuthStatus().catch(() => ({
      configured: true,
      authenticated: false,
      isAndroidNative: hasNativeBrowser,
    }));
    setAuthState({ ...refreshed, authenticated: false });
    showToast('App locked.', 'info');
  }, [hasNativeBrowser, showToast]);

  // Persist & apply Light / Dark / System theme
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage errors
    }

    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldBeDark = settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', shouldBeDark);
    };

    applyTheme();
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', applyTheme);
    return () => mediaQuery.removeEventListener('change', applyTheme);
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 120)));
    } catch {
      // Ignore storage errors
    }
  }, [history]);

  const recordHistory = useCallback((url: string, title: string, faviconUrl?: string) => {
    if (!url || url === 'about:home') return;
    setHistory((prev) => {
      const filtered = prev.filter((item) => !(item.url === url && Date.now() - item.visitedAt < 60_000));
      return [
        {
          id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          url,
          title: title || url,
          faviconUrl,
          visitedAt: Date.now(),
        },
        ...filtered,
      ].slice(0, 120);
    });
  }, []);

  const loadWebsite = useCallback(
    async (targetUrl: string) => {
      const requestId = (loadRequestIdRef.current += 1);
      if (targetUrl === 'about:home') {
        setInspection(null);
        setPageError(null);
        setPageLoading(false);
        return;
      }

      setInspection(null);
      setPageLoading(true);
      setPageError(null);
      setOmniboxFaviconFailedUrl(null);
      // Always start navigation on the Actual Website view unless the user explicitly configured Reader as default
      setViewMode(settings.defaultViewMode === 'reader' ? 'reader' : 'embedded');

      try {
        const res = await authFetch(`/api/inspect?url=${encodeURIComponent(targetUrl)}`);
        const data = (await res.json()) as PageInspectionResult & { error?: string };
        if (requestId !== loadRequestIdRef.current) return;
        if (!res.ok) {
          throw new Error(data.error || `Failed to inspect URL (HTTP ${res.status}).`);
        }

        setInspection(data);
        const resolvedFinalUrl = data.finalUrl || targetUrl;
        const activeEl = document.activeElement;
        const isEditingOmnibox = activeEl?.getAttribute('aria-label') === 'Website URL or search query';
        if (!isEditingOmnibox && resolvedFinalUrl) {
          setOmniboxValue(resolvedFinalUrl);
        }
        recordHistory(resolvedFinalUrl, data.title, data.faviconUrl);

        // Never silently replace the actual website with Reader & Media when a site blocks iframes.
        // Reader & Media remains an optional tab unless the user explicitly set it as their default.
        if (settings.defaultViewMode === 'reader') {
          setViewMode('reader');
        } else {
          setViewMode('embedded');
        }
      } catch (err) {
        if (requestId !== loadRequestIdRef.current) return;
        setInspection(null);
        setPageError(err instanceof Error ? err.message : 'Unable to load website.');
      } finally {
        if (requestId === loadRequestIdRef.current) {
          setPageLoading(false);
        }
      }
    },
    [recordHistory, settings.defaultViewMode]
  );

  const navigateToUrl = useCallback(
    (rawUrl: string) => {
      const parsed = parseOmniboxInput(rawUrl);
      if (parsed.kind === 'invalid') {
        showToast(parsed.error, 'error');
        return;
      }
      if (parsed.kind === 'home') {
        loadRequestIdRef.current += 1;
        setActiveTab('browser');
        setNavStack((prev) => [...prev.slice(0, navIndex + 1), 'about:home']);
        setNavIndex((i) => i + 1);
        setOmniboxValue('');
        setInspection(null);
        setPageError(null);
        setPageLoading(false);
        setNativeBrowserState(null);
        setNativeBrowserError(null);
        setNativeMediaOverlayOpen(false);
        if (hasNativeBrowser) {
          getAndroidBrowserBridge()?.clearAndHide();
        }
        return;
      }
      if (parsed.kind === 'search') {
        void runSearch(parsed.query);
        return;
      }

      const target = parsed.url;
      setActiveTab('browser');
      setOmniboxValue(target);
      setNativeBrowserError(null);
      setNativeMediaOverlayOpen(false);
      const isSameUrl = navStack[navIndex] === target;
      if (!isSameUrl) {
        setNavStack((prev) => [...prev.slice(0, navIndex + 1), target]);
        setNavIndex(navIndex + 1);
      }

      if (hasNativeBrowser) {
        setInspection(null);
        setPageError(null);
        setNativeBrowserState({
          url: target,
          title: target,
          loading: true,
          progress: 15,
          canGoBack: navIndex > 0,
          canGoForward: false,
        });
        getAndroidBrowserBridge()?.openUrl(target);
      } else {
        void loadWebsite(target);
      }
    },
    [hasNativeBrowser, loadWebsite, navIndex, navStack, showToast]
  );

  const runSearch = useCallback(
    async (query: string) => {
      const clean = query.trim();
      if (!clean) return;
      setActiveTab('browser');
      // Return to Home screen to display search results cleanly
      if (currentUrl !== 'about:home') {
        setNavStack((prev) => [...prev.slice(0, navIndex + 1), 'about:home']);
        setNavIndex((i) => i + 1);
      }
      setOmniboxValue(clean);
      setSearchQuery(clean);
      setSearchLoading(true);
      setSearchError(null);

      try {
        const res = await authFetch(`/api/search?q=${encodeURIComponent(clean)}`);
        const data = (await res.json()) as { results?: SearchResultItem[]; error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Search failed.');
        }
        setSearchResults(data.results || []);
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : 'Unable to fetch search results.');
      } finally {
        setSearchLoading(false);
      }
    },
    [currentUrl, navIndex]
  );

  const handleBack = useCallback(() => {
    if (!canGoBack) return;
    setActiveTab('browser');
    setNativeBrowserError(null);
    setNativeMediaOverlayOpen(false);
    if (isNativeHttpSession && nativeBrowserState?.canGoBack) {
      getAndroidBrowserBridge()?.goBack();
      return;
    }
    const nextIdx = Math.max(0, navIndex - 1);
    const target = navStack[nextIdx] || 'about:home';
    setNavIndex(nextIdx);
    setOmniboxValue(target === 'about:home' ? '' : target);
    if (hasNativeBrowser) {
      if (target === 'about:home') {
        getAndroidBrowserBridge()?.clearAndHide();
        setNativeBrowserState(null);
        setInspection(null);
        setPageError(null);
      } else {
        getAndroidBrowserBridge()?.openUrl(target);
      }
    } else {
      void loadWebsite(target);
    }
  }, [canGoBack, hasNativeBrowser, isNativeHttpSession, loadWebsite, nativeBrowserState?.canGoBack, navIndex, navStack]);

  const handleForward = useCallback(() => {
    if (!canGoForward) return;
    setActiveTab('browser');
    setNativeBrowserError(null);
    setNativeMediaOverlayOpen(false);
    if (isNativeHttpSession && nativeBrowserState?.canGoForward) {
      getAndroidBrowserBridge()?.goForward();
      return;
    }
    const nextIdx = Math.min(navStack.length - 1, navIndex + 1);
    const target = navStack[nextIdx];
    setNavIndex(nextIdx);
    setOmniboxValue(target === 'about:home' ? '' : target);
    if (hasNativeBrowser) {
      if (target === 'about:home') {
        getAndroidBrowserBridge()?.clearAndHide();
        setNativeBrowserState(null);
        setInspection(null);
        setPageError(null);
      } else {
        getAndroidBrowserBridge()?.openUrl(target);
      }
    } else {
      void loadWebsite(target);
    }
  }, [canGoForward, hasNativeBrowser, isNativeHttpSession, loadWebsite, nativeBrowserState?.canGoForward, navIndex, navStack]);

  const handleRefresh = useCallback(() => {
    if (activeTab !== 'browser') setActiveTab('browser');
    if (currentUrl === 'about:home') {
      if (searchQuery) void runSearch(searchQuery);
      return;
    }
    if (hasNativeBrowser) {
      setNativeBrowserError(null);
      if (nativeMediaOverlayOpen) {
        setPageLoading(true);
        getAndroidBrowserBridge()?.detectLiveDomMedia();
      } else {
        getAndroidBrowserBridge()?.reload();
      }
      return;
    }
    void loadWebsite(currentUrl);
  }, [activeTab, currentUrl, hasNativeBrowser, loadWebsite, nativeMediaOverlayOpen, runSearch, searchQuery]);

  const handleHome = useCallback(() => {
    loadRequestIdRef.current += 1;
    setActiveTab('browser');
    if (currentUrl !== 'about:home') {
      setNavStack((prev) => [...prev.slice(0, navIndex + 1), 'about:home']);
      setNavIndex((i) => i + 1);
    }
    setOmniboxValue('');
    setInspection(null);
    setPageError(null);
    setPageLoading(false);
    setNativeBrowserState(null);
    setNativeBrowserError(null);
    setNativeMediaOverlayOpen(false);
    if (hasNativeBrowser) {
      getAndroidBrowserBridge()?.clearAndHide();
    }
  }, [currentUrl, hasNativeBrowser, navIndex]);

  const handleOmniboxSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseOmniboxInput(omniboxValue);
    if (parsed.kind === 'invalid') {
      showToast(parsed.error, 'error');
      return;
    }
    if (parsed.kind === 'home') {
      handleHome();
      return;
    }
    if (parsed.kind === 'search') {
      void runSearch(parsed.query);
      return;
    }
    navigateToUrl(parsed.url);
  };

  const handleCopyUrl = useCallback(
    async (url: string, label = 'Link copied') => {
      const absolute = url.startsWith('/') ? `${window.location.origin}${url}` : url;
      try {
        await navigator.clipboard.writeText(absolute);
        showToast(label, 'success');
      } catch {
        showToast('Clipboard access unavailable', 'error');
      }
    },
    [showToast]
  );

  const triggerDownloadWithToast = useCallback(
    (
      url: string,
      filename?: string,
      mimeType?: string,
      category?: DetectedMedia['kind'],
      refererOverride?: string
    ) => {
      const effectiveReferer =
        refererOverride ||
        longPressRefererRef.current ||
        (currentUrl.startsWith('http') ? nativeBrowserState?.url || currentUrl : undefined);
      const outcome = startDownload({
        url,
        filename,
        mimeType,
        category,
        referer: effectiveReferer,
      });
      if (outcome.duplicate) {
        showToast(outcome.message || 'Already in download queue.', 'info');
      } else if (outcome.started) {
        showToast(outcome.message || 'Download started.', 'success');
      } else {
        showToast(outcome.message || 'Could not start download.', 'error');
      }
    },
    [currentUrl, nativeBrowserState?.url, showToast, startDownload]
  );

  // Sync native Android browserWebView visibility & exact viewport slot bounds
  useEffect(() => {
    if (!hasNativeBrowser) return;
    const bridge = getAndroidBrowserBridge();
    if (!bridge) return;
    if (!shouldShowNativeViewport || !nativeViewportRect) {
      bridge.setViewportBounds(0, 0, 0, 0, false);
      return;
    }
    bridge.setViewportBounds(
      nativeViewportRect.left,
      nativeViewportRect.top,
      nativeViewportRect.width,
      nativeViewportRect.height,
      true
    );
  }, [hasNativeBrowser, nativeViewportRect, shouldShowNativeViewport]);

  // Register Android native dual-WebView callbacks
  useEffect(() => {
    if (!hasNativeBrowser) return;

    window.onAndroidBrowserState = (payload: AndroidBrowserStateEvent) => {
      setNativeBrowserError(null);
      setNativeBrowserState(payload);
      if (payload.url && payload.url !== 'about:blank') {
        const activeEl = document.activeElement;
        const isEditingOmnibox = activeEl?.getAttribute('aria-label') === 'Website URL or search query';
        if (!isEditingOmnibox) {
          setOmniboxValue(payload.url);
        }
        if (payload.recordHistory) {
          recordHistory(payload.url, payload.title || payload.url);
        }
      }
    };

    window.onAndroidBrowserError = (payload: AndroidBrowserErrorEvent) => {
      setNativeBrowserError(payload);
      setNativeBrowserState((prev) =>
        prev
          ? { ...prev, loading: false, progress: 100 }
          : {
              url: payload.url,
              title: payload.url,
              loading: false,
              progress: 100,
              canGoBack: false,
              canGoForward: false,
            }
      );
    };

    window.onAndroidRequestNavigate = (url: string) => {
      navigateToUrl(url);
    };

    window.onAndroidNativeDownloadQueued = (payload) => {
      registerExternalNativeDownload(payload);
      showToast(`Downloading ${payload.filename}`, 'success');
    };

    window.onAndroidBrowserLongPress = (payload: AndroidBrowserLongPressPayload) => {
      longPressRefererRef.current = payload.referer;
      const x = typeof payload.screenX === 'number' && payload.screenX > 0 ? payload.screenX : window.innerWidth / 2;
      const y = typeof payload.screenY === 'number' && payload.screenY > 0 ? payload.screenY : window.innerHeight / 2;

      const mimeForExt = (ext: string, fallback: string) => {
        const e = ext.toLowerCase();
        if (e === 'webp') return 'image/webp';
        if (e === 'gif') return 'image/gif';
        if (e === 'apng') return 'image/apng';
        if (e === 'png') return 'image/png';
        if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
        if (e === 'svg') return 'image/svg+xml';
        if (e === 'svga') return 'application/x-svga';
        if (e === 'mp4') return 'video/mp4';
        if (e === 'webm') return 'video/webm';
        return fallback;
      };

      if (payload.kind === 'image') {
        const inferred = categorizeFromUrlOrFilename(payload.url, payload.filename, payload.mimeType);
        const ext = payload.extension || inferred.extension;
        const image: DetectedImage = {
          id: `native_img_${Date.now()}`,
          url: payload.url,
          alt: payload.alt || payload.filename || 'Image',
          width: payload.width || undefined,
          height: payload.height || undefined,
          mimeType: payload.mimeType || mimeForExt(ext, 'image/webp'),
          extension: ext,
          sourceTag: 'img',
          filename: payload.filename || inferred.defaultFilename,
          sizeBytes: payload.sizeBytes || undefined,
          isAnimated: Boolean(payload.isAnimated),
          frameCount: payload.frameCount || undefined,
          mediaFormat: payload.mediaFormat,
          thumbnailUrl: payload.thumbnailUrl || undefined,
          companionVideoUrl: payload.companionVideoUrl || undefined,
          companionVideoMimeType: payload.companionVideoMimeType || undefined,
          companionVideoFilename: payload.companionVideoFilename || undefined,
          staticPreviewOnly: payload.staticPreviewOnly,
          staticPreviewReason: payload.staticPreviewReason,
        };
        setContextTarget({ kind: 'image', image });
        setContextPos({ x, y });
        return;
      }

      if (payload.kind === 'media') {
        const inferred = categorizeFromUrlOrFilename(payload.url, payload.filename, payload.mimeType);
        const ext = payload.extension || inferred.extension;
        const media: DetectedMedia = {
          id: `native_media_${Date.now()}`,
          url: payload.url,
          title: payload.title || payload.filename || 'Media',
          kind: payload.mediaKind || inferred.category,
          mimeType: payload.mimeType || mimeForExt(ext, 'application/octet-stream'),
          extension: ext,
          sizeBytes: payload.sizeBytes || undefined,
          filename: payload.filename || inferred.defaultFilename,
          posterUrl: payload.posterUrl || undefined,
          isAnimated: payload.isAnimated,
          frameCount: payload.frameCount || undefined,
          mediaFormat: payload.mediaFormat,
          staticPreviewOnly: payload.staticPreviewOnly,
          staticPreviewReason: payload.staticPreviewReason,
        };
        setContextTarget({ kind: 'media', media });
        setContextPos({ x, y });
        return;
      }

      if (payload.kind === 'link') {
        setContextTarget({
          kind: 'link',
          link: {
            id: `native_link_${Date.now()}`,
            url: payload.url,
            text: payload.text || payload.url,
            isDownloadable: Boolean(payload.isDownloadable),
            extension: payload.extension || undefined,
          },
        });
        setContextPos({ x, y });
      }
    };

    window.onAndroidBrowserMediaSnapshot = (snapshot: AndroidBrowserMediaSnapshotPayload) => {
      const mimeForExt = (ext: string, fallback: string) => {
        const e = ext.toLowerCase();
        if (e === 'webp') return 'image/webp';
        if (e === 'gif') return 'image/gif';
        if (e === 'apng') return 'image/apng';
        if (e === 'png') return 'image/png';
        if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
        if (e === 'svg') return 'image/svg+xml';
        if (e === 'mp4') return 'video/mp4';
        if (e === 'webm') return 'video/webm';
        return fallback;
      };

      const imgs: DetectedImage[] = [];
      snapshot.svgs.forEach((svg, idx) => {
        imgs.push({
          id: `dom_svg_${idx}_${Date.now()}`,
          url: svg.dataUrl,
          alt: svg.alt || `Vector Graphic ${idx + 1}`,
          width: svg.width || undefined,
          height: svg.height || undefined,
          mimeType: 'image/svg+xml',
          extension: 'svg',
          sourceTag: 'img',
          filename: `${(svg.alt || `vector-${idx + 1}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `vector-${idx + 1}`}.svg`,
          isAnimated: Boolean(svg.isAnimated),
          mediaFormat: 'svg',
        });
      });

      snapshot.images.forEach((im, idx) => {
        const meta = categorizeFromUrlOrFilename(im.url);
        const likelyAnim = meta.extension === 'gif' || meta.extension === 'apng' || im.url.includes('_card.');
        imgs.push({
          id: `dom_img_${idx}_${Date.now()}`,
          url: im.url,
          alt: im.alt || meta.defaultFilename,
          width: im.width || undefined,
          height: im.height || undefined,
          mimeType: mimeForExt(meta.extension, 'image/png'),
          extension: meta.extension,
          sourceTag: 'img',
          filename: meta.defaultFilename,
          isAnimated: likelyAnim,
          mediaFormat:
            meta.extension === 'gif'
              ? 'animated-gif'
              : meta.extension === 'webp'
                ? likelyAnim
                  ? 'animated-webp'
                  : 'static-webp'
                : meta.extension === 'svg'
                  ? 'svg'
                  : 'static-image',
        });
      });

      const mediaFiles: DetectedMedia[] = snapshot.videos.map((v, idx) => {
        const src = v.url || v.posterUrl || '';
        const lower = src.toLowerCase();
        const restricted = !v.url || lower.startsWith('blob:') || lower.includes('.m3u8') || lower.includes('.mpd');
        const meta = categorizeFromUrlOrFilename(restricted ? v.posterUrl || src : v.url);
        return {
          id: `dom_vid_${idx}_${Date.now()}`,
          url: restricted && v.posterUrl ? v.posterUrl : v.url,
          title: v.title || meta.defaultFilename,
          kind: 'video',
          mimeType: restricted ? 'image/jpeg' : mimeForExt(meta.extension, 'video/mp4'),
          extension: restricted ? 'jpg' : meta.extension,
          filename: meta.defaultFilename,
          posterUrl: v.posterUrl,
          isAnimated: !restricted,
          mediaFormat: restricted ? 'static-image' : 'video',
          staticPreviewOnly: restricted,
          staticPreviewReason: restricted
            ? 'Website uses blob/segmented streaming. Only the static poster image can be saved directly.'
            : undefined,
        };
      });

      setInspection({
        requestedUrl: snapshot.pageUrl,
        finalUrl: snapshot.pageUrl,
        statusCode: 200,
        contentType: 'text/html',
        embeddable: true,
        title: snapshot.title || snapshot.pageUrl,
        description: 'Live page media inspected directly from rendered browser DOM.',
        isDirectFile: false,
        readerBlocks: [],
        images: imgs,
        mediaFiles,
        links: [],
        fetchedAt: Date.now(),
      });
      setViewMode('media');
      setPageError(null);
      setPageLoading(false);
    };

    window.onAndroidHardwareBack = () => {
      if (svgaExportTarget) {
        setSvgaExportTarget(null);
        return true;
      }
      if (previewImage || previewVideo) {
        setPreviewImage(null);
        setPreviewVideo(null);
        return true;
      }
      if (contextTarget) {
        setContextTarget(null);
        setContextPos(null);
        longPressRefererRef.current = undefined;
        return true;
      }
      if (nativeMediaOverlayOpen) {
        setNativeMediaOverlayOpen(false);
        return true;
      }
      if (activeTab !== 'browser') {
        setActiveTab('browser');
        return true;
      }
      if (currentUrl !== 'about:home') {
        handleHome();
        return true;
      }
      return false;
    };

    return () => {
      window.onAndroidBrowserState = undefined;
      window.onAndroidBrowserError = undefined;
      window.onAndroidRequestNavigate = undefined;
      window.onAndroidNativeDownloadQueued = undefined;
      window.onAndroidBrowserLongPress = undefined;
      window.onAndroidBrowserMediaSnapshot = undefined;
      window.onAndroidHardwareBack = undefined;
    };
  }, [
    activeTab,
    contextTarget,
    currentUrl,
    handleHome,
    hasNativeBrowser,
    navigateToUrl,
    nativeMediaOverlayOpen,
    previewImage,
    previewVideo,
    recordHistory,
    registerExternalNativeDownload,
    showToast,
    svgaExportTarget,
  ]);

  const openSvgaExport = useCallback(
    (target: SvgaConversionTarget) => {
      setSvgaExportTarget({
        ...target,
        referer:
          target.referer ||
          longPressRefererRef.current ||
          (currentUrl.startsWith('http') ? nativeBrowserState?.url || currentUrl : undefined),
      });
    },
    [currentUrl, nativeBrowserState?.url]
  );

  const handleSaveSvgaWithToast = useCallback(
    (opts: {
      bytes: Uint8Array;
      filename: string;
      sourceUrl?: string;
      movie: ParsedSvgaMovie;
    }) => {
      const res = saveGeneratedSvgaFile(opts);
      if (res.message) {
        showToast(res.message, res.started ? 'success' : 'error');
      }
      return res;
    },
    [saveGeneratedSvgaFile, showToast]
  );

  const handleDownloadImage = useCallback(
    (img: DetectedImage) => {
      triggerDownloadWithToast(img.url, img.filename, img.mimeType, 'image');
    },
    [triggerDownloadWithToast]
  );

  const handleDownloadMedia = useCallback(
    (media: DetectedMedia) => {
      triggerDownloadWithToast(media.url, media.filename, media.mimeType, media.kind);
    },
    [triggerDownloadWithToast]
  );

  const handleDownloadLinkFile = useCallback(
    (link: DetectedLink) => {
      triggerDownloadWithToast(link.url);
    },
    [triggerDownloadWithToast]
  );

  const handlePreviewDownloaded = useCallback(
    (id: string) => {
      const preview = getDownloadedPreview(id);
      if (!preview) {
        const entry = downloads.find((d) => d.id === id);
        showToast(
          entry?.viaAndroidNative
            ? 'File is managed by Android Native DownloadManager. Tap Save / Open to view it.'
            : 'Downloaded file preview buffer expired. Tap Re-download to inspect & preview again.',
          'info'
        );
        return;
      }
      const { blobUrl, item } = preview;
      if (item.category === 'video' || item.verifiedFormat === 'video') {
        setPreviewImage(null);
        setPreviewVideo({
          id: item.id,
          url: blobUrl,
          title: item.filename,
          kind: 'video',
          mimeType: item.verifiedMimeType || item.mimeType,
          extension: item.extension,
          sizeBytes: item.downloadedBytes,
          filename: item.filename,
          isAnimated: true,
          frameCount: item.verifiedFrameCount,
          mediaFormat: item.verifiedFormat || 'video',
        });
      } else {
        setPreviewVideo(null);
        setPreviewImage({
          id: item.id,
          url: blobUrl,
          alt: `${item.filename} (Downloaded File Preview)`,
          width: item.verifiedWidth,
          height: item.verifiedHeight,
          mimeType: item.verifiedMimeType || item.mimeType,
          extension: item.extension,
          sourceTag: 'img',
          filename: item.filename,
          sizeBytes: item.downloadedBytes,
          isAnimated: item.verifiedIsAnimated,
          frameCount: item.verifiedFrameCount,
          mediaFormat: item.verifiedFormat,
        });
      }
    },
    [downloads, getDownloadedPreview, showToast]
  );

  const toggleQuickTheme = () => {
    const isDark = document.documentElement.classList.contains('dark');
    setSettings((prev) => ({ ...prev, theme: isDark ? 'light' : 'dark' }));
  };

  const activeDownloadCount = downloads.filter((d) =>
    ['downloading', 'queued', 'paused', 'native'].includes(d.status)
  ).length;

  if (authLoading) {
    return (
      <div className="min-h-dvh w-full bg-slate-950 text-slate-200 flex flex-col items-center justify-center gap-3 p-6">
        <img
          src="/assets/aistudio/file_0000000034fc8208ae44a8d8764b1d87_2e94becc.png"
          alt="Live Digital BD"
          className="w-14 h-14 rounded-2xl object-contain bg-white border border-slate-700 p-1"
        />
        <p className="text-xs text-slate-400">Checking secure session...</p>
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <PrivateLockScreen
        onUnlocked={() => {
          void fetchAuthStatus()
            .then((status) => setAuthState(status))
            .catch(() =>
              setAuthState((prev) => ({
                ...prev,
                configured: true,
                authenticated: true,
                expiresAt: Date.now() + 24 * 60 * 60 * 1000,
              }))
            );
        }}
      />
    );
  }

  return (
    <div className="h-dvh flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* Top Browser Chrome (Compact <= 56px on mobile) */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 sm:px-4 py-1.5 sm:py-2 flex items-center gap-2 sm:gap-2.5 shrink-0 z-30">
        {/* Live Digital BD Brand Mark */}
        <button
          type="button"
          onClick={handleHome}
          aria-label="Live Digital BD Home"
          className="min-h-[38px] flex items-center gap-2 pr-1 rounded-xl hover:opacity-90 transition-opacity shrink-0"
        >
          <img
            src="/assets/aistudio/file_0000000034fc8208ae44a8d8764b1d87_2e94becc.png"
            alt="Live Digital BD"
            className="w-8 h-8 rounded-lg object-contain bg-white border border-slate-200 dark:border-slate-700 shrink-0"
          />
          <span className="hidden lg:inline text-xs font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            Live Digital BD
          </span>
        </button>

        {/* Desktop Navigation Controls */}
        <div className="hidden md:flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleBack}
            disabled={!canGoBack}
            aria-label="Back"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleForward}
            disabled={!canGoForward}
            aria-label="Forward"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            aria-label="Refresh"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <RotateCw className={`w-4 h-4 ${pageLoading || nativeBrowserState?.loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleHome}
            aria-label="Home"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Home className="w-4 h-4" />
          </button>
        </div>

        {/* Omnibox URL & Search Input */}
        <form onSubmit={handleOmniboxSubmit} className="flex-1 flex items-center gap-1.5 min-w-0">
          <div className="flex-1 flex items-center gap-2 min-h-[40px] sm:min-h-[42px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-transparent focus-within:border-blue-500 focus-within:bg-white dark:focus-within:bg-slate-950 transition-colors min-w-0">
            {currentUrl !== 'about:home' &&
            inspection?.faviconUrl &&
            omniboxFaviconFailedUrl !== inspection.faviconUrl ? (
              <img
                key={inspection.faviconUrl}
                src={getSafeImageSrc(inspection.faviconUrl)}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setOmniboxFaviconFailedUrl(inspection.faviconUrl || null)}
                className="w-4 h-4 rounded-sm object-contain shrink-0"
              />
            ) : (
              <Globe className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            <input
              type="text"
              value={omniboxValue}
              onChange={(e) => setOmniboxValue(e.target.value)}
              placeholder="Enter URL or search..."
              aria-label="Website URL or search query"
              className="w-full bg-transparent text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none min-w-0"
            />
            {omniboxValue && (
              <button
                type="button"
                onClick={() => setOmniboxValue('')}
                aria-label="Clear address bar"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              const parsed = parseOmniboxInput(omniboxValue);
              if (parsed.kind === 'invalid') {
                showToast(parsed.error, 'error');
              } else if (parsed.kind === 'home') {
                handleHome();
              } else if (parsed.kind === 'url') {
                navigateToUrl(parsed.url);
              } else {
                void runSearch(parsed.query);
              }
            }}
            aria-label="Search query"
            className="hidden sm:inline-flex min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Search</span>
          </button>

          <button
            type="submit"
            className="min-h-[40px] px-3.5 sm:px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white shrink-0 transition-colors whitespace-nowrap"
          >
            Go
          </button>

          <button
            type="button"
            onClick={handleRefresh}
            aria-label="Refresh page"
            className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 shrink-0"
          >
            <RotateCw className={`w-4 h-4 ${pageLoading || nativeBrowserState?.loading ? 'animate-spin' : ''}`} />
          </button>
        </form>

        {/* Desktop Workspace Switcher */}
        <nav className="hidden md:flex items-center gap-1 shrink-0" aria-label="Workspace sections">
          <button
            type="button"
            onClick={() => setActiveTab('browser')}
            aria-label="Browser"
            className={`min-h-[40px] px-2.5 lg:px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeTab === 'browser'
                ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Globe className="w-4 h-4 shrink-0" />
            <span className="hidden lg:inline">Browser</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('svga')}
            aria-label="SVGA Studio"
            className={`min-h-[40px] px-2.5 lg:px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeTab === 'svga'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span className="hidden xl:inline">SVGA Studio</span>
            <span className="xl:hidden">Studio</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('svga-check')}
            aria-label="SVGA Checker"
            className={`min-h-[40px] px-2.5 lg:px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeTab === 'svga-check'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <FileCheck2 className="w-4 h-4 shrink-0" />
            <span className="hidden xl:inline">SVGA Checker</span>
            <span className="xl:hidden">Check</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('downloads')}
            aria-label="Downloads"
            className={`min-h-[40px] px-2.5 lg:px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeTab === 'downloads'
                ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Download className="w-4 h-4 shrink-0" />
            <span className="hidden lg:inline">Downloads{activeDownloadCount > 0 ? ` (${activeDownloadCount})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeTab === 'history'
                ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>History</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            aria-label="Settings"
            className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors ${
              activeTab === 'settings'
                ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleQuickTheme}
            aria-label="Toggle color theme"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Sun className="w-4 h-4 hidden dark:block" />
            <Moon className="w-4 h-4 block dark:hidden" />
          </button>
        </nav>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto pb-16 md:pb-0">
        {activeTab === 'browser' && currentUrl === 'about:home' && (
          <HomeScreen
            onNavigateUrl={navigateToUrl}
            onSearchQuery={runSearch}
            searchQuery={searchQuery}
            searchResults={searchResults}
            searchLoading={searchLoading}
            searchError={searchError}
            recentHistory={history}
            downloads={downloads}
            onOpenDownloadsTab={() => setActiveTab('downloads')}
            onOpenHistoryTab={() => setActiveTab('history')}
            onOpenSvgaStudioTab={() => setActiveTab('svga')}
            onOpenSvgaCheckerTab={() => setActiveTab('svga-check')}
          />
        )}

        {activeTab === 'browser' && currentUrl !== 'about:home' && (
          <WebsiteViewer
            currentUrl={currentUrl}
            inspection={inspection}
            loading={pageLoading}
            error={pageError}
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            onRetry={handleRefresh}
            onNavigateUrl={navigateToUrl}
            onDownloadImage={handleDownloadImage}
            onDownloadMedia={handleDownloadMedia}
            onDownloadDirectFile={(url, filename, mime) => triggerDownloadWithToast(url, filename, mime)}
            onDownloadAsSvga={openSvgaExport}
            onPreviewImage={(img) => {
              setPreviewVideo(null);
              setPreviewImage(img);
            }}
            onPreviewVideo={(media) => {
              setPreviewImage(null);
              setPreviewVideo(media);
            }}
            onCopyUrl={handleCopyUrl}
            onOpenContextMenu={(target, x, y) => {
              setContextTarget(target);
              setContextPos({ x, y });
            }}
            nativeBrowserMode={isNativeHttpSession}
            nativeBrowserTitle={nativeBrowserState?.title}
            nativeBrowserUrl={nativeBrowserState?.url || currentUrl}
            nativeBrowserLoading={Boolean(nativeBrowserState?.loading)}
            nativeBrowserProgress={nativeBrowserState?.progress || 0}
            nativeBrowserError={nativeBrowserError}
            nativeMediaOverlayOpen={nativeMediaOverlayOpen}
            onToggleNativeMediaOverlay={(open) => {
              setNativeMediaOverlayOpen(open);
              if (open) {
                setPageLoading(true);
                getAndroidBrowserBridge()?.detectLiveDomMedia();
              }
            }}
            onViewportRectChange={setNativeViewportRect}
          />
        )}

        {activeTab === 'svga' && <SvgaStudioView onSaveSvga={handleSaveSvgaWithToast} />}

        {activeTab === 'svga-check' && (
          <SvgaCheckerView onDownloadCheckedSvga={handleSaveSvgaWithToast} />
        )}

        {activeTab === 'downloads' && (
          <DownloadManagerView
            downloads={downloads}
            onStartDirectDownload={(url, filename) => triggerDownloadWithToast(url, filename)}
            onPause={pauseDownload}
            onResume={resumeDownload}
            onCancel={cancelDownload}
            onRetry={retryDownload}
            onOpenFile={(id) => {
              const ok = openDownloadedFile(id);
              if (!ok) {
                showToast('Session file handle expired. Click Re-download to save again.', 'info');
              }
              return ok;
            }}
            onPreviewDownloaded={handlePreviewDownloaded}
            hasSessionFile={hasSessionFile}
            onRemove={removeDownload}
            onClearHistory={clearDownloadHistory}
            onCopyUrl={handleCopyUrl}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            history={history}
            onNavigateUrl={navigateToUrl}
            onDeleteEntry={(id) => setHistory((prev) => prev.filter((item) => item.id !== id))}
            onClearHistory={() => {
              setHistory([]);
              showToast('Browsing history cleared', 'info');
            }}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
            onLockApp={() => {
              void handleLockApp();
            }}
          />
        )}
      </main>

      {/* Mobile Bottom Thumb Navigation Bar (52px height to stay within 15% sticky cap) */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-[54px] pb-safe bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-7 items-center"
        aria-label="Mobile navigation"
      >
        <button
          type="button"
          onClick={handleBack}
          disabled={!canGoBack}
          aria-label="Back"
          className="h-full flex items-center justify-center text-slate-700 dark:text-slate-200 disabled:opacity-35"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('svga')}
          aria-label="SVGA Studio"
          className={`h-full flex items-center justify-center ${
            activeTab === 'svga' ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Sparkles className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('svga-check')}
          aria-label="SVGA Checker"
          className={`h-full flex items-center justify-center ${
            activeTab === 'svga-check' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <FileCheck2 className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={handleHome}
          aria-label="Home"
          className={`h-full flex items-center justify-center ${
            activeTab === 'browser' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Home className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('downloads')}
          aria-label="Downloads"
          className={`h-full flex flex-col items-center justify-center relative ${
            activeTab === 'downloads' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Download className="w-5 h-5" />
          {activeDownloadCount > 0 && (
            <span className="text-[10px] font-mono leading-none mt-0.5 tabular-nums">{activeDownloadCount}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          aria-label="History"
          className={`h-full flex items-center justify-center ${
            activeTab === 'history' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Clock className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          aria-label="Settings"
          className={`h-full flex items-center justify-center ${
            activeTab === 'settings' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Settings className="w-5 h-5" />
        </button>
      </nav>

      {/* Long-Press Context Menu */}
      <LongPressContextMenu
        target={contextTarget}
        position={contextPos}
        onClose={() => {
          setContextTarget(null);
          setContextPos(null);
          longPressRefererRef.current = undefined;
        }}
        onDownloadImage={handleDownloadImage}
        onDownloadDirectFile={(url, filename, mime) => triggerDownloadWithToast(url, filename, mime)}
        onDownloadAsSvga={openSvgaExport}
        onPreviewImage={(img) => {
          setPreviewVideo(null);
          setPreviewImage(img);
        }}
        onPreviewVideo={(media) => {
          setPreviewImage(null);
          setPreviewVideo(media);
        }}
        onCopyUrl={handleCopyUrl}
        onOpenLink={navigateToUrl}
        onDownloadMedia={handleDownloadMedia}
        onDownloadLinkFile={handleDownloadLinkFile}
      />

      {/* Full Image & Video Preview Modal */}
      <ImagePreviewModal
        image={previewImage}
        video={previewVideo}
        onClose={() => {
          setPreviewImage(null);
          setPreviewVideo(null);
        }}
        onDownload={handleDownloadImage}
        onDownloadDirectFile={(url, filename, mime) => triggerDownloadWithToast(url, filename, mime)}
        onDownloadAsSvga={openSvgaExport}
        onCopyUrl={handleCopyUrl}
      />

      {/* Dual Download System: Convert & Export as Genuine SVGA 2.0 */}
      <SvgaExportModal
        target={svgaExportTarget}
        onClose={() => setSvgaExportTarget(null)}
        onSaveSvga={handleSaveSvgaWithToast}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-16 md:bottom-5 right-4 z-50 max-w-sm rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-lg px-4 py-3 flex items-center gap-2.5 text-xs font-medium"
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-blue-400 shrink-0" />
          )}
          <span className="flex-1">{toast.message}</span>
        </div>
      )}
    </div>
  );
}
