export interface AndroidNativeDownloaderInterface {
  downloadFile: (url: string, filename: string, mimeType: string) => string;
  downloadFileWithHeaders?: (url: string, filename: string, mimeType: string, headersJson: string) => string;
  beginChunkedFileSave?: (filename: string, mimeType: string) => string;
  appendFileChunk?: (transferId: string, base64Chunk: string) => boolean;
  finishChunkedFileSave?: (transferId: string, mimeType: string) => boolean;
  pauseDownload?: (downloadId: string) => boolean;
  resumeDownload?: (downloadId: string) => boolean;
  cancelDownload?: (downloadId: string) => boolean;
  openDownloadedFile?: (downloadId: string) => boolean;
  getPlatformInfo?: () => string;
}

export interface AndroidNativeBrowserInterface {
  isAvailable: () => boolean;
  isOnline: () => boolean;
  openUrl: (url: string) => void;
  reload: () => void;
  goBack: () => boolean;
  goForward: () => boolean;
  clearAndHide: () => void;
  setViewportBounds: (leftCss: number, topCss: number, widthCss: number, heightCss: number, visible: boolean) => void;
  showToast: (message: string) => void;
  detectLiveDomMedia: () => void;
}

export interface AndroidBrowserStateEvent {
  url: string;
  title: string;
  loading: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  recordHistory?: boolean;
}

export interface AndroidBrowserErrorEvent {
  url: string;
  code: number;
  message: string;
}

export interface AndroidBrowserLongPressPayload {
  kind: 'image' | 'media' | 'link';
  screenX?: number;
  screenY?: number;
  url: string;
  thumbnailUrl?: string | null;
  posterUrl?: string;
  alt?: string;
  title?: string;
  text?: string;
  filename?: string;
  extension?: string;
  mimeType?: string;
  mediaKind?: 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other';
  width?: number;
  height?: number;
  sizeBytes?: number;
  isAnimated?: boolean;
  frameCount?: number;
  mediaFormat?:
    | 'animated-gif'
    | 'animated-webp'
    | 'static-webp'
    | 'apng'
    | 'video'
    | 'static-image'
    | 'svg'
    | 'unknown';
  staticPreviewOnly?: boolean;
  staticPreviewReason?: string;
  companionVideoUrl?: string;
  companionVideoMimeType?: string;
  companionVideoFilename?: string;
  linkUrl?: string;
  linkText?: string;
  isDownloadable?: boolean;
  referer?: string;
}

export interface AndroidBrowserMediaSnapshotPayload {
  pageUrl: string;
  title?: string;
  images: Array<{ url: string; alt?: string; width?: number; height?: number }>;
  svgs: Array<{ dataUrl: string; isAnimated?: boolean; width?: number; height?: number; alt?: string }>;
  videos: Array<{ url: string; posterUrl?: string; title?: string }>;
}

declare global {
  interface Window {
    AndroidDownloader?: AndroidNativeDownloaderInterface;
    AndroidBridge?: AndroidNativeDownloaderInterface;
    UniversalBrowserBridge?: AndroidNativeDownloaderInterface;
    AndroidBrowser?: AndroidNativeBrowserInterface;
    onAndroidDownloadProgress?: (payload: {
      downloadId: string;
      downloadedBytes: number;
      totalBytes?: number;
      progress: number;
    }) => void;
    onAndroidDownloadComplete?: (payload: {
      downloadId: string;
      totalBytes?: number;
    }) => void;
    onAndroidDownloadError?: (payload: {
      downloadId: string;
      message: string;
    }) => void;
    onAndroidNativeDownloadQueued?: (payload: {
      nativeDownloadId: string;
      url: string;
      filename: string;
      mimeType: string;
    }) => void;
    onAndroidBrowserState?: (payload: AndroidBrowserStateEvent) => void;
    onAndroidBrowserError?: (payload: AndroidBrowserErrorEvent) => void;
    onAndroidBrowserLongPress?: (payload: AndroidBrowserLongPressPayload) => void;
    onAndroidBrowserMediaSnapshot?: (payload: AndroidBrowserMediaSnapshotPayload) => void;
    onAndroidRequestNavigate?: (url: string) => void;
    onAndroidHardwareBack?: () => boolean;
  }
}

export function getAndroidBridge(): AndroidNativeDownloaderInterface | null {
  if (typeof window === 'undefined') return null;
  return window.AndroidDownloader || window.AndroidBridge || window.UniversalBrowserBridge || null;
}

export function isAndroidNativeBridgeAvailable(): boolean {
  const bridge = getAndroidBridge();
  return Boolean(bridge && typeof bridge.downloadFile === 'function');
}

export function getAndroidBrowserBridge(): AndroidNativeBrowserInterface | null {
  if (typeof window === 'undefined') return null;
  return window.AndroidBrowser || null;
}

export function isAndroidNativeBrowserAvailable(): boolean {
  const browser = getAndroidBrowserBridge();
  return Boolean(browser && typeof browser.openUrl === 'function');
}

export function isAndroidUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent);
}

export function getAndroidEnvironmentSummary(): {
  isAndroidDevice: boolean;
  bridgeConnected: boolean;
  nativeWebViewBrowser: boolean;
  platformInfo: string;
} {
  const bridge = getAndroidBridge();
  const bridgeConnected = Boolean(bridge && typeof bridge.downloadFile === 'function');
  const nativeWebViewBrowser = isAndroidNativeBrowserAvailable();
  let platformInfo = 'Standard Web Browser Runtime';

  if (bridgeConnected && typeof bridge?.getPlatformInfo === 'function') {
    try {
      platformInfo = bridge.getPlatformInfo() || 'Android WebView Native Bridge';
    } catch {
      platformInfo = 'Android WebView Native Bridge';
    }
  } else if (isAndroidUserAgent()) {
    platformInfo = 'Android Mobile Browser (Web Download Mode)';
  }

  return {
    isAndroidDevice: isAndroidUserAgent(),
    bridgeConnected,
    nativeWebViewBrowser,
    platformInfo,
  };
}

export const ANDROID_KOTLIN_BRIDGE_SNIPPET = `class AndroidDownloadBridge(
    private val context: Context,
    private val webView: WebView
) {
    private val downloadManager =
        context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

    @JavascriptInterface
    fun getPlatformInfo(): String = "Android \${Build.VERSION.RELEASE} Native DownloadManager"

    @JavascriptInterface
    fun downloadFile(url: String, filename: String, mimeType: String): String {
        val uri = Uri.parse(url)
        require(uri.scheme == "https" || uri.scheme == "http") { "Unsupported URL scheme" }

        val request = DownloadManager.Request(uri).apply {
            setTitle(filename)
            setDescription("Downloading via Universal Browser")
            setMimeType(mimeType)
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
            setAllowedOverMetered(true)
        }
        val id = downloadManager.enqueue(request)
        return id.toString()
    }
}`;
