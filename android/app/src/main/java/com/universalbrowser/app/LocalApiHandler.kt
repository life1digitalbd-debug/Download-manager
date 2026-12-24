package com.universalbrowser.app

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceResponse
import org.json.JSONArray
import org.json.JSONObject
import org.jsoup.Jsoup
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import kotlin.math.min

object LocalApiHandler {

    private const val MAX_PROBE_BYTES = 64 * 1024
    private const val MAX_ANIM_FRAME_PROBE_BYTES = 4 * 1024 * 1024

    private val downloadableExtensions = setOf(
        "mp4", "webm", "mov", "ogv", "m4v", "mkv", "mp3", "wav", "ogg", "m4a",
        "pdf", "zip", "gz", "tar", "jpg", "jpeg", "png", "apng", "webp", "gif", "svg", "avif",
        "svga", "csv", "json", "txt", "md", "doc", "docx", "xls", "xlsx", "ppt", "pptx"
    )

    private val imageExtensions = setOf("jpg", "jpeg", "png", "apng", "webp", "gif", "svg", "avif", "bmp", "ico")
    private val videoExtensions = setOf("mp4", "webm", "mov", "ogv", "m4v", "mkv")

    internal data class MediaAnalysis(
        val detectedMimeType: String? = null,
        val detectedExtension: String? = null,
        val width: Int? = null,
        val height: Int? = null,
        val isAnimated: Boolean = false,
        val frameCount: Int? = null,
        val mediaFormat: String = "unknown"
    )

    private data class MediaProbeResult(
        val finalUrl: String,
        val mimeType: String,
        val extension: String,
        val filename: String? = null,
        val sizeBytes: Long? = null,
        val width: Int? = null,
        val height: Int? = null,
        val isAnimated: Boolean = false,
        val frameCount: Int? = null,
        val mediaFormat: String = "unknown",
        val accessRestricted: Boolean = false,
        val statusCode: Int? = null
    )

    fun handle(
        context: Context,
        uri: Uri,
        requestHeaders: Map<String, String> = emptyMap()
    ): WebResourceResponse? {
        val path = uri.path ?: return null
        if (!path.startsWith("/api/")) return null

        return try {
            when {
                path == "/api/health" -> jsonResponse(
                    200,
                    JSONObject().put("ok", true).put("timestamp", System.currentTimeMillis())
                )
                path.startsWith("/api/sample/") -> handleSample(
                    context,
                    path.removePrefix("/api/sample/"),
                    requestHeaders
                )
                path == "/api/search" -> handleSearch(uri.getQueryParameter("q") ?: "")
                path == "/api/inspect" -> handleInspect(context, uri.getQueryParameter("url") ?: "")
                path == "/api/image-preview" -> handleImagePreview(uri.getQueryParameter("url") ?: "")
                path == "/api/video-preview" -> handleVideoPreview(uri.getQueryParameter("url") ?: "", requestHeaders)
                path == "/api/media-bytes" -> handleMediaBytes(uri.getQueryParameter("url") ?: "", uri.getQueryParameter("referer"))
                path == "/api/svga/extract-audio" -> jsonResponse(200, JSONObject().put("hasAudio", false))
                else -> jsonResponse(404, JSONObject().put("error", "API endpoint not found."))
            }
        } catch (e: SecurityHttpException) {
            jsonResponse(e.statusCode, JSONObject().put("error", e.message))
        } catch (e: Exception) {
            jsonResponse(502, JSONObject().put("error", e.message ?: "Request failed."))
        }
    }

    private fun findHeader(headers: Map<String, String>, name: String): String? {
        for ((k, v) in headers) {
            if (k.equals(name, ignoreCase = true)) return v
        }
        return null
    }

    private fun handleSample(
        context: Context,
        assetName: String,
        requestHeaders: Map<String, String>
    ): WebResourceResponse {
        if (assetName == "portal") {
            return WebResourceResponse(
                "text/html",
                "utf-8",
                200,
                "OK",
                mapOf("Cache-Control" to "no-cache"),
                ByteArrayInputStream(SampleAssets.portalHtml.toByteArray(Charsets.UTF_8))
            )
        }
        val asset = SampleAssets.getAsset(context, assetName)
            ?: return jsonResponse(404, JSONObject().put("error", "Sample asset not found."))

        val totalSize = asset.bytes.size
        val rangeHeader = findHeader(requestHeaders, "Range")
        if (!rangeHeader.isNullOrBlank()) {
            val match = Regex("bytes=(\\d*)-(\\d*)").find(rangeHeader)
            if (match != null) {
                val startStr = match.groupValues[1]
                val endStr = match.groupValues[2]
                val start = if (startStr.isEmpty()) 0 else (startStr.toIntOrNull() ?: 0)
                val end = if (endStr.isEmpty()) (totalSize - 1) else min(totalSize - 1, endStr.toIntOrNull() ?: (totalSize - 1))
                if (start in 0 until totalSize && start <= end) {
                    val chunk = asset.bytes.copyOfRange(start, end + 1)
                    return WebResourceResponse(
                        asset.mimeType,
                        null,
                        206,
                        "Partial Content",
                        mapOf(
                            "Accept-Ranges" to "bytes",
                            "Content-Range" to "bytes $start-$end/$totalSize",
                            "Content-Length" to chunk.size.toString(),
                            "X-Original-Mime-Type" to asset.mimeType,
                            "X-Content-Type-Options" to "nosniff",
                            "Cache-Control" to "public, max-age=3600"
                        ),
                        ByteArrayInputStream(chunk)
                    )
                }
            }
        }

        return WebResourceResponse(
            asset.mimeType,
            null,
            200,
            "OK",
            mapOf(
                "Accept-Ranges" to "bytes",
                "Content-Length" to totalSize.toString(),
                "X-Original-Mime-Type" to asset.mimeType,
                "X-Content-Type-Options" to "nosniff",
                "Cache-Control" to "public, max-age=3600"
            ),
            ByteArrayInputStream(asset.bytes)
        )
    }

    private fun handleSearch(rawQuery: String): WebResourceResponse {
        val query = rawQuery.trim()
        if (query.isEmpty() || query.length > 300) {
            return jsonResponse(400, JSONObject().put("error", "Please enter a valid search query."))
        }

        val results = JSONArray()
        try {
            val encoded = URLEncoder.encode(query, "UTF-8")
            val wikiResult = SecurityUtils.openSafeConnectionWithRedirects(
                "https://en.wikipedia.org/w/api.php?action=opensearch&search=$encoded&limit=8&namespace=0&format=json",
                acceptHeader = "application/json",
                timeoutMs = 5000
            )
            if (wikiResult.statusCode == 200) {
                val body = wikiResult.connection.inputStream.bufferedReader().use { it.readText() }
                wikiResult.connection.disconnect()
                val arr = JSONArray(body)
                val titles = arr.optJSONArray(1) ?: JSONArray()
                val snippets = arr.optJSONArray(2) ?: JSONArray()
                val urls = arr.optJSONArray(3) ?: JSONArray()
                for (i in 0 until urls.length()) {
                    val url = urls.optString(i)
                    if (url.isNotEmpty()) {
                        results.put(
                            JSONObject()
                                .put("title", titles.optString(i, url))
                                .put("url", url)
                                .put("snippet", snippets.optString(i).ifEmpty { "Wikipedia encyclopedia article" })
                                .put("source", "Wikipedia")
                        )
                    }
                }
            } else {
                wikiResult.connection.disconnect()
            }
        } catch (_: Exception) {
            // Fall back cleanly to direct search links
        }

        val encoded = URLEncoder.encode(query, "UTF-8")
        results.put(
            JSONObject()
                .put("title", "Search DuckDuckGo for \"$query\"")
                .put("url", "https://duckduckgo.com/?q=$encoded")
                .put("snippet", "Open live web search results on DuckDuckGo.")
                .put("source", "DuckDuckGo Web")
        )
        results.put(
            JSONObject()
                .put("title", "Search Wikimedia Commons for \"$query\"")
                .put("url", "https://commons.wikimedia.org/w/index.php?search=$encoded&title=Special:MediaSearch&type=image")
                .put("snippet", "Browse publicly licensed images and media files.")
                .put("source", "Wikimedia Commons")
        )

        return jsonResponse(200, JSONObject().put("query", query).put("results", results))
    }

