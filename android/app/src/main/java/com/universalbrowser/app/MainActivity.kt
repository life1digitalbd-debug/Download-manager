package com.universalbrowser.app

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var shellWebView: WebView
    private lateinit var browserWebView: WebView
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var nativeToastView: TextView
    private lateinit var downloadBridge: AndroidDownloadBridge
    private lateinit var assetLoader: WebViewAssetLoader

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newCachedThreadPool()

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    private var lastTouchCssX = 0f
    private var lastTouchCssY = 0f
    private var lastTouchScreenX = 0f
    private var lastTouchScreenY = 0f
    @Volatile
    private var lastLongPressDispatchAtMs = 0L

    private var currentBrowserUrl = ""
    private var currentBrowserTitle = ""
    private var browserVisibleRequested = false
    private var mainFrameErrorActive = false
    private var browserChromeUserAgent = ""

    private val hideToastRunnable = Runnable {
        nativeToastView.visibility = View.GONE
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        rootContainer = FrameLayout(this)
        shellWebView = WebView(this)
        browserWebView = WebView(this)
        fullscreenContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }
        nativeToastView = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            val padH = dpToPx(14)
            val padV = dpToPx(10)
            setPadding(padH, padV, padH, padV)
            background = GradientDrawable().apply {
                setColor(Color.argb(235, 15, 23, 42))
                cornerRadius = dpToPx(12).toFloat()
                setStroke(dpToPx(1), Color.argb(90, 148, 163, 184))
            }
            elevation = dpToPx(12).toFloat()
            visibility = View.GONE
            maxWidth = dpToPx(320)
        }

        rootContainer.addView(
            shellWebView,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        rootContainer.addView(
            browserWebView,
            FrameLayout.LayoutParams(0, 0).apply { gravity = Gravity.TOP or Gravity.START }
        )
        browserWebView.visibility = View.GONE

        rootContainer.addView(
            fullscreenContainer,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        rootContainer.addView(
            nativeToastView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
                bottomMargin = dpToPx(72)
            }
        )

        setContentView(rootContainer)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        downloadBridge = AndroidDownloadBridge(this, shellWebView)

        configureCookieManager()
        configureShellWebView()
        configureBrowserWebView()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    customViewCallback?.onCustomViewHidden()
                    return
                }
                if (browserVisibleRequested && browserWebView.visibility == View.VISIBLE && browserWebView.canGoBack()) {
                    browserWebView.goBack()
                    return
                }
                shellWebView.evaluateJavascript(
                    "(function(){ return !!(window.onAndroidHardwareBack && window.onAndroidHardwareBack()); })()"
                ) { handled ->
                    if (handled != "true") {
                        if (shellWebView.canGoBack()) {
                            shellWebView.goBack()
                        } else {
                            isEnabled = false
                            onBackPressedDispatcher.onBackPressed()
                        }
                    }
                }
            }
        })

        if (savedInstanceState != null) {
            shellWebView.restoreState(savedInstanceState)
            val savedBrowserBundle = savedInstanceState.getBundle("browser_webview_state")
            if (savedBrowserBundle != null) {
                browserWebView.restoreState(savedBrowserBundle)
            }
        } else {
            shellWebView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
        }
    }

    private fun configureCookieManager() {
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(browserWebView, true)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureShellWebView() {
        shellWebView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }

        shellWebView.addJavascriptInterface(downloadBridge, "AndroidDownloader")
        shellWebView.addJavascriptInterface(AndroidBrowserBridge(), "AndroidBrowser")
        shellWebView.addJavascriptInterface(AndroidAuthBridge(this), "AndroidAuth")

        shellWebView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (!url.isNullOrBlank()) {
                enqueueNativeDownloadFromBrowser(url, userAgent, contentDisposition, mimeType, shellWebView.url)
            }
        }

        shellWebView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.host == "appassets.androidplatform.net") {
                    val path = uri.path ?: ""
                    if (path.startsWith("/api/")) {
                        return LocalApiHandler.handle(this@MainActivity, uri, request.requestHeaders)
                    }
                    return assetLoader.shouldInterceptRequest(uri)
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                if (uri.host == "appassets.androidplatform.net") {
                    return false
                }
                val host = uri.host?.lowercase() ?: ""
                val scheme = uri.scheme?.lowercase() ?: ""
                if (
                    scheme == "whatsapp" ||
                    scheme == "tel" ||
                    host == "wa.me" ||
                    host == "api.whatsapp.com"
                ) {
                    try {
                        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                    } catch (_: Exception) {
                        // Ignore if no handler app is installed
                    }
                    return true
                }
                if (scheme == "http" || scheme == "https") {
                    // External http/https clicked from shell (e.g. target=_blank) opens inside our real browserWebView
                    val target = uri.toString()
                    dispatchShellJs(
                        "window.onAndroidRequestNavigate && window.onAndroidRequestNavigate(${JSONObject.quote(target)});"
                    )
                    return true
                }
                return true
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun configureBrowserWebView() {
        val defaultUa = browserWebView.settings.userAgentString
        browserChromeUserAgent = defaultUa.replace("; wv)", ")")

        browserWebView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            userAgentString = browserChromeUserAgent
            allowFileAccess = false
            allowContentAccess = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }

        browserWebView.addJavascriptInterface(BrowserPageCallback(), "UBBrowserCallback")
        browserWebView.isLongClickable = true
        browserWebView.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) {
                val density = resources.displayMetrics.density.coerceAtLeast(1f)
                lastTouchCssX = event.x / density
                lastTouchCssY = event.y / density
                lastTouchScreenX = event.rawX / density
                lastTouchScreenY = event.rawY / density
            }
            false
        }

        browserWebView.setOnLongClickListener {
            val now = android.os.SystemClock.elapsedRealtime()
            if (now - lastLongPressDispatchAtMs < 850L) {
                return@setOnLongClickListener true
            }
            lastLongPressDispatchAtMs = now
            val hit = browserWebView.hitTestResult
            inspectHitElementAt(lastTouchCssX, lastTouchCssY, hit)
            true
        }

        browserWebView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (!url.isNullOrBlank()) {
                enqueueNativeDownloadFromBrowser(
                    url,
                    userAgent,
                    contentDisposition,
                    mimeType,
                    browserWebView.url
                )
            }
        }

        browserWebView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (!mainFrameErrorActive) {
                    emitBrowserState(
                        url = view?.url ?: currentBrowserUrl,
                        title = view?.title ?: currentBrowserTitle,
                        loading = newProgress < 100,
                        progress = newProgress
                    )
                }
            }

            override fun onReceivedTitle(view: WebView?, title: String?) {
                val clean = title?.trim() ?: ""
                if (clean.isNotEmpty() && clean != "about:blank") {
                    currentBrowserTitle = clean
                    if (!mainFrameErrorActive) {
                        emitBrowserState(
                            url = view?.url ?: currentBrowserUrl,
                            title = clean,
                            loading = (view?.progress ?: 100) < 100,
                            progress = view?.progress ?: 100
                        )
                    }
                }
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                fullscreenContainer.removeAllViews()
                fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                fullscreenContainer.visibility = View.VISIBLE
            }

            override fun onHideCustomView() {
                customView?.let { fullscreenContainer.removeView(it) }
                customView = null
                customViewCallback?.onCustomViewHidden()
                customViewCallback = null
                fullscreenContainer.visibility = View.GONE
            }
        }

        browserWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                val scheme = uri.scheme?.lowercase() ?: ""
                if (scheme == "http" || scheme == "https") {
                    if (!isNetworkAvailable()) {
                        mainFrameErrorActive = true
                        browserWebView.visibility = View.GONE
                        emitBrowserError(
                            uri.toString(),
                            -2,
                            "No internet connection detected. Check Wi-Fi or mobile data and tap Retry."
                        )
                        return true
                    }
                    // Allow normal http/https navigation inside our in-app WebView
                    return false
                }
                if (scheme == "mailto" || scheme == "tel") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                        showNativeToastOverlay("No application available for this link.")
                    }
                    return true
                }
                if (scheme == "intent") {
                    try {
                        val parsedIntent = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                        val fallbackUrl = parsedIntent.getStringExtra("browser_fallback_url")
                        if (!fallbackUrl.isNullOrBlank() &&
                            (fallbackUrl.startsWith("http://") || fallbackUrl.startsWith("https://"))
                        ) {
                            view.loadUrl(fallbackUrl)
                            return true
                        }
                    } catch (_: Exception) {
                        // Block malformed intent URIs
                    }
                    return true
                }
                // Block javascript:, file:, content:, data: main-frame redirects
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                val target = url ?: ""
                if (target == "about:blank") return
                mainFrameErrorActive = false
                if (target != currentBrowserUrl) {
                    currentBrowserTitle = target
                }
                currentBrowserUrl = target
                if (browserVisibleRequested) {
                    browserWebView.visibility = View.VISIBLE
                }
                view?.let { injectPageObservers(it) }
                emitBrowserState(
                    url = target,
                    title = currentBrowserTitle.ifEmpty { target },
                    loading = true,
                    progress = 15
                )
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                val target = url ?: return
                if (target == "about:blank" || mainFrameErrorActive) return
                currentBrowserUrl = target
                view?.let { injectPageObservers(it) }
                emitBrowserState(
                    url = target,
                    title = view?.title?.takeIf { it.isNotBlank() && it != "about:blank" } ?: currentBrowserTitle,
                    loading = (view?.progress ?: 100) < 100,
                    progress = view?.progress ?: 100
                )
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                val target = url ?: return
                if (target == "about:blank") return
                CookieManager.getInstance().flush()
                view?.let { injectPageObservers(it) }
                if (!mainFrameErrorActive) {
                    currentBrowserUrl = target
                    currentBrowserTitle = view?.title?.takeIf { it.isNotBlank() && it != "about:blank" } ?: target
                    emitBrowserState(
                        url = target,
                        title = currentBrowserTitle,
                        loading = false,
                        progress = 100,
                        recordHistory = true
                    )
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame != true) return
                val code = error?.errorCode ?: -1
                val desc = error?.description?.toString() ?: "Failed to load webpage."
                // Ignore benign aborts caused by user clicking another link mid-load
                if (desc.contains("ERR_ABORTED", ignoreCase = true)) return

                mainFrameErrorActive = true
                browserWebView.visibility = View.GONE
                view?.stopLoading()
                view?.loadUrl("about:blank")

                val message = if (!isNetworkAvailable() ||
                    desc.contains("ERR_INTERNET_DISCONNECTED", true) ||
                    desc.contains("ERR_NETWORK_CHANGED", true) ||
                    desc.contains("ERR_NAME_NOT_RESOLVED", true)
                ) {
                    if (!isNetworkAvailable()) {
                        "Device is offline. Connect to Wi-Fi or mobile data and tap Retry."
                    } else {
                        "Unable to reach ${request.url.host ?: "website"} ($desc)."
                    }
                } else {
                    "Unable to load page ($desc)."
                }
                emitBrowserError(request.url.toString(), code, message)
            }
        }
    }

    private fun buildDomInspectorHelperScript(): String {
        return """
            (function() {
              if (window.__ubInspectorReady && typeof window.__ubInspectAt === 'function') return;
              window.__ubInspectorReady = true;
              window.__ubCapturedMedia = window.__ubCapturedMedia || [];
              window.__ubLastTouch = window.__ubLastTouch || null;

              var recordMediaUrl = function(u) {
                if (!u || typeof u !== 'string') return;
                var clean = u.trim();
                if (!clean || clean.indexOf('blob:') === 0 || clean.indexOf('data:') === 0) return;
                try { clean = new URL(clean, location.href).toString(); } catch(e) {}
                if (!/\.(?:mp4|webm|mov|m4v|webp|gif|apng)(?:[?#]|$)/i.test(clean)) return;
                if (window.__ubCapturedMedia.indexOf(clean) === -1) {
                  window.__ubCapturedMedia.unshift(clean);
                  if (window.__ubCapturedMedia.length > 30) window.__ubCapturedMedia.length = 30;
                }
              };

              try {
                if (!window.__ubMediaHooked && typeof HTMLMediaElement !== 'undefined') {
                  window.__ubMediaHooked = true;
                  var origPlay = HTMLMediaElement.prototype.play;
                  HTMLMediaElement.prototype.play = function() {
                    try { recordMediaUrl(this.currentSrc || this.src); } catch(e) {}
                    return origPlay.apply(this, arguments);
                  };
                  var origSetAttr = Element.prototype.setAttribute;
                  Element.prototype.setAttribute = function(k, v) {
                    if (k === 'src' && (this.tagName === 'VIDEO' || this.tagName === 'SOURCE')) {
                      try { recordMediaUrl(String(v)); } catch(e) {}
                    }
                    return origSetAttr.apply(this, arguments);
                  };
                }
              } catch(e) {}

              window.__ubInspectAt = function(fallbackX, fallbackY, explicitTarget) {
                try {
                  var useTouch = window.__ubLastTouch && (Date.now() - window.__ubLastTouch.ts < 3000);
                  var x = (useTouch && typeof window.__ubLastTouch.clientX === 'number') ? window.__ubLastTouch.clientX : fallbackX;
                  var y = (useTouch && typeof window.__ubLastTouch.clientY === 'number') ? window.__ubLastTouch.clientY : fallbackY;

                  var abs = function(u) {
                    if (!u) return '';
                    try { return new URL(u, location.href).toString(); } catch(e) { return u; }
                  };
                  var bestFromSrcset = function(ss) {
                    if (!ss) return '';
                    var best = '';
                    var bestScore = -1;
                    ss.split(',').forEach(function(part) {
                      var tok = part.trim().split(/\s+/);
                      if (!tok[0]) return;
                      var desc = tok[1] || '1x';
                      var s = desc.endsWith('w') ? parseFloat(desc) : (desc.endsWith('x') ? parseFloat(desc) * 1000 : 1);
                      if (s >= bestScore) { bestScore = s; best = tok[0]; }
                    });
                    return best ? abs(best) : '';
                  };
                  var extractBgUrl = function(el) {
                    if (!el || !window.getComputedStyle) return '';
                    var bg = window.getComputedStyle(el).backgroundImage || '';
                    if (!bg || bg === 'none') return '';
                    var m = bg.match(/url\(\s*["']?([^"')]+)["']?\s*\)/i);
                    if (!m || !m[1]) return '';
                    if (m[1].indexOf('data:image/svg+xml') === 0) return '';
                    return abs(m[1]);
                  };
                  var collectPointElements = function(px, py) {
                    var list = [];
                    var pushDeep = function(root) {
                      if (!root || !root.elementsFromPoint) return;
                      var arr = root.elementsFromPoint(px, py) || [];
                      for (var i = 0; i < arr.length; i++) {
                        var node = arr[i];
                        if (list.indexOf(node) === -1) list.push(node);
                        if (node && node.shadowRoot) pushDeep(node.shadowRoot);
                      }
                    };
                    pushDeep(document);
                    var seed = explicitTarget || (useTouch ? window.__ubLastTouch.target : null);
                    var cur = seed;
                    var depth = 0;
                    while (cur && depth < 6) {
                      if (cur.nodeType === 1 && list.indexOf(cur) === -1) list.push(cur);
                      cur = cur.parentElement;
                      depth++;
                    }
                    return list;
                  };

                  var els = collectPointElements(x, y);
                  var isTinyImg = function(im) {
                    var r = im.getBoundingClientRect ? im.getBoundingClientRect() : { width: 0, height: 0 };
                    var w = Math.max(im.naturalWidth || 0, r.width || 0);
                    var h = Math.max(im.naturalHeight || 0, r.height || 0);
                    if (w > 0 && w <= 22 && h > 0 && h <= 22) return true;
                    var s = im.currentSrc || im.getAttribute('src') || '';
                    if (!s || s.indexOf('/brand/faces/') !== -1) return true;
                    return false;
                  };

                  var stageSelectors = [
                    '[data-preview-host]',
                    '[role="region"]',
                    '[aria-roledescription*="preview" i]',
                    '[class*="stage"]',
                    '[class*="preview"]',
                    '[class*="player"]',
                    '[class*="viewer"]',
                    '[class*="gallery"]',
                    '[class*="media"]',
                    '[class*="thumb"]',
                    '[class*="poster"]',
                    '[class*="tile"]',
                    'a',
                    'article',
                    'figure',
                    'li',
                    '[class*="card"]',
                    '[class*="item"]',
                    '[class*="product"]'
                  ].join(', ');

                  var cardRoot = null;
                  for (var i = 0; i < els.length; i++) {
                    var el = els[i];
                    if (el.closest) {
                      var cr = el.closest(stageSelectors);
                      if (cr) { cardRoot = cr; break; }
                    }
                  }

                  var imgEl = null;
                  var videoEl = null;
                  var svgEl = null;
                  var canvasEl = null;
                  var bgUrl = '';
                  var bgEl = null;
                  var anchorEl = null;

                  for (var i = 0; i < els.length; i++) {
                    var el = els[i];
                    var tag = (el.tagName || '').toUpperCase();
                    if (!imgEl && tag === 'IMG' && !isTinyImg(el)) imgEl = el;
                    if (!videoEl && tag === 'VIDEO') videoEl = el;
                    if (!canvasEl && tag === 'CANVAS') {
                      var crRect = el.getBoundingClientRect();
                      if (crRect.width >= 36 && crRect.height >= 36) canvasEl = el;
                    }
                    if (!svgEl && tag === 'SVG') {
                      var sr = el.getBoundingClientRect();
                      if (sr.width >= 32 && sr.height >= 32) svgEl = el;
                    }
                    if (!bgUrl && tag !== 'BODY' && tag !== 'HTML') {
                      var candBg = extractBgUrl(el);
                      if (candBg) {
                        var br = el.getBoundingClientRect();
                        if (br.width >= 36 && br.height >= 36) { bgUrl = candBg; bgEl = el; }
                      }
                    }
                    if (!anchorEl && el.closest) {
                      var a = el.closest('a[href]');
                      if (a) anchorEl = a;
                    }
                  }

                  // Container / Stage fallback (for <canvas>, overlay divs, absolute anchors, poster siblings)
                  var searchRoots = [];
                  if (cardRoot) searchRoots.push(cardRoot);
                  if (canvasEl && canvasEl.parentElement && canvasEl.parentElement.parentElement) {
                    searchRoots.push(canvasEl.parentElement.parentElement);
                  }
                  if (!imgEl && !videoEl) {
                    for (var sIdx = 0; sIdx < searchRoots.length; sIdx++) {
                      var root = searchRoots[sIdx];
                      if (!videoEl) {
                        var v = root.querySelector('video');
                        if (v) videoEl = v;
                      }
                      if (!imgEl) {
                        var imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
                        var ranked = imgs.filter(function(im) { return !isTinyImg(im); });
                        if (ranked.length > 0) {
                          ranked.sort(function(a, b) {
                            var aPrio = ((a.className || '').indexOf('poster') !== -1 || (a.currentSrc || a.src || '').indexOf('_card.') !== -1) ? 1 : 0;
                            var bPrio = ((b.className || '').indexOf('poster') !== -1 || (b.currentSrc || b.src || '').indexOf('_card.') !== -1) ? 1 : 0;
                            if (bPrio !== aPrio) return bPrio - aPrio;
                            var ar = a.getBoundingClientRect(), br = b.getBoundingClientRect();
                            return (br.width * br.height + (b.naturalWidth * b.naturalHeight)) - (ar.width * ar.height + (a.naturalWidth * a.naturalHeight));
                          });
                          imgEl = ranked[0];
                        }
                      }
                      if (!bgUrl) {
                        var styled = root.querySelectorAll('[style*="background-image"]');
                        for (var bi = 0; bi < styled.length; bi++) {
                          var bu = extractBgUrl(styled[bi]);
                          if (bu) { bgUrl = bu; bgEl = styled[bi]; break; }
                        }
                      }
                      if (!svgEl && !imgEl && !videoEl) {
                        var candSvg = root.querySelector('svg');
                        if (candSvg) {
                          var csr = candSvg.getBoundingClientRect();
                          if (csr.width >= 48 && csr.height >= 48) svgEl = candSvg;
                        }
                      }
                      if (imgEl || videoEl) break;
                    }
                  }

                  // Check companion preview video stream captured during canvas playback (e.g. popogift DUAL_CHANNEL)
                  var findCompanionVideo = function() {
                    if (videoEl) {
                      var vs = abs(videoEl.currentSrc || videoEl.getAttribute('src') || (videoEl.querySelector('source') && videoEl.querySelector('source').getAttribute('src')) || '');
                      if (vs && vs.indexOf('blob:') !== 0) return vs;
                    }
                    var nearPreviewStage = Boolean(canvasEl || (cardRoot && /preview|stage|player|region|svga-stage/i.test((cardRoot.className || '') + ' ' + (cardRoot.getAttribute('role') || '') + ' ' + (cardRoot.getAttribute('data-preview-host') !== null ? 'preview' : ''))));
                    if (!nearPreviewStage) return '';
                    var list = (window.__ubCapturedMedia || []).slice();
                    try {
                      var perf = performance.getEntriesByType('resource') || [];
                      for (var p = perf.length - 1; p >= 0; p--) {
                        var n = perf[p] && perf[p].name;
                        if (n && /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(n)) list.push(n);
                      }
                    } catch(e) {}
                    for (var k = 0; k < list.length; k++) {
                      if (/\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(list[k])) return list[k];
                    }
                    return '';
                  };

                  var res = { kind: 'none', pageUrl: location.href };
                  var companionVideo = findCompanionVideo();

                  // If SVG wraps a direct <image href="...">, extract the underlying raster/animated image
                  if (svgEl && !imgEl) {
                    var innerImg = svgEl.querySelector('image');
                    if (innerImg) {
                      var iHref = abs(innerImg.getAttribute('href') || innerImg.getAttribute('xlink:href') || '');
                      if (iHref) {
                        res.kind = 'image';
                        res.url = iHref;
                        res.alt = svgEl.getAttribute('aria-label') || document.title || 'Image';
                        var ir = svgEl.getBoundingClientRect();
                        res.width = Math.round(ir.width);
                        res.height = Math.round(ir.height);
                        if (companionVideo) res.companionVideoUrl = companionVideo;
                        return JSON.stringify(res);
                      }
                    }
                  }

                  if (videoEl && !imgEl) {
                    var src = abs(videoEl.currentSrc || videoEl.getAttribute('src') || (videoEl.querySelector('source') && videoEl.querySelector('source').getAttribute('src')));
                    var poster = abs(videoEl.getAttribute('poster') || '');
                    res.kind = 'video';
                    res.url = src || companionVideo;
                    res.posterUrl = poster;
                    res.alt = videoEl.getAttribute('title') || document.title || 'Video';
                    return JSON.stringify(res);
                  }

                  if (imgEl) {
                    var pic = imgEl.closest ? imgEl.closest('picture') : null;
                    var picSrc = '';
                    if (pic) {
                      var sources = Array.prototype.slice.call(pic.querySelectorAll('source'));
                      for (var j = 0; j < sources.length; j++) {
                        var cand = bestFromSrcset(sources[j].getAttribute('srcset')) || abs(sources[j].getAttribute('src'));
                        if (cand) { picSrc = cand; break; }
                      }
                    }
                    var explicitOrig = abs(
                      imgEl.getAttribute('data-gif') ||
                      imgEl.getAttribute('data-webp') ||
                      imgEl.getAttribute('data-apng') ||
                      imgEl.getAttribute('data-original') ||
                      imgEl.getAttribute('data-full') ||
                      imgEl.getAttribute('data-src')
                    );
                    var srcsetBest = bestFromSrcset(imgEl.getAttribute('srcset'));
                    var currentUrl = abs(imgEl.currentSrc || imgEl.getAttribute('src') || '');
                    var chosen = explicitOrig || picSrc || srcsetBest || currentUrl;

                    var altSibUrl = '';
                    if (cardRoot) {
                      var allImgs = Array.prototype.slice.call(cardRoot.querySelectorAll('img'));
                      allImgs.forEach(function(other) {
                        var ou = abs(other.currentSrc || other.getAttribute('src') || '');
                        if (ou && (ou.indexOf('_card.') !== -1 || /\/media\/previews\/[a-f0-9]+\.webp/i.test(ou))) {
                          altSibUrl = ou;
                        }
                      });
                    }
                    if (!altSibUrl && currentUrl.indexOf('_poster.') !== -1) {
                      var baseHash = currentUrl.replace(/_poster\./i, '.');
                      var preloadHit = document.querySelector('link[rel="preload"][href*="' + baseHash.split('?')[0].split('/').pop().replace('.webp', '') + '"]');
                      if (preloadHit) {
                        altSibUrl = abs(preloadHit.getAttribute('href'));
                      }
                    }

                    res.kind = 'image';
                    res.url = chosen;
                    res.upgradedCandidateUrl = altSibUrl && altSibUrl !== chosen ? altSibUrl : '';
                    res.posterFallbackUrl = currentUrl !== chosen ? currentUrl : '';
                    res.alt = imgEl.getAttribute('alt') || imgEl.getAttribute('title') || document.title || '';
                    res.width = imgEl.naturalWidth || Math.round((imgEl.getBoundingClientRect() || {}).width || 0);
                    res.height = imgEl.naturalHeight || Math.round((imgEl.getBoundingClientRect() || {}).height || 0);
                    res.linkUrl = anchorEl ? abs(anchorEl.getAttribute('href')) : '';
                    res.linkText = anchorEl ? (anchorEl.innerText || '').trim().slice(0, 120) : '';
                    if (companionVideo) res.companionVideoUrl = companionVideo;
                    return JSON.stringify(res);
                  }

                  if (bgUrl) {
                    var bRect = bgEl ? bgEl.getBoundingClientRect() : { width: 0, height: 0 };
                    res.kind = 'image';
                    res.url = bgUrl;
                    res.alt = (bgEl && (bgEl.getAttribute('aria-label') || bgEl.getAttribute('title'))) || document.title || 'Background Image';
                    res.width = Math.round(bRect.width || 0);
                    res.height = Math.round(bRect.height || 0);
                    res.linkUrl = anchorEl ? abs(anchorEl.getAttribute('href')) : '';
                    if (companionVideo) res.companionVideoUrl = companionVideo;
                    return JSON.stringify(res);
                  }

                  if (svgEl) {
                    var cloned = svgEl.cloneNode(true);
                    if (!cloned.getAttribute('xmlns')) cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
                    var xml = new XMLSerializer().serializeToString(cloned);
                    var isAnim = /<animate|<animateTransform|<animateMotion|<set\b|@keyframes|animation:|<script/i.test(xml);
                    var rect = svgEl.getBoundingClientRect();
                    res.kind = 'svg';
                    res.dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
                    res.isAnimated = isAnim;
                    res.width = Math.round(rect.width);
                    res.height = Math.round(rect.height);
                    res.alt = svgEl.getAttribute('aria-label') || document.title || 'Vector Graphic';
                    return JSON.stringify(res);
                  }

                  if (canvasEl) {
                    if (companionVideo) {
                      res.kind = 'video';
                      res.url = companionVideo;
                      res.alt = document.title || 'Animation Preview';
                      return JSON.stringify(res);
                    }
                    try {
                      var cData = canvasEl.toDataURL('image/png');
                      if (cData && cData.length > 100) {
                        var cRect = canvasEl.getBoundingClientRect();
                        res.kind = 'canvas';
                        res.url = cData;
                        res.width = canvasEl.width || Math.round(cRect.width);
                        res.height = canvasEl.height || Math.round(cRect.height);
                        res.alt = (document.title || 'Canvas Preview').slice(0, 80);
                        return JSON.stringify(res);
                      }
                    } catch(e) {}
                  }

                  if (anchorEl) {
                    res.kind = 'link';
                    res.url = abs(anchorEl.getAttribute('href'));
                    res.text = (anchorEl.innerText || anchorEl.getAttribute('aria-label') || '').trim().slice(0, 140) || res.url;
                    return JSON.stringify(res);
                  }

                  // Check explicit [data-download-url] / [download] button
                  for (var i = 0; i < els.length; i++) {
                    var dlAttr = els[i].getAttribute && (els[i].getAttribute('data-download-url') || els[i].getAttribute('data-url'));
                    if (dlAttr) {
                      res.kind = 'link';
                      res.url = abs(dlAttr);
                      res.text = (els[i].innerText || 'Download File').trim().slice(0, 140);
                      return JSON.stringify(res);
                    }
                  }

                  return JSON.stringify(res);
                } catch (err) {
                  return JSON.stringify({ kind: 'none', error: String(err) });
                }
              };

              var holdTimer = null;
              var startX = 0;
              var startY = 0;
              var clearHold = function() {
                if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
              };
              var isEditable = function(t) {
                if (!t || !t.tagName) return false;
                var tag = t.tagName.toUpperCase();
                return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
              };

              window.addEventListener('touchstart', function(e) {
                clearHold();
                if (!e.touches || e.touches.length !== 1) return;
                var t = e.touches[0];
                startX = t.clientX;
                startY = t.clientY;
                window.__ubLastTouch = { clientX: startX, clientY: startY, target: e.target, ts: Date.now() };
                if (isEditable(e.target)) return;
                var capturedTarget = e.target;
                holdTimer = setTimeout(function() {
                  holdTimer = null;
                  if (typeof window.UBBrowserCallback !== 'object') return;
                  var jsonStr = window.__ubInspectAt(startX, startY, capturedTarget);
                  try {
                    var parsed = JSON.parse(jsonStr);
                    if (parsed && parsed.kind && parsed.kind !== 'none') {
                      window.UBBrowserCallback.notifyDomHit(jsonStr, startX, startY);
                    }
                  } catch(err) {}
                }, 470);
              }, { capture: true, passive: true });

              window.addEventListener('touchmove', function(e) {
                if (!holdTimer || !e.touches || e.touches.length !== 1) { clearHold(); return; }
                var t = e.touches[0];
                if (Math.abs(t.clientX - startX) > 12 || Math.abs(t.clientY - startY) > 12) {
                  clearHold();
                }
              }, { capture: true, passive: true });

              window.addEventListener('touchend', clearHold, { capture: true, passive: true });
              window.addEventListener('touchcancel', clearHold, { capture: true, passive: true });
              window.addEventListener('scroll', clearHold, { capture: true, passive: true });

              window.addEventListener('contextmenu', function(e) {
                clearHold();
                if (isEditable(e.target)) return;
                var cx = e.clientX || (window.__ubLastTouch ? window.__ubLastTouch.clientX : 0);
                var cy = e.clientY || (window.__ubLastTouch ? window.__ubLastTouch.clientY : 0);
                var jsonStr = window.__ubInspectAt(cx, cy, e.target);
                try {
                  var parsed = JSON.parse(jsonStr);
                  if (parsed && parsed.kind && parsed.kind !== 'none') {
                    e.preventDefault();
                    if (typeof window.UBBrowserCallback === 'object') {
                      window.UBBrowserCallback.notifyDomHit(jsonStr, cx, cy);
                    }
                  }
                } catch(err) {}
              }, { capture: true });
            })();
        """.trimIndent()
    }

    private fun injectPageObservers(view: WebView) {
        view.evaluateJavascript(buildDomInspectorHelperScript(), null)
    }

    inner class BrowserPageCallback {
        @JavascriptInterface
        fun notifyDomHit(rawJson: String, clientX: Float, clientY: Float) {
            val now = android.os.SystemClock.elapsedRealtime()
            if (now - lastLongPressDispatchAtMs < 850L) return
            lastLongPressDispatchAtMs = now

            mainHandler.post {
                val density = resources.displayMetrics.density.coerceAtLeast(1f)
                if (clientX > 0f || clientY > 0f) {
                    lastTouchScreenX = clientX + (browserWebView.left / density)
                    lastTouchScreenY = clientY + (browserWebView.top / density)
                }
            }

            ioExecutor.execute {
                try {
                    val parsed = JSONObject(rawJson)
                    val fallbackHit = WebView.HitTestResult::class.java
                    processDomLongPressResult(parsed, null)
                } catch (_: Exception) {
                    // Ignore malformed DOM payload
                }
            }
        }
    }

    private fun inspectHitElementAt(cssX: Float, cssY: Float, hit: WebView.HitTestResult) {
        val script = buildDomInspectorHelperScript() + "\nreturn window.__ubInspectAt($cssX, $cssY, null);"
        val wrapped = "(function() { $script })();"

        browserWebView.evaluateJavascript(wrapped) { rawJson ->
            ioExecutor.execute {
                try {
                    val unquoted = if (rawJson != null && rawJson != "null") {
                        JSONObject(org.json.JSONTokener(rawJson).nextValue().toString())
                    } else {
                        JSONObject().put("kind", "none")
                    }
                    processDomLongPressResult(unquoted, hit)
                } catch (_: Exception) {
                    processDomLongPressResult(JSONObject().put("kind", "none"), hit)
                }
            }
        }
    }

    private fun processDomLongPressResult(domResult: JSONObject, hit: WebView.HitTestResult?) {
        var kind = domResult.optString("kind", "none")
        val pageUrl = domResult.optString("pageUrl", currentBrowserUrl)

        if (kind == "none" && hit != null) {
            val extra = hit.extra
            when (hit.type) {
                WebView.HitTestResult.IMAGE_TYPE, WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                    if (!extra.isNullOrBlank()) {
                        kind = "image"
                        domResult.put("url", extra)
                    }
                }
                WebView.HitTestResult.SRC_ANCHOR_TYPE -> {
                    if (!extra.isNullOrBlank()) {
                        kind = "link"
                        domResult.put("url", extra)
                        domResult.put("text", extra)
                    }
                }
            }
        }

        if (kind == "none") return

        val companionVideoUrl = domResult.optString("companionVideoUrl").takeIf { it.startsWith("http") }
        val companionVideoExt = companionVideoUrl
            ?.substringBefore('?')
            ?.substringBefore('#')
            ?.substringAfterLast('.', "")
            ?.lowercase()
            ?.ifBlank { "mp4" } ?: "mp4"
        val companionVideoFilename = companionVideoUrl?.let {
            SecurityUtils.sanitizeFilename(
                it.substringBefore('?').substringBefore('#').substringAfterLast('/').ifEmpty { "preview.$companionVideoExt" },
                companionVideoExt
            )
        }

        if (kind == "canvas") {
            val dataUrl = domResult.optString("url")
            if (!dataUrl.startsWith("data:image/")) return
            val titleSlug = domResult.optString("alt", "canvas-preview")
                .lowercase()
                .replace(Regex("[^a-z0-9]+"), "-")
                .trim('-')
                .ifEmpty { "canvas-preview" }
            val filename = SecurityUtils.sanitizeFilename("$titleSlug.png", "png")
            val payload = JSONObject()
                .put("kind", "image")
                .put("screenX", lastTouchScreenX)
                .put("screenY", lastTouchScreenY)
                .put("url", dataUrl)
                .put("alt", domResult.optString("alt", "Canvas Preview"))
                .put("filename", filename)
                .put("extension", "png")
                .put("mimeType", "image/png")
                .put("width", domResult.optInt("width", 0))
                .put("height", domResult.optInt("height", 0))
                .put("isAnimated", false)
                .put("mediaFormat", "static-image")
                .put("referer", pageUrl)
            dispatchShellJs("window.onAndroidBrowserLongPress && window.onAndroidBrowserLongPress($payload);")
            return
        }

        if (kind == "image") {
            val rawUrl = domResult.optString("url")
            if (rawUrl.isBlank()) return

            var chosenUrl = rawUrl
            val candidateUrls = ArrayList<String>()
            val domCandidate = domResult.optString("upgradedCandidateUrl")
            if (domCandidate.isNotBlank() && domCandidate.startsWith("http")) {
                candidateUrls.add(domCandidate)
            }
            // Check SVGAHub pattern: _poster.webp -> full .webp / _card.webp if accessible & animated
            val svgaPosterMatch = Regex("^(https?://[^/]+/media/previews/[a-f0-9]+)_poster(\\.webp.*)$", RegexOption.IGNORE_CASE)
                .find(rawUrl)
            if (svgaPosterMatch != null) {
                val stem = svgaPosterMatch.groupValues[1]
                val tail = svgaPosterMatch.groupValues[2]
                candidateUrls.add("$stem$tail")
                candidateUrls.add("${stem}_card$tail")
            } else {
                val svgaCardMatch = Regex("^(https?://[^/]+/media/previews/[a-f0-9]+)_card(\\.webp.*)$", RegexOption.IGNORE_CASE)
                    .find(rawUrl)
                if (svgaCardMatch != null) {
                    candidateUrls.add("${svgaCardMatch.groupValues[1]}${svgaCardMatch.groupValues[2]}")
                }
            }

            var probeMeta: JSONObject? = null
            for (cand in candidateUrls.distinct()) {
                val probed = probeUrlWithCookies(cand, pageUrl)
                if (probed != null && probed.optBoolean("isAnimated", false)) {
                    chosenUrl = cand
                    probeMeta = probed
                    break
                }
            }

            val rawExt = chosenUrl.substringBefore('?').substringBefore('#').substringAfterLast('.', "").lowercase()
            if (probeMeta == null && chosenUrl.startsWith("http") && rawExt in setOf("webp", "gif", "apng", "png", "")) {
                probeMeta = probeUrlWithCookies(chosenUrl, pageUrl)
            }

            val finalUrlBase = chosenUrl.substringBefore('?').substringBefore('#').substringAfterLast('/').ifEmpty { "image" }
            val ext = probeMeta?.optString("extension")?.takeIf { it.isNotBlank() }
                ?: rawExt.ifEmpty { "webp" }
            val isAnim = probeMeta?.optBoolean("isAnimated", false)
                ?: (ext == "gif" || ext == "apng" || chosenUrl.contains("_card."))
            val mediaFormat = probeMeta?.optString("mediaFormat")?.takeIf { it.isNotBlank() }
                ?: when {
                    ext == "gif" && isAnim -> "animated-gif"
                    ext == "webp" && isAnim -> "animated-webp"
                    ext == "webp" -> "static-webp"
                    ext == "apng" -> "apng"
                    ext == "svg" -> "svg"
                    else -> "static-image"
                }

            val payload = JSONObject()
                .put("kind", "image")
                .put("screenX", lastTouchScreenX)
                .put("screenY", lastTouchScreenY)
                .put("url", chosenUrl)
                .put("thumbnailUrl", if (chosenUrl != rawUrl) rawUrl else JSONObject.NULL)
                .put("alt", domResult.optString("alt").ifBlank { finalUrlBase })
                .put("filename", SecurityUtils.sanitizeFilename(finalUrlBase, ext))
                .put("extension", ext)
                .put("mimeType", probeMeta?.optString("mimeType")?.takeIf { it.isNotBlank() } ?: SecurityUtils.inferMimeFromExtension(ext))
                .put("width", probeMeta?.optInt("width", 0)?.takeIf { it > 0 } ?: domResult.optInt("width", 0))
                .put("height", probeMeta?.optInt("height", 0)?.takeIf { it > 0 } ?: domResult.optInt("height", 0))
                .put("sizeBytes", probeMeta?.optLong("sizeBytes", 0L)?.takeIf { it > 0L } ?: 0L)
                .put("isAnimated", isAnim)
                .put("frameCount", probeMeta?.optInt("frameCount", 0)?.takeIf { it > 0 } ?: 0)
                .put("mediaFormat", mediaFormat)
                .put("referer", pageUrl)
            if (!companionVideoUrl.isNullOrBlank()) {
                payload.put("companionVideoUrl", companionVideoUrl)
                payload.put("companionVideoMimeType", SecurityUtils.inferMimeFromExtension(companionVideoExt))
                payload.put("companionVideoFilename", companionVideoFilename)
            }

            dispatchShellJs("window.onAndroidBrowserLongPress && window.onAndroidBrowserLongPress($payload);")
            return
        }

        if (kind == "svg") {
            val dataUrl = domResult.optString("dataUrl")
            if (dataUrl.isBlank()) return
            val titleSlug = domResult.optString("alt", "vector-graphic")
                .lowercase()
                .replace(Regex("[^a-z0-9]+"), "-")
                .trim('-')
                .ifEmpty { "vector-graphic" }
            val filename = SecurityUtils.sanitizeFilename("$titleSlug.svg", "svg")
            val payload = JSONObject()
                .put("kind", "image")
                .put("screenX", lastTouchScreenX)
                .put("screenY", lastTouchScreenY)
                .put("url", dataUrl)
                .put("alt", domResult.optString("alt", "SVG Vector Graphic"))
                .put("filename", filename)
                .put("extension", "svg")
                .put("mimeType", "image/svg+xml")
                .put("width", domResult.optInt("width", 0))
                .put("height", domResult.optInt("height", 0))
                .put("isAnimated", domResult.optBoolean("isAnimated", false))
                .put("mediaFormat", "svg")
                .put("referer", pageUrl)
            dispatchShellJs("window.onAndroidBrowserLongPress && window.onAndroidBrowserLongPress($payload);")
            return
        }

        if (kind == "video") {
            val videoUrl = domResult.optString("url")
            val posterUrl = domResult.optString("posterUrl")
            val lower = videoUrl.lowercase()
            val restricted = videoUrl.isBlank() ||
                lower.startsWith("blob:") ||
                lower.startsWith("mediastream:") ||
                lower.substringBefore('?').endsWith(".m3u8") ||
                lower.substringBefore('?').endsWith(".mpd")

            val ext = videoUrl.substringBefore('?').substringAfterLast('.', "").lowercase().ifEmpty { "mp4" }
            val baseName = if (!restricted) {
                SecurityUtils.sanitizeFilename(videoUrl.substringBefore('?').substringAfterLast('/'), ext)
            } else {
                SecurityUtils.sanitizeFilename(posterUrl.substringBefore('?').substringAfterLast('/').ifEmpty { "video-poster.jpg" }, "jpg")
            }

            val payload = JSONObject()
                .put("kind", "media")
                .put("screenX", lastTouchScreenX)
                .put("screenY", lastTouchScreenY)
                .put("url", if (restricted && posterUrl.isNotBlank()) posterUrl else videoUrl)
                .put("posterUrl", posterUrl)
                .put("title", domResult.optString("alt", "Video"))
                .put("filename", baseName)
                .put("extension", if (restricted) posterUrl.substringBefore('?').substringAfterLast('.', "jpg") else ext)
                .put("mimeType", if (restricted) "image/jpeg" else SecurityUtils.inferMimeFromExtension(ext))
                .put("mediaKind", "video")
                .put("isAnimated", !restricted)
                .put("mediaFormat", if (restricted) "static-image" else "video")
                .put("staticPreviewOnly", restricted)
                .put(
                    "staticPreviewReason",
                    if (restricted) "Website uses segmented/blob video streaming. Only the static poster preview can be saved directly." else ""
                )
                .put("referer", pageUrl)
            dispatchShellJs("window.onAndroidBrowserLongPress && window.onAndroidBrowserLongPress($payload);")
            return
        }

        if (kind == "link") {
            val linkUrl = domResult.optString("url")
            if (linkUrl.isBlank()) return
            val cleanExt = linkUrl.substringBefore('?').substringBefore('#').substringAfterLast('/').substringAfterLast('.', "").lowercase()
            val downloadable = cleanExt in setOf(
                "svga", "webp", "gif", "apng", "png", "jpg", "jpeg", "svg", "mp4", "webm", "mov",
                "pdf", "zip", "gz", "tar", "mp3", "wav", "m4a", "ogg"
            )
            val payload = JSONObject()
                .put("kind", "link")
                .put("screenX", lastTouchScreenX)
                .put("screenY", lastTouchScreenY)
                .put("url", linkUrl)
                .put("text", domResult.optString("text", linkUrl))
                .put("isDownloadable", downloadable)
                .put("extension", cleanExt)
                .put("referer", pageUrl)
            dispatchShellJs("window.onAndroidBrowserLongPress && window.onAndroidBrowserLongPress($payload);")
        }
    }

    private fun probeUrlWithCookies(targetUrl: String, referer: String?): JSONObject? {
        return try {
            val extraHeaders = LinkedHashMap<String, String>()
            extraHeaders["Range"] = "bytes=0-65535"
            extraHeaders["User-Agent"] = browserChromeUserAgent
            CookieManager.getInstance().getCookie(targetUrl)?.takeIf { it.isNotBlank() }?.let {
                extraHeaders["Cookie"] = it
            }
            referer?.takeIf { it.isNotBlank() }?.let { extraHeaders["Referer"] = it }

            val safe = SecurityUtils.openSafeConnectionWithRedirects(
                targetUrl,
                acceptHeader = "image/apng,image/webp,image/gif,image/svg+xml,image/*,*/*;q=0.8",
                timeoutMs = 1600,
                extraHeaders = extraHeaders
            )
            val conn = safe.connection
            if (safe.statusCode !in 200..299 && safe.statusCode != 206) {
                conn.disconnect()
                return null
            }
            val headerMime = (conn.contentType ?: "").substringBefore(';').trim().lowercase()
            val contentRange = conn.getHeaderField("Content-Range") ?: ""
            val totalFromRange = Regex("/(\\d+)$").find(contentRange)?.groupValues?.getOrNull(1)?.toLongOrNull()
            val sizeBytes = totalFromRange ?: conn.contentLengthLong.takeIf { it > 0L }
            val head = LocalApiHandler.readUpToBytes(conn.inputStream, 64 * 1024)
            conn.disconnect()

            val urlExt = safe.finalUrl.substringBefore('?').substringBefore('#').substringAfterLast('.', "").lowercase()
            val analysis = LocalApiHandler.analyzeMediaBytes(head, headerMime, urlExt)
            JSONObject()
                .put("mimeType", analysis.detectedMimeType ?: headerMime)
                .put("extension", analysis.detectedExtension ?: urlExt)
                .put("width", analysis.width ?: 0)
                .put("height", analysis.height ?: 0)
                .put("sizeBytes", sizeBytes ?: 0L)
                .put("isAnimated", analysis.isAnimated)
                .put("frameCount", analysis.frameCount ?: 0)
                .put("mediaFormat", analysis.mediaFormat)
        } catch (_: Exception) {
            null
        }
    }

    private fun enqueueNativeDownloadFromBrowser(
        url: String,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?,
        refererUrl: String?
    ) {
        val guessedName = URLUtil.guessFileName(url, contentDisposition, mimeType)
        val headersObj = JSONObject().apply {
            refererUrl?.takeIf { it.isNotBlank() }?.let { put("Referer", it) }
            userAgent?.takeIf { it.isNotBlank() }?.let { put("User-Agent", it) }
            try {
                CookieManager.getInstance().getCookie(url)?.takeIf { it.isNotBlank() }?.let {
                    put("Cookie", it)
                }
            } catch (_: Exception) {
            }
        }
        try {
            val nativeId = downloadBridge.downloadFileWithHeaders(
                url,
                guessedName,
                mimeType ?: "application/octet-stream",
                headersObj.toString()
            )
            val queuedPayload = JSONObject()
                .put("nativeDownloadId", nativeId)
                .put("url", url)
                .put("filename", guessedName)
                .put("mimeType", mimeType ?: "application/octet-stream")
            dispatchShellJs("window.onAndroidNativeDownloadQueued && window.onAndroidNativeDownloadQueued($queuedPayload);")
            showNativeToastOverlay("Downloading $guessedName...")
        } catch (e: Exception) {
            showNativeToastOverlay(e.message ?: "Download blocked by security policy.")
        }
    }

    private fun isNetworkAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val network = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(network) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        } else {
            @Suppress("DEPRECATION")
            cm.activeNetworkInfo?.isConnected == true
        }
    }

    private fun emitBrowserState(
        url: String,
        title: String,
        loading: Boolean,
        progress: Int,
        recordHistory: Boolean = false
    ) {
        val payload = JSONObject()
            .put("url", url)
            .put("title", title.ifBlank { url })
            .put("loading", loading)
            .put("progress", progress.coerceIn(0, 100))
            .put("canGoBack", browserWebView.canGoBack())
            .put("canGoForward", browserWebView.canGoForward())
            .put("recordHistory", recordHistory)
        dispatchShellJs("window.onAndroidBrowserState && window.onAndroidBrowserState($payload);")
    }

    private fun emitBrowserError(url: String, code: Int, message: String) {
        val payload = JSONObject()
            .put("url", url)
            .put("code", code)
            .put("message", message)
        dispatchShellJs("window.onAndroidBrowserError && window.onAndroidBrowserError($payload);")
    }

    private fun showNativeToastOverlay(message: String) {
        mainHandler.post {
            mainHandler.removeCallbacks(hideToastRunnable)
            nativeToastView.text = message
            nativeToastView.visibility = View.VISIBLE
            nativeToastView.bringToFront()
            mainHandler.postDelayed(hideToastRunnable, 2800)
        }
    }

    private fun dispatchShellJs(script: String) {
        mainHandler.post {
            shellWebView.evaluateJavascript(script, null)
        }
    }

    private fun dpToPx(dp: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dp.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    inner class AndroidBrowserBridge {

        @JavascriptInterface
        fun isAvailable(): Boolean = true

        @JavascriptInterface
        fun isOnline(): Boolean = isNetworkAvailable()

        @JavascriptInterface
        fun openUrl(rawUrl: String) {
            val url = rawUrl.trim()
            if (url.isEmpty()) return

            // Immediate literal/scheme security validation
            val scheme = Uri.parse(url).scheme?.lowercase() ?: ""
            if (scheme != "http" && scheme != "https") {
                emitBrowserError(url, 400, "Only http:// and https:// websites are allowed.")
                return
            }

            if (!isNetworkAvailable()) {
                mainHandler.post {
                    mainFrameErrorActive = true
                    browserWebView.visibility = View.GONE
                    emitBrowserError(
                        url,
                        -2,
                        "No internet connection detected. Check your network and tap Retry."
                    )
                }
                return
            }

            // Full SSRF / DNS safety check in background before loading into native WebView
            ioExecutor.execute {
                val check = SecurityUtils.validatePublicUrl(url)
                mainHandler.post {
                    if (!check.ok) {
                        mainFrameErrorActive = true
                        browserWebView.visibility = View.GONE
                        emitBrowserError(url, check.statusCode, check.reason ?: "URL blocked by security policy.")
                    } else {
                        mainFrameErrorActive = false
                        currentBrowserUrl = url
                        currentBrowserTitle = url
                        browserWebView.settings.cacheMode = WebSettings.LOAD_DEFAULT
                        browserWebView.loadUrl(url)
                        if (browserVisibleRequested) {
                            browserWebView.visibility = View.VISIBLE
                        }
                    }
                }
            }
        }

        @JavascriptInterface
        fun reload() {
            mainHandler.post {
                if (!isNetworkAvailable()) {
                    mainFrameErrorActive = true
                    browserWebView.visibility = View.GONE
                    emitBrowserError(
                        currentBrowserUrl,
                        -2,
                        "Device is offline. Connect to a network and tap Retry."
                    )
                    return@post
                }
                mainFrameErrorActive = false
                val target = browserWebView.url?.takeIf { it.isNotBlank() && it != "about:blank" } ?: currentBrowserUrl
                if (target.isNotBlank()) {
                    browserWebView.settings.cacheMode = WebSettings.LOAD_DEFAULT
                    if (browserWebView.url == "about:blank") {
                        browserWebView.loadUrl(target)
                    } else {
                        browserWebView.reload()
                    }
                    if (browserVisibleRequested) {
                        browserWebView.visibility = View.VISIBLE
                    }
                }
            }
        }

        @JavascriptInterface
        fun goBack(): Boolean {
            var didGo = false
            mainHandler.post {
                if (browserWebView.canGoBack()) {
                    mainFrameErrorActive = false
                    browserWebView.goBack()
                    didGo = true
                }
            }
            return didGo
        }

        @JavascriptInterface
        fun goForward(): Boolean {
            var didGo = false
            mainHandler.post {
                if (browserWebView.canGoForward()) {
                    mainFrameErrorActive = false
                    browserWebView.goForward()
                    didGo = true
                }
            }
            return didGo
        }

        @JavascriptInterface
        fun clearAndHide() {
            mainHandler.post {
                browserVisibleRequested = false
                browserWebView.visibility = View.GONE
            }
        }

        @JavascriptInterface
        fun setViewportBounds(leftCss: Float, topCss: Float, widthCss: Float, heightCss: Float, visible: Boolean) {
            mainHandler.post {
                browserVisibleRequested = visible
                if (!visible || mainFrameErrorActive || widthCss <= 2f || heightCss <= 2f) {
                    browserWebView.visibility = View.GONE
                    return@post
                }
                val density = resources.displayMetrics.density.coerceAtLeast(1f)
                val lp = (browserWebView.layoutParams as? FrameLayout.LayoutParams)
                    ?: FrameLayout.LayoutParams(0, 0)
                lp.leftMargin = (leftCss * density).toInt().coerceAtLeast(0)
                lp.topMargin = (topCss * density).toInt().coerceAtLeast(0)
                lp.width = (widthCss * density).toInt().coerceAtLeast(1)
                lp.height = (heightCss * density).toInt().coerceAtLeast(1)
                lp.gravity = Gravity.TOP or Gravity.START
                browserWebView.layoutParams = lp
                browserWebView.visibility = View.VISIBLE
                nativeToastView.bringToFront()
            }
        }

        @JavascriptInterface
        fun showToast(message: String) {
            if (message.isNotBlank()) {
                showNativeToastOverlay(message)
            }
        }

        @JavascriptInterface
        fun detectLiveDomMedia() {
            mainHandler.post {
                val script = """
                    (function() {
                      try {
                        var abs = function(u) {
                          if (!u) return '';
                          try { return new URL(u, location.href).toString(); } catch(e) { return u; }
                        };
                        var images = [];
                        var seenImg = {};
                        document.querySelectorAll('img').forEach(function(im) {
                          var raw = abs(im.currentSrc || im.getAttribute('src') || '');
                          if (!raw || raw.indexOf('/brand/faces/') !== -1) return;
                          var best = abs(im.getAttribute('data-gif') || im.getAttribute('data-webp') || im.getAttribute('data-original') || '') || raw;
                          if (seenImg[best] || images.length >= 40) return;
                          seenImg[best] = true;
                          images.push({
                            url: best,
                            alt: im.getAttribute('alt') || document.title || 'Page image',
                            width: im.naturalWidth || 0,
                            height: im.naturalHeight || 0
                          });
                        });
                        document.querySelectorAll('[style*="background-image"]').forEach(function(el) {
                          if (images.length >= 45) return;
                          var bg = window.getComputedStyle(el).backgroundImage || '';
                          var m = bg.match(/url\(\s*["']?([^"')]+)["']?\s*\)/i);
                          if (!m || !m[1] || m[1].indexOf('data:') === 0) return;
                          var u = abs(m[1]);
                          var r = el.getBoundingClientRect();
                          if (!seenImg[u] && r.width >= 40 && r.height >= 40) {
                            seenImg[u] = true;
                            images.push({ url: u, alt: document.title || 'Background Image', width: Math.round(r.width), height: Math.round(r.height) });
                          }
                        });
                        var svgs = [];
                        document.querySelectorAll('svg').forEach(function(svg) {
                          var r = svg.getBoundingClientRect();
                          if (r.width < 40 || r.height < 40 || svgs.length >= 12) return;
                          var clone = svg.cloneNode(true);
                          if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
                          var xml = new XMLSerializer().serializeToString(clone);
                          var isAnim = /<animate|<animateTransform|<animateMotion|<set\b|@keyframes|animation:|<script/i.test(xml);
                          if (isAnim || r.width >= 80) {
                            svgs.push({
                              dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml),
                              isAnimated: isAnim,
                              width: Math.round(r.width),
                              height: Math.round(r.height),
                              alt: svg.getAttribute('aria-label') || 'SVG Graphic'
                            });
                          }
                        });
                        var videos = [];
                        var seenVid = {};
                        document.querySelectorAll('video').forEach(function(v) {
                          var src = abs(v.currentSrc || v.getAttribute('src') || (v.querySelector('source') && v.querySelector('source').getAttribute('src')) || '');
                          var poster = abs(v.getAttribute('poster') || '');
                          if (src) seenVid[src] = true;
                          if (src || poster) videos.push({ url: src, posterUrl: poster, title: v.getAttribute('title') || 'Video' });
                        });
                        (window.__ubCapturedMedia || []).forEach(function(u) {
                          if (!seenVid[u] && /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(u)) {
                            seenVid[u] = true;
                            videos.push({ url: u, posterUrl: '', title: document.title || 'Preview Video' });
                          }
                        });
                        try {
                          (performance.getEntriesByType('resource') || []).forEach(function(r) {
                            var u = r && r.name;
                            if (u && !seenVid[u] && /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(u)) {
                              seenVid[u] = true;
                              videos.push({ url: u, posterUrl: '', title: document.title || 'Preview Video' });
                            }
                          });
                        } catch(e) {}
                        return JSON.stringify({ pageUrl: location.href, title: document.title, images: images, svgs: svgs, videos: videos });
                      } catch(e) {
                        return JSON.stringify({ pageUrl: location.href, images: [], svgs: [], videos: [] });
                      }
                    })();
                """.trimIndent()
                browserWebView.evaluateJavascript(script) { raw ->
                    try {
                        val payload = JSONObject(org.json.JSONTokener(raw).nextValue().toString())
                        dispatchShellJs("window.onAndroidBrowserMediaSnapshot && window.onAndroidBrowserMediaSnapshot($payload);")
                    } catch (_: Exception) {
                        // Ignore snapshot error
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        shellWebView.onResume()
        browserWebView.onResume()
    }

    override fun onPause() {
        browserWebView.onPause()
        shellWebView.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        shellWebView.saveState(outState)
        val browserBundle = Bundle()
        browserWebView.saveState(browserBundle)
        outState.putBundle("browser_webview_state", browserBundle)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        downloadBridge.destroy()
        ioExecutor.shutdownNow()
        browserWebView.destroy()
        shellWebView.destroy()
        super.onDestroy()
    }
}
