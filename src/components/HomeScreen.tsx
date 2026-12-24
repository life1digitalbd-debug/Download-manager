import React, { useState } from 'react';
import {
  ArrowRight,
  Clock,
  Download,
  ExternalLink,
  FileCheck2,
  Globe,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { BookmarkItem, DownloadItem, HistoryEntry, SearchResultItem } from '../types/browser';
import { formatBytes, getDisplayHost, parseOmniboxInput } from '../services/urlUtils';

const QUICK_BOOKMARKS: BookmarkItem[] = [
  {
    id: 'bm_svgahub',
    title: 'SVGAHub',
    subtitle: 'Interactive animated frame & gift assets preview site',
    url: 'https://svgahub.com',
    category: 'Design Assets',
  },
  {
    id: 'bm_wiki',
    title: 'Wikipedia',
    subtitle: 'Open encyclopedia articles and public imagery',
    url: 'https://en.wikipedia.org/wiki/Main_Page',
    category: 'Encyclopedia',
  },
  {
    id: 'bm_commons',
    title: 'Wikimedia Commons',
    subtitle: 'Publicly licensed photography, GIF, SVG, and video files',
    url: 'https://commons.wikimedia.org/wiki/Main_Page',
    category: 'Open Media',
  },
  {
    id: 'bm_archive',
    title: 'Internet Archive',
    subtitle: 'Public digital library of books, video, and audio',
    url: 'https://archive.org',
    category: 'Digital Library',
  },
  {
    id: 'bm_mdn',
    title: 'MDN Web Docs',
    subtitle: 'Open web standards documentation',
    url: 'https://developer.mozilla.org/en-US/',
    category: 'Documentation',
  },
  {
    id: 'bm_example',
    title: 'Example Domain',
    subtitle: 'IANA standard public reference page',
    url: 'https://example.com',
    category: 'Reference',
  },
];

interface HomeScreenProps {
  onNavigateUrl: (url: string) => void;
  onSearchQuery: (query: string) => void;
  searchQuery: string;
  searchResults: SearchResultItem[];
  searchLoading: boolean;
  searchError: string | null;
  recentHistory: HistoryEntry[];
  downloads: DownloadItem[];
  onOpenDownloadsTab: () => void;
  onOpenHistoryTab: () => void;
  onOpenSvgaStudioTab: () => void;
  onOpenSvgaCheckerTab: () => void;
}

export function HomeScreen({
  onNavigateUrl,
  onSearchQuery,
  searchQuery,
  searchResults,
  searchLoading,
  searchError,
  recentHistory,
  downloads,
  onOpenDownloadsTab,
  onOpenHistoryTab,
  onOpenSvgaStudioTab,
  onOpenSvgaCheckerTab,
}: HomeScreenProps) {
  const [heroInput, setHeroInput] = useState(searchQuery || '');

  const submitHeroInput = () => {
    const parsed = parseOmniboxInput(heroInput);
    if (parsed.kind === 'home') return;
    if (parsed.kind === 'invalid' || parsed.kind === 'url') {
      onNavigateUrl(heroInput);
    } else {
      onSearchQuery(parsed.query);
    }
  };

  const handleGo = (e: React.FormEvent) => {
    e.preventDefault();
    submitHeroInput();
  };

  const activeDownloadsCount = downloads.filter(
    (d) => d.status === 'downloading' || d.status === 'queued' || d.status === 'paused' || d.status === 'native'
  ).length;
  const completedDownloadsCount = downloads.filter((d) => d.status === 'completed').length;
  const savedBytes = downloads.reduce(
    (sum, d) => sum + (d.status === 'completed' ? d.downloadedBytes : 0),
    0
  );

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10 space-y-8">
      {/* Browser Launchpad */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img
              src="/assets/aistudio/file_0000000034fc8208ae44a8d8764b1d87_2e94becc.png"
              alt="Live Digital BD Logo"
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl object-contain bg-white border border-slate-200 dark:border-slate-700 p-1 shadow-sm shrink-0"
            />
            <div className="min-w-0 space-y-1">
              <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
                Live Digital BD
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
                Browse any website, long-press media to download originals, or convert animations and videos directly to SVGA 2.0.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
            <button
              type="button"
              onClick={onOpenSvgaStudioTab}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              <span>SVGA Studio</span>
            </button>
            <button
              type="button"
              onClick={onOpenSvgaCheckerTab}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <FileCheck2 className="w-4 h-4" />
              <span>Check .SVGA</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleGo} className="max-w-3xl">
          <div className="flex flex-col sm:flex-row gap-2.5 p-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm focus-within:border-blue-500 dark:focus-within:border-blue-500 transition-colors">
            <div className="flex items-center gap-3 flex-1 px-2.5 min-h-[44px]">
              <Globe className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                value={heroInput}
                onChange={(e) => setHeroInput(e.target.value)}
                placeholder="Enter https:// URL or search the web..."
                aria-label="Enter website URL or search query"
                className="w-full bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={submitHeroInput}
                className="flex-1 sm:flex-initial min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Search</span>
              </button>
              <button
                type="submit"
                className="flex-1 sm:flex-initial min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>Go</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Search Results Section */}
      {(searchLoading || searchError || searchResults.length > 0) && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Search Results {searchQuery ? `for "${searchQuery}"` : ''}
            </h2>
            {!searchLoading && searchResults.length > 0 && (
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {searchResults.length} results
              </span>
            )}
          </div>

          {searchLoading && (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-20 rounded-xl bg-slate-200/60 dark:bg-slate-800/60 animate-pulse" />
              ))}
            </div>
          )}

          {searchError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-4 text-sm text-rose-700 dark:text-rose-300">
              {searchError}
            </div>
          )}

          {!searchLoading && !searchError && searchResults.length > 0 && (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              {searchResults.map((result, idx) => (
                <div
                  key={`${result.url}_${idx}`}
                  className="p-4 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <button
                      type="button"
                      onClick={() => onNavigateUrl(result.url)}
                      className="text-left text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline block truncate max-w-full"
                    >
                      {result.title}
                    </button>
                    <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{result.snippet}</p>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span>{result.source}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono truncate max-w-xs sm:max-w-md">{getDisplayHost(result.url)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onNavigateUrl(result.url)}
                      className="min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Open
                    </button>
                    <a
                      href={result.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${result.title} in external tab`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Quick Access Websites */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Bookmarks</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">Tap to open in browser</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {QUICK_BOOKMARKS.map((bm) => (
            <button
              key={bm.id}
              type="button"
              onClick={() => onNavigateUrl(bm.url)}
              className="group text-left p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-500/60 dark:hover:border-blue-500/60 transition-colors flex flex-col justify-between gap-3 min-h-[104px]"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors truncate">
                    {bm.title}
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 shrink-0 transition-transform group-hover:translate-x-0.5" />
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{bm.subtitle}</p>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>{bm.category}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono truncate">{getDisplayHost(bm.url)}</span>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Compact Recent History & Downloads Summary */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Recent History</h2>
            <button
              type="button"
              onClick={onOpenHistoryTab}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              View All
            </button>
          </div>

          {recentHistory.length === 0 ? (
            <div className="py-5 text-center space-y-1.5">
              <Clock className="w-5 h-5 text-slate-400 mx-auto" />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No pages visited yet. Enter a URL above or open a bookmark.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentHistory.slice(0, 4).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => onNavigateUrl(entry.url)}
                  className="w-full py-2.5 first:pt-1 last:pb-1 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 rounded-lg px-2 -mx-2 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{entry.title}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                      {getDisplayHost(entry.url)}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Downloads</h2>
              <button
                type="button"
                onClick={onOpenDownloadsTab}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
              >
                Open Manager
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={onOpenDownloadsTab}
                className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <Download className="w-3.5 h-3.5" />
                  <span>Active Queue</span>
                </div>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {activeDownloadsCount}
                </p>
              </button>
              <button
                type="button"
                onClick={onOpenDownloadsTab}
                className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-left hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <Download className="w-3.5 h-3.5" />
                  <span>Saved Files</span>
                </div>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {completedDownloadsCount}
                  {savedBytes > 0 ? (
                    <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                      ({formatBytes(savedBytes)})
                    </span>
                  ) : null}
                </p>
              </button>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-start gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              URL validation blocks private network targets and respects website permissions, authentication, and access controls.
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