    private fun handleInspect(context: Context, rawUrl: String): WebResourceResponse {
        val trimmed = rawUrl.trim()
        if (trimmed == "/api/sample/portal" || trimmed == "sample://portal") {
            val parsed = parseHtmlToJson(
                SampleAssets.portalHtml,
                "https://sample.local/api/sample/portal",
                "/api/sample/portal",
                "/api/sample/portal",
                200,
                "text/html; charset=utf-8",
                embeddable = true,
                embedBlockedReason = null,
                allowSampleRelative = true
            )
            enrichInspectedMedia(context, parsed)
            return jsonResponse(200, parsed)
        }

        if (trimmed.startsWith("/api/sample/")) {
            val probe = probeMediaUrl(context, trimmed)
                ?: return jsonResponse(404, JSONObject().put("error", "Sample asset not found."))
            val category = SecurityUtils.categorizeFile(probe.mimeType, probe.extension)
            val filename = probe.filename ?: trimmed.substringAfterLast('/')
            val images = JSONArray()
            if (category == "image") {
                images.put(
                    JSONObject()
                        .put("id", "direct_img")
                        .put("url", trimmed)
                        .put("alt", filename)
                        .apply {
                            probe.width?.let { put("width", it) }
                            probe.height?.let { put("height", it) }
                            probe.sizeBytes?.let { put("sizeBytes", it) }
                            probe.frameCount?.let { put("frameCount", it) }
                        }
                        .put("mimeType", probe.mimeType)
                        .put("extension", probe.extension)
                        .put("sourceTag", "img")
                        .put("filename", filename)
                        .put("isAnimated", probe.isAnimated)
                        .put("mediaFormat", probe.mediaFormat)
                )
            }
            val mediaFiles = JSONArray().put(
                JSONObject()
                    .put("id", "direct_media")
                    .put("url", trimmed)
                    .put("title", filename)
                    .put("kind", category)
                    .put("mimeType", probe.mimeType)
                    .put("extension", probe.extension)
                    .apply {
                        probe.sizeBytes?.let { put("sizeBytes", it) }
                        probe.frameCount?.let { put("frameCount", it) }
                    }
                    .put("filename", filename)
                    .put("isAnimated", probe.isAnimated)
                    .put("mediaFormat", probe.mediaFormat)
            )
            val directFileInfo = JSONObject()
                .put("filename", filename)
                .put("mimeType", probe.mimeType)
                .apply {
                    probe.sizeBytes?.let { put("sizeBytes", it) }
                    probe.frameCount?.let { put("frameCount", it) }
                    probe.width?.let { put("width", it) }
                    probe.height?.let { put("height", it) }
                }
                .put("supportsRange", true)
                .put("extension", probe.extension)
                .put("category", category)
                .put("isAnimated", probe.isAnimated)
                .put("mediaFormat", probe.mediaFormat)

            return jsonResponse(
                200,
                JSONObject()
                    .put("requestedUrl", trimmed)
                    .put("finalUrl", trimmed)
                    .put("statusCode", 200)
                    .put("contentType", probe.mimeType)
                    .put("embeddable", false)
                    .put("title", filename)
                    .put("description", "Direct $category sample resource (${probe.mimeType})")
                    .put("isDirectFile", true)
                    .put("directFileInfo", directFileInfo)
                    .put("readerBlocks", JSONArray())
                    .put("images", images)
                    .put("mediaFiles", mediaFiles)
                    .put("links", JSONArray())
                    .put("fetchedAt", System.currentTimeMillis())
            )
        }

        val safe = SecurityUtils.openSafeConnectionWithRedirects(
            trimmed,
            acceptHeader = "text/html,application/xhtml+xml,application/xml;q=0.9,image/apng,image/webp,image/gif,image/*,video/*,*/*;q=0.8",
            timeoutMs = 12000
        )
        val conn = safe.connection
        val status = safe.statusCode
        val contentType = (conn.contentType ?: "application/octet-stream").lowercase(Locale.US)
        val xfo = (conn.getHeaderField("X-Frame-Options") ?: "").uppercase(Locale.US)
        val csp = conn.getHeaderField("Content-Security-Policy") ?: ""

        var embeddable = true
        var embedReason: String? = null
        if (xfo.contains("DENY")) {
            embeddable = false
            embedReason = "Website sets X-Frame-Options: DENY."
        } else if (xfo.contains("SAMEORIGIN")) {
            embeddable = false
            embedReason = "Website sets X-Frame-Options: SAMEORIGIN."
        } else if (csp.contains("frame-ancestors", ignoreCase = true) && !csp.contains("frame-ancestors *", ignoreCase = true)) {
            embeddable = false
            embedReason = "Website sets Content-Security-Policy frame-ancestors restrictions."
        }

        if (status in listOf(401, 403, 407, 451)) {
            conn.disconnect()
            val payload = JSONObject()
                .put("requestedUrl", trimmed)
                .put("finalUrl", safe.finalUrl)
                .put("statusCode", status)
                .put("contentType", contentType)
                .put("embeddable", false)
                .put("embedBlockedReason", embedReason)
                .put("accessRestricted", true)
                .put(
                    "accessRestrictionReason",
                    if (status == 401 || status == 407)
                        "This resource requires authentication. Access credentials are not bypassed."
                    else
                        "The destination website returned HTTP $status and restricts automated access."
                )
                .put("title", URL(safe.finalUrl).host)
                .put("description", "")
                .put("isDirectFile", false)
                .put("readerBlocks", JSONArray())
                .put("images", JSONArray())
                .put("mediaFiles", JSONArray())
                .put("links", JSONArray())
                .put("fetchedAt", System.currentTimeMillis())
            return jsonResponse(200, payload)
        }

        if (status !in 200..299) {
            conn.disconnect()
            return jsonResponse(if (status >= 400) status else 502, JSONObject().put("error", "Destination server returned HTTP $status."))
        }

        val isHtml = contentType.contains("text/html") || contentType.contains("application/xhtml+xml")
        if (!isHtml) {
            val contentLength = conn.contentLengthLong.takeIf { it > 0 }
            val acceptRanges = (conn.getHeaderField("Accept-Ranges") ?: "").lowercase(Locale.US).contains("bytes")
            val cdName = parseContentDispositionFilename(conn.getHeaderField("Content-Disposition"))
            val cleanHeaderMime = contentType.substringBefore(';').trim().lowercase(Locale.US)
            val urlBase = URL(safe.finalUrl).path.substringAfterLast('/').ifEmpty { "download" }
            val urlExt = getCleanExtension(safe.finalUrl)
            var headBytes = readUpToBytes(conn.inputStream, MAX_PROBE_BYTES)
            var analysis = analyzeMediaBytes(headBytes, cleanHeaderMime, urlExt)
            if (headBytes.size == MAX_PROBE_BYTES &&
                (analysis.mediaFormat == "animated-webp" || analysis.mediaFormat == "animated-gif") &&
                (contentLength == null || contentLength <= MAX_ANIM_FRAME_PROBE_BYTES)
            ) {
                val tail = readUpToBytes(conn.inputStream, MAX_ANIM_FRAME_PROBE_BYTES - MAX_PROBE_BYTES)
                if (tail.isNotEmpty()) {
                    headBytes = headBytes + tail
                    analysis = analyzeMediaBytes(headBytes, cleanHeaderMime, urlExt)
                }
            }
            conn.disconnect()

            val effectiveUpstreamMime = analysis.detectedMimeType
                ?: if (cleanHeaderMime.isNotEmpty() && cleanHeaderMime != "application/octet-stream") cleanHeaderMime else "application/octet-stream"

            val (filename, ext, finalMime) = SecurityUtils.resolvePreservedFilename(
                "",
                cdName,
                urlBase,
                effectiveUpstreamMime,
                signatureVerified = analysis.detectedMimeType != null
            )
            val resolvedExt = ext.ifEmpty { analysis.detectedExtension ?: "bin" }
            val category = SecurityUtils.categorizeFile(finalMime, resolvedExt)

            val images = JSONArray()
            if (category == "image") {
                images.put(
                    JSONObject()
                        .put("id", "direct_img")
                        .put("url", safe.finalUrl)
                        .put("alt", filename)
                        .apply {
                            analysis.width?.let { put("width", it) }
                            analysis.height?.let { put("height", it) }
                            contentLength?.let { put("sizeBytes", it) }
                            analysis.frameCount?.let { put("frameCount", it) }
                        }
                        .put("mimeType", finalMime)
                        .put("extension", resolvedExt)
                        .put("sourceTag", "img")
                        .put("filename", filename)
                        .put("isAnimated", analysis.isAnimated)
                        .put("mediaFormat", analysis.mediaFormat)
                )
            }
            val mediaFiles = JSONArray().put(
                JSONObject()
                    .put("id", "direct_media")
                    .put("url", safe.finalUrl)
                    .put("title", filename)
                    .put("kind", category)
                    .put("mimeType", finalMime)
                    .put("extension", resolvedExt)
                    .apply {
                        contentLength?.let { put("sizeBytes", it) }
                        analysis.frameCount?.let { put("frameCount", it) }
                    }
                    .put("filename", filename)
                    .put("isAnimated", analysis.isAnimated)
                    .put("mediaFormat", analysis.mediaFormat)
            )
            val directFileInfo = JSONObject()
                .put("filename", filename)
                .put("mimeType", finalMime)
                .apply {
                    contentLength?.let { put("sizeBytes", it) }
                    analysis.frameCount?.let { put("frameCount", it) }
                    analysis.width?.let { put("width", it) }
                    analysis.height?.let { put("height", it) }
                }
                .put("supportsRange", acceptRanges)
                .put("extension", resolvedExt)
                .put("category", category)
                .put("isAnimated", analysis.isAnimated)
                .put("mediaFormat", analysis.mediaFormat)

            return jsonResponse(
                200,
                JSONObject()
                    .put("requestedUrl", trimmed)
                    .put("finalUrl", safe.finalUrl)
                    .put("statusCode", status)
                    .put("contentType", finalMime)
                    .put("embeddable", embeddable)
                    .apply { if (embedReason != null) put("embedBlockedReason", embedReason) }
                    .put("title", filename)
                    .put("description", "Direct $category resource ($finalMime)")
                    .put("isDirectFile", true)
                    .put("directFileInfo", directFileInfo)
                    .put("readerBlocks", JSONArray())
                    .put("images", images)
                    .put("mediaFiles", mediaFiles)
                    .put("links", JSONArray())
                    .put("fetchedAt", System.currentTimeMillis())
            )
        }

        val html = conn.inputStream.bufferedReader().use { reader ->
            val buf = CharArray(8192)
            val sb = StringBuilder()
            while (sb.length < 2_000_000) {
                val n = reader.read(buf)
                if (n <= 0) break
                sb.append(buf, 0, n)
            }
            sb.toString()
        }
        conn.disconnect()

        val parsed = parseHtmlToJson(
            html,
            safe.finalUrl,
            trimmed,
            safe.finalUrl,
            status,
            contentType,
            embeddable,
            embedReason,
            allowSampleRelative = false
        )
        enrichInspectedMedia(context, parsed)
        return jsonResponse(200, parsed)
    }

    private fun handleImagePreview(rawUrl: String): WebResourceResponse {
        val safe = SecurityUtils.openSafeConnectionWithRedirects(
            rawUrl.trim(),
            acceptHeader = "image/apng,image/webp,image/gif,image/avif,image/png,image/jpeg,image/svg+xml,image/*;q=0.8",
            timeoutMs = 12000
        )
        val conn = safe.connection
        if (safe.statusCode !in 200..299) {
            conn.disconnect()
            return jsonResponse(safe.statusCode, JSONObject().put("error", "Image server returned HTTP ${safe.statusCode}"))
        }
        val contentType = (conn.contentType ?: "").substringBefore(';').trim().lowercase(Locale.US)
        val isGeneric = contentType.isEmpty() || contentType == "application/octet-stream" || contentType == "binary/octet-stream"
        if (!contentType.startsWith("image/") && !isGeneric) {
            conn.disconnect()
            return jsonResponse(415, JSONObject().put("error", "Unsupported image content type."))
        }

        var resolvedMime = contentType
        var bodyStream: InputStream = conn.inputStream
        if (!contentType.startsWith("image/")) {
            val head = readUpToBytes(bodyStream, MAX_PROBE_BYTES)
            val analysis = analyzeMediaBytes(head, contentType, getCleanExtension(safe.finalUrl))
            val detected = analysis.detectedMimeType
            if (detected == null || !detected.startsWith("image/")) {
                conn.disconnect()
                return jsonResponse(415, JSONObject().put("error", "URL did not return a supported image."))
            }
            resolvedMime = detected
            bodyStream = java.io.SequenceInputStream(ByteArrayInputStream(head), bodyStream)
        }

        val headers = HashMap<String, String>()
        headers["X-Original-Mime-Type"] = resolvedMime
        headers["X-Content-Type-Options"] = "nosniff"
        headers["Cache-Control"] = "private, max-age=300"
        if (resolvedMime == "image/svg+xml") {
            headers["Content-Security-Policy"] = "sandbox"
        }
        return WebResourceResponse(
            resolvedMime,
            null,
            200,
            "OK",
            headers,
            bodyStream
        )
    }

    private fun handleMediaBytes(rawUrl: String, referer: String?): WebResourceResponse {
        val extraHeaders = HashMap<String, String>()
        if (!referer.isNullOrBlank() && (referer.startsWith("http://") || referer.startsWith("https://"))) {
            extraHeaders["Referer"] = referer
        }
        val safe = SecurityUtils.openSafeConnectionWithRedirects(
            rawUrl.trim(),
            acceptHeader = "image/apng,image/webp,image/gif,image/avif,image/png,image/jpeg,image/svg+xml,application/x-svga,*/*;q=0.8",
            timeoutMs = 20000,
            extraHeaders = extraHeaders
        )
        val conn = safe.connection
        if (safe.statusCode in listOf(401, 403, 407, 451)) {
            conn.disconnect()
            return jsonResponse(safe.statusCode, JSONObject().put("error", "This resource is access-restricted."))
        }
        if (safe.statusCode !in 200..299) {
            conn.disconnect()
            return jsonResponse(safe.statusCode, JSONObject().put("error", "Media server returned HTTP ${safe.statusCode}"))
        }
        val upstreamMime = (conn.contentType ?: "application/octet-stream").substringBefore(';').trim().lowercase(Locale.US)
        val urlExt = getCleanExtension(safe.finalUrl)
        if (!SecurityUtils.isAllowedDownloadContentType(upstreamMime, urlExt)) {
            conn.disconnect()
            return jsonResponse(415, JSONObject().put("error", "Executable file types are blocked for security."))
        }
        val head = readUpToBytes(conn.inputStream, MAX_PROBE_BYTES)
        val analysis = analyzeMediaBytes(head, upstreamMime, urlExt)
        val resolvedMime = analysis.detectedMimeType ?: upstreamMime.ifEmpty { "application/octet-stream" }
        val bodyStream = java.io.SequenceInputStream(ByteArrayInputStream(head), conn.inputStream)
        val headers = HashMap<String, String>()
        headers["X-Content-Type-Options"] = "nosniff"
        headers["Cache-Control"] = "private, max-age=120"
        return WebResourceResponse(resolvedMime, null, 200, "OK", headers, bodyStream)
    }

