export type ViewMode = 'embedded' | 'reader' | 'media';

export type WorkspaceTab = 'browser' | 'svga' | 'svga-check' | 'downloads' | 'history' | 'settings';

export type FileCategory = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other';

export type MediaFormat =
  | 'animated-gif'
  | 'animated-webp'
  | 'static-webp'
  | 'apng'
  | 'svga'
  | 'video'
  | 'static-image'
  | 'svg'
  | 'unknown';

export interface SvgaConversionTarget {
  url: string;
  filename: string;
  mimeType?: string;
  posterUrl?: string;
  companionVideoUrl?: string;
  companionVideoMimeType?: string;
  isAnimated?: boolean;
  referer?: string;
}

export interface DetectedImage {
  id: string;
  url: string;
  alt: string;
  width?: number;
  height?: number;
  mimeType?: string;
  extension: string;
  sourceTag: 'img' | 'picture' | 'og:image' | 'icon' | 'video-poster';
  filename: string;
  sizeBytes?: number;
  isAnimated?: boolean;
  frameCount?: number;
  mediaFormat?: MediaFormat;
  thumbnailUrl?: string;
  companionVideoUrl?: string;
  companionVideoMimeType?: string;
  companionVideoFilename?: string;
  staticPreviewOnly?: boolean;
  staticPreviewReason?: string;
}

export interface DetectedMedia {
  id: string;
  url: string;
  title: string;
  kind: FileCategory;
  mimeType?: string;
  extension: string;
  sizeBytes?: number;
  filename: string;
  posterUrl?: string;
  isAnimated?: boolean;
  frameCount?: number;
  mediaFormat?: MediaFormat;
  staticPreviewOnly?: boolean;
  staticPreviewReason?: string;
}

export interface DetectedLink {
  id: string;
  url: string;
  text: string;
  isDownloadable: boolean;
  extension?: string;
}

export interface ReaderBlock {
  type: 'heading' | 'paragraph' | 'list' | 'quote';
  level?: number;
  text?: string;
  items?: string[];
}

export interface DirectFileInfo {
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  supportsRange: boolean;
  extension: string;
  category: FileCategory;
  isAnimated?: boolean;
  frameCount?: number;
  mediaFormat?: MediaFormat;
  width?: number;
  height?: number;
}

export interface ProductIsolationInfo {
  isProductPage: boolean;
  identified: boolean;
  productTitle?: string;
  excludedNoiseCount: number;
  reason?: string;
}

export interface PageInspectionResult {
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  embeddable: boolean;
  embedBlockedReason?: string;
  accessRestricted?: boolean;
  accessRestrictionReason?: string;
  title: string;
  description: string;
  faviconUrl?: string;
  isDirectFile: boolean;
  directFileInfo?: DirectFileInfo;
  productIsolation?: ProductIsolationInfo;
  readerBlocks: ReaderBlock[];
  images: DetectedImage[];
  mediaFiles: DetectedMedia[];
  links: DetectedLink[];
  fetchedAt: number;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'native';

export interface DownloadItem {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
  extension: string;
  category: FileCategory;
  status: DownloadStatus;
  downloadedBytes: number;
  totalBytes?: number;
  progress: number;
  speedBps: number;
  supportsRange: boolean;
  error?: string;
  createdAt: number;
  completedAt?: number;
  viaAndroidNative?: boolean;
  nativeDownloadId?: string;
  isLocalSample?: boolean;
  verifiedFormat?: MediaFormat;
  verifiedMimeType?: string;
  verifiedIsAnimated?: boolean;
  verifiedFrameCount?: number;
  verifiedWidth?: number;
  verifiedHeight?: number;
  thumbnailDataUrl?: string;
  referer?: string;
}

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  faviconUrl?: string;
  visitedAt: number;
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  defaultViewMode: 'auto' | 'reader' | 'embedded';
  autoSaveCompleted: boolean;
  searchEngine: 'built-in' | 'duckduckgo' | 'google';
}

export type ContextMenuTarget =
  | { kind: 'image'; image: DetectedImage }
  | { kind: 'link'; link: DetectedLink }
  | { kind: 'media'; media: DetectedMedia };

export interface BookmarkItem {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  category: string;
  isSample?: boolean;
}