    private fun handleVideoPreview(
        rawUrl: String,
        requestHeaders: Map<String, String>
    ): WebResourceResponse {
        val extraHeaders = HashMap<String, String>()
        val rangeReq = findHeader(requestHeaders, "Range")
        rangeReq?.let { extraHeaders["Range"] = it }

        val safe = SecurityUtils.openSafeConnectionWithRedirects(
            rawUrl.trim(),
            acceptHeader = "video/mp4,video/webm,video/ogg,video/*;q=0.8",
            timeoutMs = 15000,
            extraHeaders = extraHeaders
        )
        val conn = safe.connection
        if (safe.statusCode !in 200..299 && safe.statusCode != 206) {
            conn.disconnect()
            return jsonResponse(safe.statusCode, JSONObject().put("error", "Video server returned HTTP ${safe.statusCode}"))
        }
        val contentType = (conn.contentType ?: "").substringBefore(';').trim().lowercase(Locale.US)
        val urlExt = getCleanExtension(safe.finalUrl)
        val isGeneric = contentType.isEmpty() || contentType == "application/octet-stream" || contentType == "binary/octet-stream"
        if (!contentType.startsWith("video/") && !isGeneric) {
            conn.disconnect()
            return jsonResponse(415, JSONObject().put("error", "Destination did not return a direct video stream."))
        }

        var resolvedMime = contentType
        var bodyStream: InputStream = conn.inputStream
        if (!contentType.startsWith("video/")) {
            val fromExt = SecurityUtils.inferMimeFromExtension(urlExt)
            if (fromExt.startsWith("video/")) {
                resolvedMime = fromExt
            } else if (rangeReq == null) {
                val head = readUpToBytes(bodyStream, MAX_PROBE_BYTES)
                val analysis = analyzeMediaBytes(head, contentType, urlExt)
                val detected = analysis.detectedMimeType
                if (detected == null || !detected.startsWith("video/")) {
                    conn.disconnect()
                    return jsonResponse(415, JSONObject().put("error", "Destination did not return a direct video stream."))
                }
                resolvedMime = detected
                bodyStream = java.io.SequenceInputStream(ByteArrayInputStream(head), bodyStream)
            } else {
                conn.disconnect()
                return jsonResponse(415, JSONObject().put("error", "Destination did not return a direct video stream."))
            }
        }

        val headers = HashMap<String, String>()
        headers["X-Original-Mime-Type"] = resolvedMime
        headers["X-Content-Type-Options"] = "nosniff"
        conn.getHeaderField("Accept-Ranges")?.let { headers["Accept-Ranges"] = it }
        conn.getHeaderField("Content-Range")?.let { headers["Content-Range"] = it }
        if (conn.contentLengthLong > 0) {
            headers["Content-Length"] = conn.contentLengthLong.toString()
        }
        val reason = if (safe.statusCode == 206) "Partial Content" else "OK"
        return WebResourceResponse(
            resolvedMime,
            null,
            safe.statusCode,
            reason,
            headers,
            bodyStream
        )
    }

    private fun resolveCandidateUrl(raw: String?, baseUrl: String, allowSample: Boolean): String? {
        val trimmed = raw?.trim() ?: return null
        if (trimmed.isEmpty() ||
            trimmed.startsWith("data:") ||
            trimmed.startsWith("blob:") ||
            trimmed.startsWith("mediastream:") ||
            trimmed.startsWith("javascript:") ||
            trimmed.startsWith("mailto:") ||
            trimmed.startsWith("tel:") ||
            trimmed.startsWith("#")
        ) return null
        if (allowSample && trimmed.startsWith("/api/sample/")) return trimmed
        return try {
            val resolved = URL(URL(baseUrl), trimmed)
            if (resolved.protocol == "http" || resolved.protocol == "https") resolved.toString() else null
        } catch (_: Exception) {
            null
        }
    }

    private fun pickBestSrcsetUrl(srcset: String?, baseUrl: String, allowSample: Boolean): String? {
        if (srcset.isNullOrBlank()) return null
        val candidates = srcset.split(',')
            .map { it.trim().split(Regex("\\s+")) }
            .filter { it.isNotEmpty() && it[0].isNotBlank() }
            .map { parts ->
                val descriptor = parts.getOrNull(1) ?: "1x"
                val score = when {
                    descriptor.endsWith("w") -> descriptor.dropLast(1).toIntOrNull() ?: 1
                    descriptor.endsWith("x") -> ((descriptor.dropLast(1).toFloatOrNull() ?: 1f) * 1000).toInt()
                    else -> 1
                }
                parts[0] to score
            }
            .sortedByDescending { it.second }

        for ((urlPart, _) in candidates) {
            resolveCandidateUrl(urlPart, baseUrl, allowSample)?.let { return it }
        }
        return null
    }

    private fun getCleanExtension(url: String): String {
        val clean = url.substringBefore('?').substringBefore('#')
        val name = clean.substringAfterLast('/', "")
        val dot = name.lastIndexOf('.')
        if (dot < 0) return ""
        return name.substring(dot + 1).lowercase(Locale.US)
    }

    private fun inferInitialFormatFromExtension(ext: String, explicitMime: String = ""): Pair<String, Boolean> {
        val cleanMime = explicitMime.substringBefore(';').trim().lowercase(Locale.US)
        return when {
            cleanMime == "image/apng" || ext == "apng" -> "apng" to true
            cleanMime == "image/gif" || ext == "gif" -> "animated-gif" to true
            cleanMime == "image/webp" || ext == "webp" -> "static-webp" to false
            cleanMime.startsWith("video/") || videoExtensions.contains(ext) -> "video" to true
            cleanMime == "image/svg+xml" || ext == "svg" -> "svg" to false
            cleanMime.startsWith("image/") || imageExtensions.contains(ext) -> "static-image" to false
            else -> "unknown" to false
        }
    }

    private fun looksLikePlaceholderOrThumbnailUrl(rawUrl: String): Boolean {
        return Regex("(?:^|[/_.-])(blank|spacer|placeholder|pixel|1x1|loading|spinner|lqip|blur|lazy|default[-_]thumb|thumb(?:nail)?s?)(?:[/_.-]|$)", RegexOption.IGNORE_CASE)
            .containsMatchIn(rawUrl)
    }

    private fun looksLikeHtmlViewerRoute(rawUrl: String): Boolean {
        return try {
            val clean = (if (rawUrl.startsWith("/")) URL(URL("https://sample.local"), rawUrl) else URL(rawUrl)).path.lowercase(Locale.US)
            Regex("/(?:wiki/)?(?:file|image|media|special|category):", RegexOption.IGNORE_CASE).containsMatchIn(clean) ||
                clean.contains("/blob/")
        } catch (_: Exception) {
            false
        }
    }

    private fun checkSegmentedOrEphemeralStream(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val lower = raw.trim().lowercase(Locale.US)
        if (lower.startsWith("blob:") || lower.startsWith("mediastream:")) {
            return "Website streams this video via an internal browser blob/MediaSource URL; only the static preview poster is directly exposed."
        }
        val clean = lower.substringBefore('?').substringBefore('#')
        if (clean.endsWith(".m3u8") || clean.endsWith(".mpd")) {
            return "Website delivers this video as a segmented HLS/DASH manifest rather than a direct MP4/WebM file; only the static preview image is directly downloadable."
        }
        return null
    }

    private fun parseHtmlToJson(
        html: String,
        baseUrl: String,
        requestedUrl: String,
        finalUrl: String,
        statusCode: Int,
        contentType: String,
        embeddable: Boolean,
        embedBlockedReason: String?,
        allowSampleRelative: Boolean
    ): JSONObject {
        val doc = Jsoup.parse(html, baseUrl)
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")?.trim()
            ?.takeIf { it.isNotEmpty() } ?: doc.title().ifEmpty { finalUrl }
        val description = doc.selectFirst("meta[name=description]")?.attr("content")?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("meta[property=og:description]")?.attr("content")?.trim() ?: ""

        val readerBlocks = JSONArray()
        val scope = doc.selectFirst("main, article, [role=main]") ?: doc.body()
        scope?.select("h1, h2, h3, h4, p, blockquote, ul, ol")?.forEach { el ->
            if (readerBlocks.length() >= 60) return@forEach
            if (el.parents().any { it.tagName() in setOf("nav", "footer", "script", "style", "noscript") }) return@forEach
            val tag = el.tagName().lowercase(Locale.US)
            if (tag == "ul" || tag == "ol") {
                val items = JSONArray()
                el.select("> li").forEach { li ->
                    val t = li.text().trim()
                    if (t.isNotEmpty() && items.length() < 20) items.put(t)
                }
                if (items.length() > 0) {
                    readerBlocks.put(JSONObject().put("type", "list").put("items", items))
                }
            } else {
                val text = el.text().trim()
                if (text.length >= 2) {
                    when {
                        tag.startsWith("h") -> readerBlocks.put(
                            JSONObject().put("type", "heading").put("level", tag.drop(1).toIntOrNull() ?: 2).put("text", text)
                        )
                        tag == "blockquote" -> readerBlocks.put(JSONObject().put("type", "quote").put("text", text))
                        else -> readerBlocks.put(JSONObject().put("type", "paragraph").put("text", text))
                    }
                }
            }
        }

        val images = JSONArray()
        val seenImages = HashSet<String>()
        fun pushImg(
            url: String?,
            alt: String,
            sourceTag: String,
            w: Int? = null,
            h: Int? = null,
            thumbnailUrl: String? = null,
            companionVideoUrl: String? = null,
            companionVideoFilename: String? = null,
            staticPreviewOnly: Boolean = false,
            staticPreviewReason: String? = null
        ): JSONObject? {
            if (url == null || seenImages.contains(url) || images.length() >= 60) return null
            seenImages.add(url)
            val clean = url.substringBefore('?').substringBefore('#')
            val ext = getCleanExtension(url).ifEmpty { "img" }
            val (mediaFormat, isAnimated) = inferInitialFormatFromExtension(ext)
            val baseName = clean.substringAfterLast('/').ifEmpty { "resource" }
            val filename = SecurityUtils.sanitizeFilename(baseName, if (ext == "img") "" else ext)
            val obj = JSONObject()
                .put("id", "img_${images.length() + 1}")
                .put("url", url)
                .put("alt", alt.trim().ifEmpty { "Accessible website image" })
                .apply {
                    if (w != null && w > 0) put("width", w)
                    if (h != null && h > 0) put("height", h)
                    if (!thumbnailUrl.isNullOrBlank()) put("thumbnailUrl", thumbnailUrl)
                    if (!companionVideoUrl.isNullOrBlank()) put("companionVideoUrl", companionVideoUrl)
                    if (!companionVideoFilename.isNullOrBlank()) put("companionVideoFilename", companionVideoFilename)
                    if (staticPreviewOnly) put("staticPreviewOnly", true)
                    if (!staticPreviewReason.isNullOrBlank()) put("staticPreviewReason", staticPreviewReason)
                }
                .put("extension", ext)
                .put("sourceTag", sourceTag)
                .put("filename", filename)
                .put("isAnimated", if (staticPreviewOnly) false else isAnimated)
                .put("mediaFormat", if (staticPreviewOnly) "static-image" else mediaFormat)
            images.put(obj)
            return obj
        }

        val mediaFiles = JSONArray()
        val seenMedia = HashSet<String>()
        fun pushMedia(
            url: String?,
            label: String,
            explicitKind: String? = null,
            explicitMime: String? = null,
            posterUrl: String? = null,
            staticPreviewOnly: Boolean = false,
            staticPreviewReason: String? = null,
            overrideFilename: String? = null
        ): JSONObject? {
            if (url == null || seenMedia.contains(url) || mediaFiles.length() >= 40) return null
            val clean = url.substringBefore('?').substringBefore('#')
            val ext = getCleanExtension(url).ifEmpty {
                SecurityUtils.inferExtensionFromMime(explicitMime ?: "").ifEmpty { "bin" }
            }
            if (!staticPreviewOnly && !SecurityUtils.isAllowedDownloadContentType(explicitMime ?: "", ext)) return null
            seenMedia.add(url)
            val kind = explicitKind ?: SecurityUtils.categorizeFile(explicitMime ?: "", ext)
            val (mediaFormat, isAnimated) = inferInitialFormatFromExtension(ext, explicitMime ?: "")
            val filename = overrideFilename ?: SecurityUtils.sanitizeFilename(
                clean.substringAfterLast('/').ifEmpty { "resource" },
                if (ext == "bin") "" else ext
            )
            val obj = JSONObject()
                .put("id", "media_${mediaFiles.length() + 1}")
                .put("url", url)
                .put("title", label.trim().ifEmpty { filename })
                .put("kind", kind)
                .apply {
                    if (!explicitMime.isNullOrEmpty()) put("mimeType", explicitMime)
                    if (!posterUrl.isNullOrBlank()) put("posterUrl", posterUrl)
                    if (staticPreviewOnly) put("staticPreviewOnly", true)
                    if (!staticPreviewReason.isNullOrBlank()) put("staticPreviewReason", staticPreviewReason)
                }
                .put("extension", ext)
                .put("filename", filename)
                .put("isAnimated", if (staticPreviewOnly) false else isAnimated)
                .put("mediaFormat", if (staticPreviewOnly) "static-image" else mediaFormat)
            mediaFiles.put(obj)
            return obj
        }

        val boilerplateSelector = "header, nav, footer, aside, [role=banner], [role=navigation], [role=complementary], [role=contentinfo]"
        val noiseClassIdRegex = Regex("(?:^|[\\s_-])(related|recommend(?:ed|ations)?|similar|upsell|cross-?sell|also-?like|you-may-like|more-items|other-?(?:products|items|frames)|sidebar|widget|advert|ad-?slot|adsbox|sponsor(?:ed)?|promo-?banner|cookie|newsletter|social-?share|payment-?icons?|breadcrumb|mega-?menu|navbar|footer|site-logo|brand-logo)(?:$|[\\s_-])", RegexOption.IGNORE_CASE)
        val uiChromeUrlRegex = Regex("(?:^|[/_.-])(logo|favicon|sprite|badge|avatar|emoji|star|rating|arrow|chevron|caret|social|facebook|twitter|instagram|youtube|tiktok|visa|mastercard|paypal|apple-pay|google-pay|spacer|pixel|1x1|blank)(?:[/_.-]|$)", RegexOption.IGNORE_CASE)
        val productUrlRouteRegex = Regex("(?:\\/(?:products?|items?|frames?|gifts?|goods|listings?|sku|merch|detail|dp|gp\\/product|p)\\/|[?&](?:product|item|frame|sku|goods|id|pid|product_id)=)", RegexOption.IGNORE_CASE)
        val productContainerSelector = "#product, #product-detail, [data-product-id], [data-item-id], [itemtype*=Product], [class*=product-detail], [class*=product-gallery], [class*=product-media], [class*=product-hero], [class*=product-view], [class*=item-detail], [class*=frame-detail], [class*=pdp-]"

        fun isInsideNoiseContainer(el: org.jsoup.nodes.Element): Boolean {
            if (el.closest(boilerplateSelector) != null) return true
            var cur: org.jsoup.nodes.Element? = el
            while (cur != null) {
                val cls = cur.attr("class")
                val id = cur.attr("id")
                if ((cls.isNotEmpty() && noiseClassIdRegex.containsMatchIn(cls)) ||
                    (id.isNotEmpty() && noiseClassIdRegex.containsMatchIn(id))
                ) return true
                cur = cur.parent()
            }
            return false
        }

        fun looksLikeUiChromeOrLogo(url: String, alt: String, w: Int? = null, h: Int? = null): Boolean {
            if (w != null && w in 1..48 && h != null && h in 1..48) return true
            if (uiChromeUrlRegex.containsMatchIn(url) ||
                Regex("\\b(logo|icon|badge|sponsor|advertisement|banner ad|payment)\\b", RegexOption.IGNORE_CASE).containsMatchIn(alt)
            ) return true
            return false
        }

        val urlMatchTokens = try {
            val stop = setOf("http", "https", "www", "com", "net", "org", "io", "html", "htm", "php", "asp", "product", "products", "item", "items", "gift", "gifts", "frame", "frames", "detail", "details", "shop", "store", "page", "view", "index", "id", "pid", "sku", "ref", "utm", "source", "web")
            val parsedUrl = if (finalUrl.startsWith("/")) URL(URL("https://sample.local"), finalUrl) else URL(finalUrl)
            "${parsedUrl.path} ${parsedUrl.query ?: ""}"
                .lowercase(Locale.US)
                .split(Regex("[^a-z0-9]+"))
                .filter { (it.length >= 3 || Regex("^\\d{2,}$").matches(it)) && !stop.contains(it) }
        } catch (_: Exception) { emptyList() }

        var jsonLdHasProduct = false
        var jsonLdProductName: String? = null
        val jsonLdImages = ArrayList<String>()
        val jsonLdVideos = ArrayList<String>()
        fun collectJsonLdUrl(rawVal: Any?, targetList: MutableList<String>, checkVideo: Boolean) {
            when (rawVal) {
                is String -> resolveCandidateUrl(rawVal, baseUrl, allowSampleRelative)?.let { resolved ->
                    if ((!checkVideo || (videoExtensions.contains(getCleanExtension(resolved)) && checkSegmentedOrEphemeralStream(resolved) == null)) && !targetList.contains(resolved)) {
                        targetList.add(resolved)
                    }
                }
                is JSONArray -> for (i in 0 until rawVal.length()) collectJsonLdUrl(rawVal.opt(i), targetList, checkVideo)
                is JSONObject -> collectJsonLdUrl(rawVal.opt("contentUrl") ?: rawVal.opt("url"), targetList, checkVideo)
            }
        }
        fun visitJsonLd(node: Any?) {
            when (node) {
                is JSONArray -> for (i in 0 until node.length()) visitJsonLd(node.opt(i))
                is JSONObject -> {
                    val rawType = node.opt("@type")
                    val types = when (rawType) {
                        is JSONArray -> (0 until rawType.length()).map { rawType.optString(it) }
                        is String -> listOf(rawType)
                        else -> emptyList()
                    }
                    if (types.any { Regex("^(?:product|productgroup|individualproduct|productmodel)$", RegexOption.IGNORE_CASE).matches(it) }) {
                        jsonLdHasProduct = true
                        node.optString("name").trim().takeIf { it.isNotEmpty() && jsonLdProductName == null }?.let { jsonLdProductName = it }
                        collectJsonLdUrl(node.opt("image"), jsonLdImages, false)
                        collectJsonLdUrl(node.opt("video"), jsonLdVideos, true)
                        collectJsonLdUrl(node.opt("associatedMedia"), jsonLdVideos, true)
                    }
                    if (node.has("@graph")) visitJsonLd(node.opt("@graph"))
                    if (node.has("mainEntity")) visitJsonLd(node.opt("mainEntity"))
                    if (node.has("itemOffered")) visitJsonLd(node.opt("itemOffered"))
                }
            }
        }
        doc.select("script[type=application/ld+json]").forEach { sc ->
            val raw = sc.data().trim().ifEmpty { sc.text().trim() }
            if (raw.startsWith("{")) try { visitJsonLd(JSONObject(raw)) } catch (_: Exception) {}
            else if (raw.startsWith("[")) try { visitJsonLd(JSONArray(raw)) } catch (_: Exception) {}
        }

        var nuxtProductName: String? = null
        var nuxtProductImage: String? = null
        var nuxtProductHighRes: String? = null
        var nuxtProductPreview: String? = null
        if (!allowSampleRelative) {
            val nuxtRaw = doc.selectFirst("script#__NUXT_DATA__")?.data()?.trim().orEmpty()
            if (nuxtRaw.startsWith("[") && nuxtRaw.length <= 2_500_000) {
                try {
                    val arr = JSONArray(nuxtRaw)
                    for (i in 0 until arr.length()) {
                        val node = arr.optJSONObject(i) ?: continue
                        val itemIdx = node.optInt("item", -1)
                        if (itemIdx < 0 || itemIdx >= arr.length()) continue
                        val itObj = arr.optJSONObject(itemIdx) ?: continue
                        if (!itObj.has("name") && !itObj.has("image") && !itObj.has("preview")) continue
                        fun deref(key: String): String? {
                            val idx = itObj.optInt(key, -1)
                            return if (idx in 0 until arr.length()) arr.optString(idx).takeIf { it.isNotBlank() } else null
                        }
                        val imgCand = resolveCandidateUrl(deref("image"), baseUrl, false)
                        val hiresCand = pickBestSrcsetUrl(deref("imageSet"), baseUrl, false)
                        val prevRaw = resolveCandidateUrl(deref("preview"), baseUrl, false)
                        val prevCand = prevRaw?.takeIf { checkSegmentedOrEphemeralStream(it) == null }
                        if (imgCand != null || hiresCand != null || prevCand != null) {
                            nuxtProductName = deref("name")?.trim()
                            nuxtProductImage = imgCand
                            nuxtProductHighRes = hiresCand
                            nuxtProductPreview = prevCand
                            break
                        }
                    }
                } catch (_: Exception) {
                }
            }
        }

        val ogType = (doc.selectFirst("meta[property=og:type]")?.attr("content") ?: "").trim().lowercase(Locale.US)
        val hasMicrodataProduct = doc.selectFirst("[itemtype*=Product]") != null
        val productContainers = doc.select(productContainerSelector)
        val h1Text = doc.selectFirst("h1")?.text()?.trim() ?: ""
        val hasNuxtProduct = nuxtProductImage != null || nuxtProductHighRes != null || nuxtProductPreview != null
        val isProductPage = !allowSampleRelative && (jsonLdHasProduct || hasNuxtProduct || hasMicrodataProduct || ogType.contains("product") || productContainers.isNotEmpty() || productUrlRouteRegex.containsMatchIn(finalUrl.ifEmpty { requestedUrl }))

        var activeProductScope: org.jsoup.nodes.Element? = null
        val productVerifiedImageUrls = HashSet<String>()
        var excludedNoiseCount = 0

        if (isProductPage) {
            if (productContainers.size == 1) {
                activeProductScope = productContainers.first()
            } else if (productContainers.size > 1 && urlMatchTokens.isNotEmpty()) {
                var bestCand: org.jsoup.nodes.Element? = null
                var bestScore = 0
                for (cand in productContainers) {
                    if (isInsideNoiseContainer(cand)) continue
                    val blob = "${cand.attr("id")} ${cand.attr("data-product-id")} ${cand.attr("data-slug")} ${cand.select("h1,h2,h3").text()} ${cand.selectFirst("img")?.attr("alt") ?: ""} ${cand.selectFirst("img")?.attr("src") ?: ""}".lowercase(Locale.US)
                    val score = urlMatchTokens.count { blob.contains(it) }
                    if (score > bestScore) {
                        bestScore = score
                        bestCand = cand
                    }
                }
                if (bestCand != null && bestScore > 0) activeProductScope = bestCand
            }

            val prodLabel = jsonLdProductName ?: nuxtProductName ?: h1Text.ifEmpty { title }
            if (hasNuxtProduct) {
                val activePrimaryImg = nuxtProductHighRes ?: nuxtProductImage
                val prevUrl = nuxtProductPreview
                val prevExt = prevUrl?.let { getCleanExtension(it) } ?: ""
                if (prevUrl != null && videoExtensions.contains(prevExt)) {
                    pushMedia(prevUrl, prodLabel, "video", posterUrl = activePrimaryImg)
                    if (activePrimaryImg != null) {
                        val compFn = SecurityUtils.sanitizeFilename(
                            prevUrl.substringBefore('?').substringAfterLast('/'),
                            prevExt
                        )
                        if (pushImg(
                                activePrimaryImg,
                                prodLabel,
                                "picture",
                                companionVideoUrl = prevUrl,
                                companionVideoFilename = compFn
                            ) != null
                        ) {
                            productVerifiedImageUrls.add(activePrimaryImg)
                        }
                    }
                } else if (prevUrl != null && imageExtensions.contains(prevExt)) {
                    val thumb = if (activePrimaryImg != null && activePrimaryImg != prevUrl) activePrimaryImg else null
                    if (pushImg(prevUrl, prodLabel, "picture", thumbnailUrl = thumb) != null) {
                        productVerifiedImageUrls.add(prevUrl)
                    }
                } else if (activePrimaryImg != null) {
                    if (pushImg(activePrimaryImg, prodLabel, "picture") != null) {
                        productVerifiedImageUrls.add(activePrimaryImg)
                    }
                }
            }
            for (jUrl in jsonLdImages) {
                if (pushImg(jUrl, prodLabel, "picture") != null) productVerifiedImageUrls.add(jUrl)
            }
            for (vUrl in jsonLdVideos) {
                pushMedia(vUrl, prodLabel, "video")
            }
            doc.select("[itemtype*=Product] [itemprop=image]").forEach { el ->
                val cand = resolveCandidateUrl(
                    el.attr("content").ifEmpty { el.attr("href") }.ifEmpty { el.attr("data-original") }.ifEmpty { el.attr("data-src") }.ifEmpty { el.attr("src") },
                    baseUrl,
                    allowSampleRelative
                )
                if (cand != null && pushImg(cand, prodLabel, "picture") != null) productVerifiedImageUrls.add(cand)
            }
        }

        val domScope = activeProductScope ?: (if (isProductPage) doc.selectFirst("main, article, [role=main]") else null)
        val pictureNodes = domScope?.select("picture") ?: doc.select("picture")
        val imgNodes = domScope?.select("img") ?: doc.select("img")
        val videoNodes = domScope?.select("video") ?: doc.select("video")
        val audioNodes = domScope?.select("audio") ?: doc.select("audio")

        fun matchesProductSlugOrHeading(url: String, alt: String): Boolean {
            if (!isProductPage) return true
            if (activeProductScope != null) return true
            if (productVerifiedImageUrls.contains(url)) return true
            val hay = "$url $alt".lowercase(Locale.US)
            if (urlMatchTokens.any { hay.contains(it) }) return true
            val h1Tokens = h1Text.lowercase(Locale.US).split(Regex("[^a-z0-9]+")).filter { it.length >= 3 }
            return h1Tokens.any { hay.contains(it) }
        }

        pictureNodes.forEach { pic ->
            if (activeProductScope == null && isInsideNoiseContainer(pic)) {
                excludedNoiseCount++
                return@forEach
            }
            val sources = ArrayList<Pair<String, Int>>()
            pic.select("source").forEach { srcEl ->
                val typeAttr = srcEl.attr("type").lowercase(Locale.US)
                val cand = pickBestSrcsetUrl(
                    srcEl.attr("data-srcset").ifEmpty { srcEl.attr("srcset") },
                    baseUrl,
                    allowSampleRelative
                ) ?: resolveCandidateUrl(
                    srcEl.attr("data-src").ifEmpty { srcEl.attr("src") },
                    baseUrl,
                    allowSampleRelative
                ) ?: return@forEach
                var score = 10
                val ext = getCleanExtension(cand)
                score += when {
                    typeAttr.contains("apng") || ext == "apng" -> 50
                    typeAttr.contains("webp") || ext == "webp" -> 40
                    typeAttr.contains("gif") || ext == "gif" -> 35
                    typeAttr.contains("avif") || ext == "avif" -> 25
                    else -> 0
                }
                if (!looksLikePlaceholderOrThumbnailUrl(cand)) score += 15
                sources.add(cand to score)
            }
            sources.sortByDescending { it.second }
            val img = pic.selectFirst("img")
            if (img != null) {
                val w = img.attr("width").toIntOrNull()
                val h = img.attr("height").toIntOrNull()
                if (w == 1 && h == 1) return@forEach
                val rawSrc = resolveCandidateUrl(img.attr("src"), baseUrl, allowSampleRelative)
                val lazySrc = resolveCandidateUrl(
                    img.attr("data-src")
                        .ifEmpty { img.attr("data-lazy-src") }
                        .ifEmpty { img.attr("data-lazy") }
                        .ifEmpty { img.attr("data-actualsrc") },
                    baseUrl,
                    allowSampleRelative
                )
                val imgFallback = if (lazySrc != null && (rawSrc == null || looksLikePlaceholderOrThumbnailUrl(rawSrc))) lazySrc else (rawSrc ?: lazySrc)
                val explicitOrig = resolveCandidateUrl(
                    img.attr("data-gif")
                        .ifEmpty { img.attr("data-webp") }
                        .ifEmpty { img.attr("data-apng") }
                        .ifEmpty { img.attr("data-original") }
                        .ifEmpty { img.attr("data-original-src") }
                        .ifEmpty { img.attr("data-full") }
                        .ifEmpty { img.attr("data-full-src") },
                    baseUrl,
                    allowSampleRelative
                )
                val chosen = explicitOrig ?: sources.firstOrNull()?.first ?: imgFallback
                val altText = img.attr("alt")
                if (chosen != null && looksLikeUiChromeOrLogo(chosen, altText, w, h)) {
                    excludedNoiseCount++
                    return@forEach
                }
                if (isProductPage && chosen != null && !matchesProductSlugOrHeading(chosen, altText) && pic.closest("main, article") == null) {
                    excludedNoiseCount++
                    return@forEach
                }
                val isTinyIcon = (w != null && w in 1..24 && h != null && h in 1..24) ||
                    (pic.parents().any { it.tagName() == "nav" || it.tagName() == "footer" || it.hasClass("icon") || it.hasClass("badge") } && w != null && w in 1..32)
                if (isTinyIcon) {
                    excludedNoiseCount++
                    return@forEach
                }
                if (pushImg(
                        chosen,
                        altText,
                        "picture",
                        w,
                        h,
                        thumbnailUrl = if (rawSrc != null && chosen != null && rawSrc != chosen) rawSrc else null
                    ) != null && chosen != null
                ) {
                    if (activeProductScope != null || matchesProductSlugOrHeading(chosen, altText)) {
                        productVerifiedImageUrls.add(chosen)
                    }
                }
            }
        }

        imgNodes.forEach { img ->
            if (img.parents().any { it.tagName() == "picture" } &&
                img.attr("data-original").isEmpty() &&
                img.attr("data-gif").isEmpty() &&
                img.attr("data-webp").isEmpty() &&
                img.attr("data-apng").isEmpty()
            ) {
                return@forEach
            }
            if (activeProductScope == null && isInsideNoiseContainer(img)) {
                excludedNoiseCount++
                return@forEach
            }
            val w = img.attr("width").toIntOrNull()
            val h = img.attr("height").toIntOrNull()
            if (w == 1 && h == 1) return@forEach

            val explicitOrig = resolveCandidateUrl(
                img.attr("data-gif")
                    .ifEmpty { img.attr("data-webp") }
                    .ifEmpty { img.attr("data-apng") }
                    .ifEmpty { img.attr("data-original") }
                    .ifEmpty { img.attr("data-original-src") }
                    .ifEmpty { img.attr("data-full") }
                    .ifEmpty { img.attr("data-full-src") }
                    .ifEmpty { img.attr("data-highres") }
                    .ifEmpty { img.attr("data-hires") }
                    .ifEmpty { img.attr("data-zoom-image") }
                    .ifEmpty { img.attr("data-large_image") }
                    .ifEmpty { img.attr("data-raw-src") }
                    .ifEmpty { img.attr("data-image") }
                    .ifEmpty { img.attr("data-download-url") },
                baseUrl,
                allowSampleRelative
            )
            val lazyDataUrl = resolveCandidateUrl(
                img.attr("data-src")
                    .ifEmpty { img.attr("data-lazy-src") }
                    .ifEmpty { img.attr("data-lazy") }
                    .ifEmpty { img.attr("data-actualsrc") }
                    .ifEmpty { img.attr("data-echo") }
                    .ifEmpty { img.attr("data-url") },
                baseUrl,
                allowSampleRelative
            )
            val srcsetUrl = pickBestSrcsetUrl(
                img.attr("data-srcset").ifEmpty { img.attr("srcset") },
                baseUrl,
                allowSampleRelative
            )
            val rawSrc = resolveCandidateUrl(img.attr("src"), baseUrl, allowSampleRelative)

            val parentA = img.parents().firstOrNull { it.tagName() == "a" && it.hasAttr("href") }
            val parentHref = parentA?.let { resolveCandidateUrl(it.attr("href"), baseUrl, allowSampleRelative) }
            val parentExt = parentHref?.let { getCleanExtension(it) } ?: ""
            val attrVideo = resolveCandidateUrl(img.attr("data-mp4").ifEmpty { img.attr("data-webm") }, baseUrl, allowSampleRelative)

            var linkedOriginalImage: String? = null
            var companionVideoUrl: String? = attrVideo
            if (companionVideoUrl != null) {
                pushMedia(
                    companionVideoUrl,
                    img.attr("alt").ifEmpty { "Motion Video" },
                    "video",
                    null,
                    posterUrl = rawSrc ?: lazyDataUrl
                )
            } else if (parentHref != null && videoExtensions.contains(parentExt)) {
                companionVideoUrl = parentHref
                pushMedia(
                    parentHref,
                    img.attr("alt").ifEmpty { parentA.text() }.ifEmpty { "Linked Video" },
                    "video",
                    null,
                    posterUrl = rawSrc ?: lazyDataUrl
                )
            } else if (parentHref != null && imageExtensions.contains(parentExt) && parentHref != rawSrc && !looksLikeHtmlViewerRoute(parentHref)) {
                linkedOriginalImage = parentHref
            }

            val lazyAnim = lazyDataUrl != null && getCleanExtension(lazyDataUrl) in setOf("gif", "webp", "apng")
            val rawStatic = rawSrc != null && getCleanExtension(rawSrc) in setOf("jpg", "jpeg", "png", "bmp")
            val preferLazy = lazyDataUrl != null && (rawSrc == null || looksLikePlaceholderOrThumbnailUrl(rawSrc) || (lazyAnim && rawStatic))

            val directImgCandidate = (if (preferLazy) lazyDataUrl else null) ?: srcsetUrl ?: lazyDataUrl ?: rawSrc
            val chosen = explicitOrig ?: linkedOriginalImage ?: directImgCandidate
            val fallbackPreviewUrl = if (directImgCandidate != null && chosen != null && directImgCandidate != chosen) {
                directImgCandidate
            } else if (rawSrc != null && chosen != null && rawSrc != chosen) {
                rawSrc
            } else {
                null
            }

            val altText = img.attr("alt").ifEmpty { img.attr("title") }
            if (chosen != null && looksLikeUiChromeOrLogo(chosen, altText, w, h)) {
                excludedNoiseCount++
                return@forEach
            }
            if (isProductPage && chosen != null && activeProductScope == null && !matchesProductSlugOrHeading(chosen, altText)) {
                excludedNoiseCount++
                return@forEach
            }
            val isTinyIcon = (w != null && w in 1..24 && h != null && h in 1..24) ||
                (img.parents().any { it.tagName() == "nav" || it.tagName() == "footer" || it.hasClass("icon") || it.hasClass("badge") } && w != null && w in 1..32)
            if (isTinyIcon) {
                excludedNoiseCount++
                return@forEach
            }

            val compExt = companionVideoUrl?.let { getCleanExtension(it) } ?: ""
            if (pushImg(
                    chosen,
                    altText,
                    "img",
                    w,
                    h,
                    thumbnailUrl = fallbackPreviewUrl,
                    companionVideoUrl = companionVideoUrl,
                    companionVideoFilename = companionVideoUrl?.let {
                        SecurityUtils.sanitizeFilename(it.substringBefore('?').substringAfterLast('/'), compExt)
                    }
                ) != null && chosen != null
            ) {
                if (activeProductScope != null || matchesProductSlugOrHeading(chosen, altText)) {
                    productVerifiedImageUrls.add(chosen)
                }
            }
        }

        val bgNodes = domScope?.select("[style*=background-image]") ?: doc.select("[style*=background-image]")
        val bgRegex = Regex("background-image\\s*:\\s*url\\(\\s*['\"]?([^'\")]+)['\"]?\\s*\\)", RegexOption.IGNORE_CASE)
        bgNodes.forEach { el ->
            if (activeProductScope == null && isInsideNoiseContainer(el)) {
                excludedNoiseCount++
                return@forEach
            }
            val match = bgRegex.find(el.attr("style")) ?: return@forEach
            val resolvedBg = resolveCandidateUrl(match.groupValues[1], baseUrl, allowSampleRelative) ?: return@forEach
            val altText = el.attr("aria-label").ifEmpty { el.attr("title") }
            if (looksLikeUiChromeOrLogo(resolvedBg, altText)) {
                excludedNoiseCount++
                return@forEach
            }
            if (isProductPage && activeProductScope == null && !matchesProductSlugOrHeading(resolvedBg, altText)) {
                excludedNoiseCount++
                return@forEach
            }
            if (pushImg(resolvedBg, altText.ifEmpty { "Background image" }, "img") != null) {
                if (activeProductScope != null || matchesProductSlugOrHeading(resolvedBg, altText)) {
                    productVerifiedImageUrls.add(resolvedBg)
                }
            }
        }

        if (!isProductPage || productVerifiedImageUrls.isEmpty()) {
            doc.select("meta[property=og:image], meta[property=og:image:url], meta[name=twitter:image]").forEach {
                val resolved = resolveCandidateUrl(it.attr("content"), baseUrl, allowSampleRelative) ?: return@forEach
                if (looksLikeUiChromeOrLogo(resolved, title)) return@forEach
                if (isProductPage && !jsonLdHasProduct && !hasMicrodataProduct && !ogType.contains("product") && !matchesProductSlugOrHeading(resolved, title)) {
                    excludedNoiseCount++
                    return@forEach
                }
                if (pushImg(resolved, jsonLdProductName ?: h1Text.ifEmpty { title }, "og:image") != null) {
                    productVerifiedImageUrls.add(resolved)
                }
            }
        }

        doc.select("meta[property=og:video], meta[property=og:video:url], meta[property=og:video:secure_url], meta[name=twitter:player:stream]").forEach {
            val resolved = resolveCandidateUrl(it.attr("content"), baseUrl, allowSampleRelative)
            if (resolved != null && videoExtensions.contains(getCleanExtension(resolved)) && checkSegmentedOrEphemeralStream(resolved) == null) {
                pushMedia(resolved, title.ifEmpty { "Featured Video" }, "video")
            }
        }

        videoNodes.forEach { vid ->
            if (activeProductScope == null && isInsideNoiseContainer(vid)) return@forEach
            val rawDirect = vid.attr("src")
            val directSrc = resolveCandidateUrl(rawDirect, baseUrl, allowSampleRelative)
            val posterUrl = resolveCandidateUrl(vid.attr("poster"), baseUrl, allowSampleRelative)
            val videoTitle = vid.attr("title").trim()
                .ifEmpty { vid.parents().firstOrNull { it.tagName() == "figure" }?.selectFirst("figcaption")?.text()?.trim() ?: "" }
                .ifEmpty { jsonLdProductName ?: h1Text.ifEmpty { "Video resource" } }

            val videoSources = ArrayList<Pair<String, String?>>()
            val rawStreamCandidates = ArrayList<String>()
            if (rawDirect.isNotBlank()) rawStreamCandidates.add(rawDirect)
            if (directSrc != null && checkSegmentedOrEphemeralStream(directSrc) == null) {
                videoSources.add(directSrc to null)
            }
            vid.select("source").forEach { srcEl ->
                val rawS = srcEl.attr("src")
                if (rawS.isNotBlank()) rawStreamCandidates.add(rawS)
                val sUrl = resolveCandidateUrl(rawS, baseUrl, allowSampleRelative)
                if (sUrl != null && checkSegmentedOrEphemeralStream(sUrl) == null) {
                    videoSources.add(sUrl to srcEl.attr("type").ifEmpty { null })
                }
            }

            if (videoSources.isNotEmpty()) {
                for ((vsUrl, vsMime) in videoSources) {
                    pushMedia(vsUrl, videoTitle, "video", vsMime, posterUrl = posterUrl)
                }
                if (posterUrl != null) {
                    for (i in 0 until images.length()) {
                        val obj = images.getJSONObject(i)
                        if (obj.optString("url") == posterUrl) {
                            val firstUrl = videoSources[0].first
                            val firstMime = videoSources[0].second
                            obj.put("companionVideoUrl", firstUrl)
                            if (!firstMime.isNullOrEmpty()) obj.put("companionVideoMimeType", firstMime)
                            obj.put(
                                "companionVideoFilename",
                                SecurityUtils.sanitizeFilename(
                                    firstUrl.substringBefore('?').substringAfterLast('/'),
                                    getCleanExtension(firstUrl)
                                )
                            )
                        }
                    }
                }
            } else {
                var streamReason = "Website did not expose a direct MP4/WebM video file URL; only a static preview image is available."
                for (rawCand in rawStreamCandidates) {
                    checkSegmentedOrEphemeralStream(rawCand)?.let {
                        streamReason = it
                        return@let
                    }
                }
                if (posterUrl != null || rawStreamCandidates.isNotEmpty()) {
                    val mediaUrl = posterUrl?.let { "$it#video-preview-only" } ?: rawStreamCandidates.first()
                    val overrideFn = posterUrl?.let {
                        SecurityUtils.sanitizeFilename(it.substringBefore('?').substringAfterLast('/'), getCleanExtension(it))
                    } ?: "static-preview.jpg"
                    pushMedia(
                        mediaUrl,
                        "$videoTitle (Static Preview Only)",
                        "video",
                        null,
                        posterUrl = posterUrl,
                        staticPreviewOnly = true,
                        staticPreviewReason = streamReason,
                        overrideFilename = overrideFn
                    )
                    if (posterUrl != null && !seenImages.contains(posterUrl)) {
                        pushImg(
                            posterUrl,
                            "$videoTitle (Static Poster Preview)",
                            "video-poster",
                            staticPreviewOnly = true,
                            staticPreviewReason = streamReason
                        )
                    }
                }
            }
        }

        audioNodes.forEach { aud ->
            if (activeProductScope == null && isInsideNoiseContainer(aud)) return@forEach
            resolveCandidateUrl(aud.attr("src"), baseUrl, allowSampleRelative)?.let {
                pushMedia(it, aud.attr("title").ifEmpty { "Audio resource" }, "audio")
            }
            aud.select("source").forEach { srcEl ->
                val s = resolveCandidateUrl(srcEl.attr("src"), baseUrl, allowSampleRelative)
                pushMedia(s, aud.attr("title").ifEmpty { "Audio stream" }, "audio", srcEl.attr("type").ifEmpty { null })
            }
        }

        val links = JSONArray()
        val seenLinks = HashSet<String>()
        doc.select("a[href]").forEach { a ->
            if (links.length() >= 80) return@forEach
            if (activeProductScope == null && isInsideNoiseContainer(a)) return@forEach
            val resolved = resolveCandidateUrl(a.attr("href"), baseUrl, allowSampleRelative) ?: return@forEach
            if (seenLinks.contains(resolved)) return@forEach
            seenLinks.add(resolved)
            val ext = getCleanExtension(resolved)
            val isDownloadable = a.hasAttr("download") || downloadableExtensions.contains(ext)
            val text = a.text().trim().ifEmpty { resolved }.take(140)
            links.put(
                JSONObject()
                    .put("id", "link_${links.length() + 1}")
                    .put("url", resolved)
                    .put("text", text)
                    .put("isDownloadable", isDownloadable)
                    .apply { if (ext.isNotEmpty()) put("extension", ext) }
            )
            if (isDownloadable && ext.isNotEmpty() && ext !in setOf("html", "htm", "php", "asp") && !looksLikeHtmlViewerRoute(resolved) && (!isProductPage || matchesProductSlugOrHeading(resolved, text))) {
                pushMedia(resolved, text)
            }
        }

        val productIdentified = !isProductPage || images.length() > 0 || mediaFiles.length() > 0
        val prodLabel = jsonLdProductName ?: nuxtProductName ?: h1Text.ifEmpty { title }

        return JSONObject()
            .put("requestedUrl", requestedUrl)
            .put("finalUrl", finalUrl)
            .put("statusCode", statusCode)
            .put("contentType", contentType)
            .put("embeddable", embeddable)
            .apply { if (embedBlockedReason != null) put("embedBlockedReason", embedBlockedReason) }
            .put("title", if (isProductPage && (jsonLdProductName != null || nuxtProductName != null)) (jsonLdProductName ?: nuxtProductName) else title)
            .put("description", description)
            .put("isDirectFile", false)
            .apply {
                if (isProductPage) {
                    put(
                        "productIsolation",
                        JSONObject()
                            .put("isProductPage", true)
                            .put("identified", productIdentified)
                            .put("productTitle", prodLabel)
                            .put("excludedNoiseCount", excludedNoiseCount)
                            .put(
                                "reason",
                                if (productIdentified)
                                    "Isolated media for \"$prodLabel\" ($excludedNoiseCount unrelated icons/ads/other assets filtered)."
                                else
                                    "Could not reliably identify the main product media for this URL. Unrelated page images, icons, and thumbnails were excluded."
                            )
                    )
                }
            }
            .put("readerBlocks", readerBlocks)
            .put("images", images)
            .put("mediaFiles", mediaFiles)
            .put("links", links)
            .put("fetchedAt", System.currentTimeMillis())
    }

    private fun enrichInspectedMedia(context: Context, payload: JSONObject) {
        val cache = HashMap<String, MediaProbeResult?>()
        fun getProbe(targetUrl: String): MediaProbeResult? {
            if (cache.containsKey(targetUrl)) return cache[targetUrl]
            val res = probeMediaUrl(context, targetUrl)
            cache[targetUrl] = res
            return res
        }

        val images = payload.optJSONArray("images") ?: JSONArray()
        for (i in 0 until min(images.length(), 60)) {
            val img = images.optJSONObject(i) ?: continue
            var url = img.optString("url")
            var probe = getProbe(url)
            val thumbFallback = img.optString("thumbnailUrl")
            val returnedNonImage = probe == null || (!probe.accessRestricted && (probe.mimeType.startsWith("text/") || probe.mimeType.contains("html") || probe.mimeType == "application/xhtml+xml"))
            if (returnedNonImage && thumbFallback.isNotEmpty() && thumbFallback != url) {
                val fbProbe = getProbe(thumbFallback)
                if (fbProbe != null && (fbProbe.accessRestricted || fbProbe.mimeType.startsWith("image/"))) {
                    url = thumbFallback
                    img.put("url", thumbFallback)
                    img.remove("thumbnailUrl")
                    probe = fbProbe
                }
            }
            if (probe == null) continue
            if (probe.accessRestricted) {
                img.put("staticPreviewOnly", true)
                img.put("staticPreviewReason", "Origin server restricts direct access (HTTP ${probe.statusCode}).")
                continue
            }
            val urlBase = url.substringBefore('?').substringBefore('#').substringAfterLast('/')
            val (filename, ext, mime) = SecurityUtils.resolvePreservedFilename(
                img.optString("filename"),
                probe.filename,
                urlBase,
                probe.mimeType,
                signatureVerified = true
            )
            img.put("mimeType", mime)
            img.put("extension", ext.ifEmpty { probe.extension })
            img.put("filename", filename)
            probe.sizeBytes?.let { img.put("sizeBytes", it) }
            if (!img.has("width") && probe.width != null) img.put("width", probe.width)
            if (!img.has("height") && probe.height != null) img.put("height", probe.height)
            img.put("isAnimated", probe.isAnimated)
            probe.frameCount?.let { img.put("frameCount", it) }
            img.put("mediaFormat", probe.mediaFormat)
            if (!probe.isAnimated && img.optString("sourceTag") == "video-poster") {
                img.put("staticPreviewOnly", true)
            }
        }

        val mediaFiles = payload.optJSONArray("mediaFiles") ?: JSONArray()
        var probedMedia = 0
        for (i in 0 until mediaFiles.length()) {
            if (probedMedia >= 40) break
            val media = mediaFiles.optJSONObject(i) ?: continue
            if (media.optBoolean("staticPreviewOnly", false)) continue
            probedMedia++
            val url = media.optString("url")
            val probe = getProbe(url) ?: continue
            if (probe.accessRestricted) {
                media.put("staticPreviewOnly", true)
                media.put("staticPreviewReason", "Origin server restricts direct download (HTTP ${probe.statusCode}).")
                continue
            }
            val urlBase = url.substringBefore('?').substringBefore('#').substringAfterLast('/')
            val (filename, ext, mime) = SecurityUtils.resolvePreservedFilename(
                media.optString("filename"),
                probe.filename,
                urlBase,
                probe.mimeType,
                signatureVerified = true
            )
            val resolvedExt = ext.ifEmpty { probe.extension }
            media.put("mimeType", mime)
            media.put("extension", resolvedExt)
            media.put("filename", filename)
            probe.sizeBytes?.let { media.put("sizeBytes", it) }
            media.put("isAnimated", probe.isAnimated)
            probe.frameCount?.let { media.put("frameCount", it) }
            media.put("mediaFormat", probe.mediaFormat)
            media.put("kind", SecurityUtils.categorizeFile(mime, resolvedExt))
        }

        val prodIso = payload.optJSONObject("productIsolation")
        if (prodIso != null && prodIso.optBoolean("isProductPage", false)) {
            fun stemOf(u: String): String {
                val base = u.substringBefore('?').substringBefore('#').substringAfterLast('/').lowercase(Locale.US)
                val dot = base.lastIndexOf('.')
                val stem = if (dot > 0) base.substring(0, dot) else base
                return stem.replace(Regex("[-_](?:thumb|thumbnail|preview|static|poster|small|medium|large|\\d+x\\d+)$", RegexOption.IGNORE_CASE), "")
            }
            val animStems = HashSet<String>()
            for (i in 0 until images.length()) {
                val img = images.optJSONObject(i) ?: continue
                if (img.optBoolean("isAnimated", false)) {
                    animStems.add(stemOf(img.optString("url")))
                }
            }
            if (animStems.isNotEmpty()) {
                val deduped = JSONArray()
                for (i in 0 until images.length()) {
                    val img = images.optJSONObject(i) ?: continue
                    val drop = !img.optBoolean("isAnimated", false) &&
                        img.optString("sourceTag") == "og:image" &&
                        animStems.contains(stemOf(img.optString("url")))
                    if (!drop) deduped.put(img)
                }
                payload.put("images", deduped)
            }
        }
    }

    private fun probeMediaUrl(context: Context, rawUrl: String): MediaProbeResult? {
        if (rawUrl.startsWith("/api/sample/")) {
            val assetName = rawUrl.substringBefore('?').substringBefore('#').removePrefix("/api/sample/")
            val sample = SampleAssets.getAsset(context, assetName) ?: return null
            val ext = getCleanExtension(sample.filename)
            val head = if (sample.bytes.size > MAX_PROBE_BYTES) sample.bytes.copyOfRange(0, MAX_PROBE_BYTES) else sample.bytes
            val analysis = analyzeMediaBytes(head, sample.mimeType, ext)
            return MediaProbeResult(
                finalUrl = rawUrl,
                mimeType = analysis.detectedMimeType ?: sample.mimeType,
                extension = ext.ifEmpty { analysis.detectedExtension ?: "bin" },
                filename = sample.filename,
                sizeBytes = sample.bytes.size.toLong(),
                width = analysis.width,
                height = analysis.height,
                isAnimated = analysis.isAnimated,
                frameCount = analysis.frameCount,
                mediaFormat = analysis.mediaFormat
            )
        }

        return try {
            val safe = SecurityUtils.openSafeConnectionWithRedirects(
                rawUrl,
                acceptHeader = "image/apng,image/webp,image/gif,image/png,image/jpeg,image/svg+xml,video/mp4,video/webm,*/*;q=0.8",
                timeoutMs = 4500,
                extraHeaders = mapOf("Range" to "bytes=0-${MAX_PROBE_BYTES - 1}")
            )
            val conn = safe.connection
            if (safe.statusCode in listOf(401, 403, 407, 451)) {
                conn.disconnect()
                return MediaProbeResult(
                    finalUrl = safe.finalUrl,
                    mimeType = "application/octet-stream",
                    extension = "bin",
                    accessRestricted = true,
                    statusCode = safe.statusCode
                )
            }
            if (safe.statusCode !in 200..299 && safe.statusCode != 206) {
                conn.disconnect()
                return null
            }

            val headerMime = (conn.contentType ?: "application/octet-stream").substringBefore(';').trim().lowercase(Locale.US)
            val cdName = parseContentDispositionFilename(conn.getHeaderField("Content-Disposition"))
            val urlExt = getCleanExtension(safe.finalUrl)
            val contentRange = conn.getHeaderField("Content-Range")
            var sizeBytes: Long? = null
            if (!contentRange.isNullOrBlank()) {
                val totalMatch = Regex("/(\\d+)$").find(contentRange)
                sizeBytes = totalMatch?.groupValues?.getOrNull(1)?.toLongOrNull()
            }
            if (sizeBytes == null && conn.contentLengthLong > 0) {
                sizeBytes = conn.contentLengthLong
            }

            var head = readUpToBytes(conn.inputStream, MAX_PROBE_BYTES)
            conn.disconnect()

            var analysis = analyzeMediaBytes(head, headerMime, urlExt)
            if ((analysis.mediaFormat == "animated-webp" || analysis.mediaFormat == "animated-gif") &&
                (sizeBytes == null || (sizeBytes > MAX_PROBE_BYTES && sizeBytes <= MAX_ANIM_FRAME_PROBE_BYTES)) &&
                head.size == MAX_PROBE_BYTES
            ) {
                try {
                    val fullSafe = SecurityUtils.openSafeConnectionWithRedirects(
                        rawUrl,
                        acceptHeader = "image/webp,image/gif,*/*;q=0.8",
                        timeoutMs = 6000,
                        extraHeaders = mapOf("Range" to "bytes=0-${MAX_ANIM_FRAME_PROBE_BYTES - 1}")
                    )
                    if (fullSafe.statusCode in 200..299 || fullSafe.statusCode == 206) {
                        val fullBuf = readUpToBytes(fullSafe.connection.inputStream, MAX_ANIM_FRAME_PROBE_BYTES)
                        if (fullBuf.size > head.size) {
                            analysis = analyzeMediaBytes(fullBuf, headerMime, urlExt)
                        }
                    }
                    fullSafe.connection.disconnect()
                } catch (_: Exception) {
                    // Keep initial 64KB analysis
                }
            }
            val effectiveMime = if (headerMime.isNotEmpty() && headerMime != "application/octet-stream") {
                if (analysis.mediaFormat == "apng" && headerMime == "image/png") "image/png"
                else analysis.detectedMimeType ?: headerMime
            } else {
                analysis.detectedMimeType ?: headerMime
            }
            val effectiveExt = analysis.detectedExtension
                ?: SecurityUtils.inferExtensionFromMime(effectiveMime).ifEmpty { urlExt.ifEmpty { "bin" } }

            MediaProbeResult(
                finalUrl = safe.finalUrl,
                mimeType = effectiveMime,
                extension = effectiveExt,
                filename = cdName,
                sizeBytes = sizeBytes,
                width = analysis.width,
                height = analysis.height,
                isAnimated = analysis.isAnimated,
                frameCount = analysis.frameCount,
                mediaFormat = analysis.mediaFormat
            )
        } catch (_: Exception) {
            null
        }
    }

    internal fun readUpToBytes(stream: InputStream, limit: Int): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        try {
            while (total < limit) {
                val n = stream.read(buf, 0, min(buf.size, limit - total))
                if (n <= 0) break
                out.write(buf, 0, n)
                total += n
            }
        } catch (_: Exception) {
            // Best-effort bounded read
        }
        return out.toByteArray()
    }

    private fun parseContentDispositionFilename(header: String?): String? =
        SecurityUtils.parseContentDispositionFilename(header)

    private fun u16LE(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

    private fun u16BE(b: ByteArray, off: Int): Int =
        ((b[off].toInt() and 0xFF) shl 8) or (b[off + 1].toInt() and 0xFF)

    private fun u32LE(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFF) or
            ((b[off + 1].toLong() and 0xFF) shl 8) or
            ((b[off + 2].toLong() and 0xFF) shl 16) or
            ((b[off + 3].toLong() and 0xFF) shl 24)

    private fun u32BE(b: ByteArray, off: Int): Long =
        ((b[off].toLong() and 0xFF) shl 24) or
            ((b[off + 1].toLong() and 0xFF) shl 16) or
            ((b[off + 2].toLong() and 0xFF) shl 8) or
            (b[off + 3].toLong() and 0xFF)

    internal fun analyzeMediaBytes(buf: ByteArray, declaredMime: String, declaredExt: String): MediaAnalysis {
        val cleanMime = declaredMime.substringBefore(';').trim().lowercase(Locale.US)
        val cleanExt = declaredExt.removePrefix(".").lowercase(Locale.US)

        if (buf.size >= 13) {
            val sig = String(buf, 0, 6, Charsets.US_ASCII)
            if (sig == "GIF87a" || sig == "GIF89a") {
                val width = u16LE(buf, 6)
                val height = u16LE(buf, 8)
                val packed = buf[10].toInt() and 0xFF
                var offset = 13
                if ((packed and 0x80) != 0) {
                    offset += 3 * (1 shl ((packed and 0x07) + 1))
                }
                var frames = 0
                var hasLoop = false
                var hasDelay = false
                fun skipSubBlocks(pos: Int): Int {
                    var p = pos
                    while (p < buf.size) {
                        val sz = buf[p].toInt() and 0xFF
                        p++
                        if (sz == 0) return p
                        p += sz
                    }
                    return buf.size
                }
                while (offset < buf.size) {
                    val intro = buf[offset].toInt() and 0xFF
                    offset++
                    if (intro == 0x3B) break
                    if (intro == 0x2C) {
                        frames++
                        if (offset + 9 > buf.size) break
                        val imgPacked = buf[offset + 8].toInt() and 0xFF
                        offset += 9
                        if ((imgPacked and 0x80) != 0) {
                            offset += 3 * (1 shl ((imgPacked and 0x07) + 1))
                        }
                        if (offset >= buf.size) break
                        offset++
                        offset = skipSubBlocks(offset)
                        continue
                    }
                    if (intro == 0x21) {
                        if (offset >= buf.size) break
                        val label = buf[offset].toInt() and 0xFF
                        offset++
                        if (label == 0xF9 && offset + 5 < buf.size) {
                            if ((buf[offset].toInt() and 0xFF) == 4 && u16LE(buf, offset + 2) > 0) hasDelay = true
                        } else if (label == 0xFF && offset + 12 < buf.size && (buf[offset].toInt() and 0xFF) == 11) {
                            val appId = String(buf, offset + 1, 11, Charsets.US_ASCII)
                            if (appId.startsWith("NETSCAPE") || appId.startsWith("ANIMEXTS")) hasLoop = true
                        }
                        offset = skipSubBlocks(offset)
                        continue
                    }
                    break
                }
                val isAnim = frames >= 2 || (frames >= 1 && (hasLoop || hasDelay))
                return MediaAnalysis(
                    detectedMimeType = "image/gif",
                    detectedExtension = "gif",
                    width = width.takeIf { it > 0 },
                    height = height.takeIf { it > 0 },
                    isAnimated = isAnim,
                    frameCount = maxOf(frames, if (isAnim) 2 else 1),
                    mediaFormat = if (isAnim) "animated-gif" else "static-image"
                )
            }
        }

        if (buf.size >= 16 &&
            String(buf, 0, 4, Charsets.US_ASCII) == "RIFF" &&
            String(buf, 8, 4, Charsets.US_ASCII) == "WEBP"
        ) {
            var offset = 12
            var width: Int? = null
            var height: Int? = null
            var hasVp8xAnim = false
            var hasAnimChunk = false
            var anmfCount = 0
            while (offset + 8 <= buf.size) {
                val chunkId = String(buf, offset, 4, Charsets.US_ASCII)
                val chunkSize = u32LE(buf, offset + 4).toInt()
                val payloadStart = offset + 8
                if (chunkId == "VP8X" && payloadStart + 10 <= buf.size) {
                    if (((buf[payloadStart].toInt() and 0xFF) and 0x02) != 0) hasVp8xAnim = true
                    width = 1 + ((buf[payloadStart + 4].toInt() and 0xFF) or
                        ((buf[payloadStart + 5].toInt() and 0xFF) shl 8) or
                        ((buf[payloadStart + 6].toInt() and 0xFF) shl 16))
                    height = 1 + ((buf[payloadStart + 7].toInt() and 0xFF) or
                        ((buf[payloadStart + 8].toInt() and 0xFF) shl 8) or
                        ((buf[payloadStart + 9].toInt() and 0xFF) shl 16))
                } else if (chunkId == "ANIM") {
                    hasAnimChunk = true
                } else if (chunkId == "ANMF") {
                    anmfCount++
                } else if (chunkId == "VP8 " && width == null && payloadStart + 10 <= buf.size) {
                    if ((buf[payloadStart + 3].toInt() and 0xFF) == 0x9D &&
                        (buf[payloadStart + 4].toInt() and 0xFF) == 0x01 &&
                        (buf[payloadStart + 5].toInt() and 0xFF) == 0x2A
                    ) {
                        width = u16LE(buf, payloadStart + 6) and 0x3FFF
                        height = u16LE(buf, payloadStart + 8) and 0x3FFF
                    }
                } else if (chunkId == "VP8L" && width == null && payloadStart + 5 <= buf.size && buf[payloadStart].toInt() == 0x2F) {
                    val b1 = buf[payloadStart + 1].toInt() and 0xFF
                    val b2 = buf[payloadStart + 2].toInt() and 0xFF
                    val b3 = buf[payloadStart + 3].toInt() and 0xFF
                    val b4 = buf[payloadStart + 4].toInt() and 0xFF
                    width = 1 + (b1 or ((b2 and 0x3F) shl 8))
                    height = 1 + (((b2 and 0xC0) ushr 6) or (b3 shl 2) or ((b4 and 0x0F) shl 10))
                }
                val padded = chunkSize + (chunkSize and 1)
                val next = payloadStart + padded
                if (next <= offset) break
                offset = next
            }
            val isAnim = hasVp8xAnim || hasAnimChunk || anmfCount >= 2
            return MediaAnalysis(
                detectedMimeType = "image/webp",
                detectedExtension = "webp",
                width = width,
                height = height,
                isAnimated = isAnim,
                frameCount = if (isAnim) maxOf(anmfCount, 2) else 1,
                mediaFormat = if (isAnim) "animated-webp" else "static-webp"
            )
        }

        if (buf.size >= 24 &&
            (buf[0].toInt() and 0xFF) == 137 &&
            buf[1].toInt() == 80 && buf[2].toInt() == 78 && buf[3].toInt() == 71 &&
            buf[4].toInt() == 13 && buf[5].toInt() == 10 && buf[6].toInt() == 26 && buf[7].toInt() == 10
        ) {
            var offset = 8
            var width: Int? = null
            var height: Int? = null
            var isAnim = false
            var frames: Int = 1
            while (offset + 12 <= buf.size) {
                val len = u32BE(buf, offset).toInt()
                val type = String(buf, offset + 4, 4, Charsets.US_ASCII)
                val start = offset + 8
                if (type == "IHDR" && start + 8 <= buf.size) {
                    width = u32BE(buf, start).toInt()
                    height = u32BE(buf, start + 4).toInt()
                } else if (type == "acTL" && start + 4 <= buf.size) {
                    val nf = u32BE(buf, start).toInt()
                    if (nf > 1) {
                        isAnim = true
                        frames = nf
                    }
                } else if (type == "IDAT" || type == "IEND") {
                    break
                }
                val next = start + len + 4
                if (next <= offset) break
                offset = next
            }
            return MediaAnalysis(
                detectedMimeType = if (isAnim) (if (cleanMime == "image/apng") "image/apng" else cleanMime.ifEmpty { "image/apng" }) else "image/png",
                detectedExtension = if (isAnim) (if (cleanExt == "png" && cleanMime == "image/png") "png" else "apng") else "png",
                width = width,
                height = height,
                isAnimated = isAnim,
                frameCount = frames,
                mediaFormat = if (isAnim) "apng" else "static-image"
            )
        }

        if (buf.size >= 4 && (buf[0].toInt() and 0xFF) == 0xFF && (buf[1].toInt() and 0xFF) == 0xD8) {
            var offset = 2
            var w: Int? = null
            var h: Int? = null
            while (offset + 4 < buf.size) {
                if ((buf[offset].toInt() and 0xFF) != 0xFF) {
                    offset++
                    continue
                }
                val marker = buf[offset + 1].toInt() and 0xFF
                offset += 2
                if (marker == 0xD8 || marker == 0xD9 || marker == 0x00 || marker in 0xD0..0xD7) continue
                if (offset + 2 > buf.size) break
                val segLen = u16BE(buf, offset)
                if (segLen < 2) break
                val isSof = marker in 0xC0..0xC3 || marker in 0xC5..0xC7 || marker in 0xC9..0xCB || marker in 0xCD..0xCF
                if (isSof && offset + 7 <= buf.size) {
                    h = u16BE(buf, offset + 3)
                    w = u16BE(buf, offset + 5)
                    break
                }
                offset += segLen
            }
            return MediaAnalysis(
                detectedMimeType = "image/jpeg",
                detectedExtension = "jpg",
                width = w,
                height = h,
                isAnimated = false,
                frameCount = 1,
                mediaFormat = "static-image"
            )
        }

        if (buf.size >= 16 &&
            (buf[0].toInt() and 0xFF) == 0x1A &&
            (buf[1].toInt() and 0xFF) == 0x45 &&
            (buf[2].toInt() and 0xFF) == 0xDF &&
            (buf[3].toInt() and 0xFF) == 0xA3 &&
            String(buf, 0, min(buf.size, 64), Charsets.ISO_8859_1).contains("webm")
        ) {
            return MediaAnalysis(
                detectedMimeType = "video/webm",
                detectedExtension = "webm",
                isAnimated = true,
                mediaFormat = "video"
            )
        }

        if ((buf.size >= 12 && String(buf, 4, 4, Charsets.US_ASCII) == "ftyp") ||
            cleanMime.startsWith("video/") ||
            cleanExt in setOf("mp4", "mov", "m4v", "ogv", "webm")
        ) {
            val ext = SecurityUtils.inferExtensionFromMime(cleanMime).ifEmpty { cleanExt.ifEmpty { "mp4" } }
            val mime = if (cleanMime.startsWith("video/")) cleanMime else "video/${if (ext == "mov") "quicktime" else ext}"
            return MediaAnalysis(
                detectedMimeType = mime,
                detectedExtension = ext,
                isAnimated = true,
                mediaFormat = "video"
            )
        }

        val headText = String(buf, 0, min(buf.size, 64 * 1024), Charsets.UTF_8).trimStart().lowercase(Locale.US)
        val looksLikeHtml = headText.startsWith("<!doctype html") || headText.startsWith("<html")
        if (!looksLikeHtml && (cleanMime == "image/svg+xml" || (headText.contains("<svg") && (headText.startsWith("<svg") || headText.startsWith("<?xml") || headText.contains("http://www.w3.org/2000/svg"))))) {
            val hasAnim = Regex("<animate|<animatetransform|<animatemotion|<set\\b|@keyframes|animation:|<script", RegexOption.IGNORE_CASE).containsMatchIn(headText)
            return MediaAnalysis(
                detectedMimeType = "image/svg+xml",
                detectedExtension = "svg",
                isAnimated = hasAnim,
                mediaFormat = "svg"
            )
        }

        val isGeneric = cleanMime.isEmpty() || cleanMime == "application/octet-stream" || cleanMime == "binary/octet-stream"
        return MediaAnalysis(
            detectedMimeType = if (isGeneric) null else cleanMime,
            detectedExtension = SecurityUtils.inferExtensionFromMime(cleanMime).ifEmpty { cleanExt.ifEmpty { null } },
            isAnimated = false,
            mediaFormat = if (cleanMime == "image/webp") "static-webp" else if (cleanMime.startsWith("image/")) "static-image" else "unknown"
        )
    }

    private fun jsonResponse(statusCode: Int, body: JSONObject): WebResourceResponse {
        val reason = when (statusCode) {
            200 -> "OK"
            400 -> "Bad Request"
            403 -> "Forbidden"
            404 -> "Not Found"
            415 -> "Unsupported Media Type"
            else -> "Error"
        }
        return WebResourceResponse(
            "application/json",
            "utf-8",
            statusCode,
            reason,
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(body.toString().toByteArray(Charsets.UTF_8))
        )
    }
}
