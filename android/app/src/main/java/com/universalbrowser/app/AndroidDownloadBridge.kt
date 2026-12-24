package com.universalbrowser.app

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class AndroidDownloadBridge(
    private val context: Context,
    private val webView: WebView
) {
    private val downloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val activeNativeIds = ConcurrentHashMap.newKeySet<Long>()
    private val nativeToDmIds = ConcurrentHashMap<String, Long>()
    private val dmToNativeIds = ConcurrentHashMap<Long, String>()
    private val localFileUris = ConcurrentHashMap<String, Pair<Uri, String>>()
    private val pendingChunkedFiles = ConcurrentHashMap<String, Pair<String, File>>()
    private var pollingScheduled = false

    @JavascriptInterface
    fun getPlatformInfo(): String {
        return "Android ${Build.VERSION.RELEASE} Native DownloadManager"
    }

    @JavascriptInterface
    fun beginChunkedFileSave(filename: String, mimeType: String): String {
        val ext = if (filename.trim().lowercase().endsWith(".svga")) "svga" else "bin"
        val safeName = SecurityUtils.sanitizeFilename(filename.ifBlank { "animation.svga" }, ext)
        val transferId = "chunk_${System.currentTimeMillis()}_${(100..999).random()}"
        val tmpDir = File(context.cacheDir, "chunked_saves").apply { if (!exists()) mkdirs() }
        val tmpFile = File(tmpDir, "$transferId.tmp")
        if (tmpFile.exists()) tmpFile.delete()
        pendingChunkedFiles[transferId] = safeName to tmpFile
        return transferId
    }

    @JavascriptInterface
    fun appendFileChunk(transferId: String, base64Chunk: String): Boolean {
        val entry = pendingChunkedFiles[transferId] ?: return false
        return try {
            val chunkBytes = android.util.Base64.decode(base64Chunk, android.util.Base64.DEFAULT)
            FileOutputStream(entry.second, true).use { it.write(chunkBytes) }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun finishChunkedFileSave(transferId: String, mimeType: String): Boolean {
        val entry = pendingChunkedFiles.remove(transferId) ?: return false
        val (safeName, tmpFile) = entry
        ioExecutor.execute {
            try {
                if (!tmpFile.exists() || tmpFile.length() == 0L) {
                    emitDownloadError(transferId, "Generated SVGA file payload was empty.")
                    return@execute
                }
                val bytes = tmpFile.readBytes()
                val effectiveMime = if (safeName.lowercase().endsWith(".svga") || mimeType.contains("svga")) {
                    "application/octet-stream"
                } else {
                    mimeType.ifBlank { "application/octet-stream" }
                }
                saveBytesToDownloads(transferId, safeName, effectiveMime, bytes)
            } catch (e: Exception) {
                emitDownloadError(transferId, e.message ?: "Failed to finalize SVGA file save.")
            } finally {
                try {
                    tmpFile.delete()
                } catch (_: Exception) {
                }
            }
        }
        return true
    }

    @JavascriptInterface
    fun downloadFile(url: String, filename: String, mimeType: String): String {
        return downloadFileWithHeaders(url, filename, mimeType, "")
    }

    @JavascriptInterface
    fun downloadFileWithHeaders(
        url: String,
        filename: String,
        mimeType: String,
        headersJson: String
    ): String {
        val trimmedUrl = url.trim()

        // Support inline SVG XML, raster, and generated SVGA 2.0 data URLs
        if (trimmedUrl.startsWith("data:image/", ignoreCase = true) ||
            trimmedUrl.startsWith("data:application/x-svga", ignoreCase = true) ||
            trimmedUrl.startsWith("data:application/vnd.svga", ignoreCase = true) ||
            (trimmedUrl.startsWith("data:application/octet-stream", ignoreCase = true) &&
                filename.trim().lowercase().endsWith(".svga"))
        ) {
            val mimePart = trimmedUrl.substringAfter("data:").substringBefore(';').substringBefore(',').trim().lowercase()
            val inferredExt = when {
                mimePart == "application/x-svga" || mimePart == "application/vnd.svga" || filename.trim().lowercase().endsWith(".svga") -> "svga"
                mimePart == "image/svg+xml" -> "svg"
                mimePart == "image/webp" -> "webp"
                mimePart == "image/gif" -> "gif"
                mimePart == "image/jpeg" || mimePart == "image/jpg" -> "jpg"
                mimePart == "image/apng" -> "apng"
                else -> "png"
            }
            val safeDataName = SecurityUtils.sanitizeFilename(
                filename.ifBlank { "media.$inferredExt" },
                inferredExt
            )
            val nativeId = "data_${System.currentTimeMillis()}_${(100..999).random()}"
            ioExecutor.execute {
                saveDataUrlToDownloads(nativeId, safeDataName, mimePart, trimmedUrl)
            }
            return nativeId
        }

        val urlBase = trimmedUrl.substringBefore('?').substringBefore('#').substringAfterLast('/')
        val (safeName, resolvedExt, resolvedMime) = SecurityUtils.resolvePreservedFilename(
            filename.ifBlank { "download" },
            null,
            urlBase,
            mimeType
        )
        if (!SecurityUtils.isAllowedDownloadContentType(resolvedMime, resolvedExt)) {
            throw IllegalArgumentException("Executable file types are blocked for security.")
        }

        // Handle built-in offline sample assets locally into Downloads folder
        val samplePrefix = "https://appassets.androidplatform.net/api/sample/"
        if (trimmedUrl.startsWith(samplePrefix) || trimmedUrl.startsWith("/api/sample/")) {
            val assetName = trimmedUrl.removePrefix(samplePrefix).removePrefix("/api/sample/").substringBefore('?')
            val sample = SampleAssets.getAsset(context, assetName)
                ?: throw IllegalArgumentException("Sample asset not found.")
            val nativeId = "sample_${System.currentTimeMillis()}"
            ioExecutor.execute {
                saveBytesToDownloads(nativeId, sample.filename, sample.mimeType, sample.bytes)
            }
            return nativeId
        }

        // Strict public HTTP/HTTPS validation before background preflight & DownloadManager enqueue
        val check = SecurityUtils.validatePublicUrl(trimmedUrl)
        if (!check.ok && check.statusCode == 400) {
            throw IllegalArgumentException(check.reason ?: "Only valid http and https downloads are permitted.")
        }

        val parsedHeaders = parseExtraHeaders(headersJson)
        val nativeId = "dm_${System.currentTimeMillis()}_${(100..999).random()}"
        ioExecutor.execute {
            preflightAndEnqueue(nativeId, trimmedUrl, safeName, resolvedMime, parsedHeaders)
        }
        return nativeId
    }

    private fun parseExtraHeaders(headersJson: String): MutableMap<String, String> {
        val map = LinkedHashMap<String, String>()
        if (headersJson.isBlank()) return map
        try {
            val obj = JSONObject(headersJson)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = obj.optString(k)
                if (k.isNotBlank() && v.isNotBlank() &&
                    (k.equals("Referer", true) ||
                        k.equals("User-Agent", true) ||
                        k.equals("Cookie", true))
                ) {
                    map[k] = v
                }
            }
        } catch (_: Exception) {
            // Ignore invalid optional headers JSON
        }
        return map
    }

    private fun saveDataUrlToDownloads(nativeId: String, filename: String, mimeType: String, dataUrl: String) {
        try {
            val commaIdx = dataUrl.indexOf(',')
            if (commaIdx < 0) {
                emitDownloadError(nativeId, "Invalid image data payload.")
                return
            }
            val meta = dataUrl.substring(0, commaIdx).lowercase()
            val rawPayload = dataUrl.substring(commaIdx + 1)
            val bytes = if (meta.contains(";base64")) {
                android.util.Base64.decode(rawPayload, android.util.Base64.DEFAULT)
            } else {
                URLDecoder.decode(rawPayload, "UTF-8").toByteArray(Charsets.UTF_8)
            }
            val effectiveMime = when {
                mimeType.startsWith("image/") -> mimeType
                else -> "application/octet-stream"
            }
            saveBytesToDownloads(nativeId, filename, effectiveMime, bytes)
        } catch (e: Exception) {
            emitDownloadError(nativeId, e.message ?: "Failed to save file data.")
        }
    }

    private fun preflightAndEnqueue(
        nativeId: String,
        url: String,
        initialFilename: String,
        initialMime: String,
        callerHeaders: Map<String, String>
    ) {
        try {
            val acceptHeader =
                "image/apng,image/webp,image/gif,image/avif,image/png,image/jpeg,image/svg+xml,video/mp4,video/webm,*/*;q=0.8"
            val extraHeaders = LinkedHashMap<String, String>()
            val webCookie = try {
                CookieManager.getInstance().getCookie(url)
            } catch (_: Exception) {
                null
            }
            val effectiveCookie = callerHeaders["Cookie"]?.takeIf { it.isNotBlank() } ?: webCookie
            if (!effectiveCookie.isNullOrBlank()) {
                extraHeaders["Cookie"] = effectiveCookie
            }
            callerHeaders["Referer"]?.takeIf { it.isNotBlank() }?.let { extraHeaders["Referer"] = it }
            val userAgent = callerHeaders["User-Agent"]?.takeIf { it.isNotBlank() }
                ?: "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
            extraHeaders["User-Agent"] = userAgent

            val safe = SecurityUtils.openSafeConnectionWithRedirects(
                url,
                acceptHeader = acceptHeader,
                timeoutMs = 15000,
                extraHeaders = extraHeaders
            )
            val conn = safe.connection
            if (safe.statusCode in listOf(401, 403, 407, 451)) {
                conn.disconnect()
                emitDownloadError(
                    nativeId,
                    "Resource is access-restricted or requires authentication (HTTP ${safe.statusCode})."
                )
                return
            }
            if (safe.statusCode !in 200..299) {
                conn.disconnect()
                emitDownloadError(nativeId, "Remote server returned HTTP ${safe.statusCode}.")
                return
            }

            val upstreamMime = (conn.contentType ?: "application/octet-stream").substringBefore(';').trim().lowercase()
            val cdName = SecurityUtils.parseContentDispositionFilename(conn.getHeaderField("Content-Disposition"))
            val urlBase = safe.finalUrl.substringBefore('?').substringBefore('#').substringAfterLast('/').ifEmpty { "download" }
            val urlExt = urlBase.substringAfterLast('.', "").lowercase()
            val head = LocalApiHandler.readUpToBytes(conn.inputStream, 64 * 1024)
            conn.disconnect()

            val analysis = LocalApiHandler.analyzeMediaBytes(head, upstreamMime, urlExt)
            val verifiedMime = analysis.detectedMimeType ?: upstreamMime
            val signatureVerified = analysis.detectedMimeType != null
            val (finalName, finalExt, effectiveMime) = SecurityUtils.resolvePreservedFilename(
                initialFilename,
                cdName,
                urlBase,
                verifiedMime,
                signatureVerified
            )

            if (!SecurityUtils.isAllowedDownloadContentType(effectiveMime, finalExt)) {
                emitDownloadError(nativeId, "Executable file types are blocked for security.")
                return
            }

            // Re-read cookies for the final redirected URL if different
            val finalCookie = try {
                CookieManager.getInstance().getCookie(safe.finalUrl)?.takeIf { it.isNotBlank() } ?: effectiveCookie
            } catch (_: Exception) {
                effectiveCookie
            }

            val request = DownloadManager.Request(Uri.parse(safe.finalUrl)).apply {
                setTitle(finalName)
                setDescription("Live Digital BD")
                addRequestHeader("Accept", acceptHeader)
                addRequestHeader("User-Agent", userAgent)
                if (!finalCookie.isNullOrBlank()) {
                    addRequestHeader("Cookie", finalCookie)
                }
                callerHeaders["Referer"]?.takeIf { it.isNotBlank() }?.let {
                    addRequestHeader("Referer", it)
                }
                if (effectiveMime.isNotBlank() &&
                    effectiveMime != "application/octet-stream" &&
                    effectiveMime != "application/x-svga" &&
                    effectiveMime != "application/vnd.svga"
                ) {
                    setMimeType(effectiveMime)
                }
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, finalName)
                setAllowedOverMetered(true)
                setAllowedOverRoaming(true)
            }

            val dmId = downloadManager.enqueue(request)
            nativeToDmIds[nativeId] = dmId
            dmToNativeIds[dmId] = nativeId
            activeNativeIds.add(dmId)
            schedulePolling()
        } catch (e: Exception) {
            emitDownloadError(nativeId, e.message ?: "Failed to verify or start download.")
        }
    }

    private fun emitDownloadError(nativeId: String, message: String) {
        val payload = JSONObject()
            .put("downloadId", nativeId)
            .put("message", message)
        dispatchJs("window.onAndroidDownloadError && window.onAndroidDownloadError($payload);")
    }

    @JavascriptInterface
    fun cancelDownload(downloadId: String): Boolean {
        val dmId = nativeToDmIds.remove(downloadId) ?: downloadId.toLongOrNull() ?: return false
        dmToNativeIds.remove(dmId)
        activeNativeIds.remove(dmId)
        return downloadManager.remove(dmId) > 0
    }

    @JavascriptInterface
    fun openDownloadedFile(downloadId: String): Boolean {
        localFileUris[downloadId]?.let { (uri, mime) ->
            return launchViewIntent(uri, mime)
        }

        val dmId = nativeToDmIds[downloadId] ?: downloadId.toLongOrNull() ?: return false
        val uri = downloadManager.getUriForDownloadedFile(dmId) ?: return false
        val mime = downloadManager.getMimeTypeForDownloadedFile(dmId) ?: "*/*"
        return launchViewIntent(uri, mime)
    }

    fun destroy() {
        pollingScheduled = false
        activeNativeIds.clear()
        mainHandler.removeCallbacksAndMessages(null)
        ioExecutor.shutdownNow()
    }

    private fun launchViewIntent(uri: Uri, mimeType: String): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun saveBytesToDownloads(nativeId: String, filename: String, mimeType: String, bytes: ByteArray) {
        try {
            val safeStoreMime = if (
                filename.lowercase().endsWith(".svga") ||
                mimeType == "application/x-svga" ||
                mimeType == "application/vnd.svga"
            ) {
                "application/octet-stream"
            } else {
                mimeType.ifBlank { "application/octet-stream" }
            }

            val savedUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, filename)
                    put(MediaStore.Downloads.MIME_TYPE, safeStoreMime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    resolver.openOutputStream(uri)?.use { it.write(bytes) }
                    val doneValues = ContentValues().apply {
                        put(MediaStore.Downloads.IS_PENDING, 0)
                    }
                    resolver.update(uri, doneValues, null, null)
                }
                uri
            } else {
                @Suppress("DEPRECATION")
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                if (!dir.exists()) dir.mkdirs()
                val file = File(dir, filename)
                FileOutputStream(file).use { it.write(bytes) }
                Uri.fromFile(file)
            }

            if (savedUri != null) {
                localFileUris[nativeId] = savedUri to safeStoreMime
                val payload = JSONObject()
                    .put("downloadId", nativeId)
                    .put("totalBytes", bytes.size)
                dispatchJs("window.onAndroidDownloadComplete && window.onAndroidDownloadComplete($payload);")
            } else {
                emitDownloadError(nativeId, "Unable to write file to Downloads.")
            }
        } catch (e: Exception) {
            emitDownloadError(nativeId, e.message ?: "Failed to save file to Downloads.")
        }
    }

    private fun schedulePolling() {
        mainHandler.post {
            if (!pollingScheduled && activeNativeIds.isNotEmpty()) {
                pollingScheduled = true
                mainHandler.postDelayed(pollRunnable, 500)
            }
        }
    }

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (activeNativeIds.isEmpty()) {
                pollingScheduled = false
                return
            }

            val ids = activeNativeIds.toLongArray()
            val query = DownloadManager.Query().setFilterById(*ids)
            downloadManager.query(query)?.use { cursor ->
                val idIdx = cursor.getColumnIndex(DownloadManager.COLUMN_ID)
                val statusIdx = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                val bytesIdx = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
                val totalIdx = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                val reasonIdx = cursor.getColumnIndex(DownloadManager.COLUMN_REASON)

                while (cursor.moveToNext()) {
                    val id = cursor.getLong(idIdx)
                    val callbackId = dmToNativeIds[id] ?: id.toString()
                    val status = cursor.getInt(statusIdx)
                    val downloaded = cursor.getLong(bytesIdx).coerceAtLeast(0L)
                    val total = cursor.getLong(totalIdx)
                    val progress = if (total > 0) ((downloaded * 100) / total).toInt().coerceIn(0, 100) else 0

                    when (status) {
                        DownloadManager.STATUS_RUNNING, DownloadManager.STATUS_PENDING, DownloadManager.STATUS_PAUSED -> {
                            val payload = JSONObject()
                                .put("downloadId", callbackId)
                                .put("downloadedBytes", downloaded)
                                .apply { if (total > 0) put("totalBytes", total) }
                                .put("progress", progress)
                            dispatchJs("window.onAndroidDownloadProgress && window.onAndroidDownloadProgress($payload);")
                        }
                        DownloadManager.STATUS_SUCCESSFUL -> {
                            activeNativeIds.remove(id)
                            val payload = JSONObject()
                                .put("downloadId", callbackId)
                                .apply { if (total > 0) put("totalBytes", total) }
                            dispatchJs("window.onAndroidDownloadComplete && window.onAndroidDownloadComplete($payload);")
                        }
                        DownloadManager.STATUS_FAILED -> {
                            activeNativeIds.remove(id)
                            dmToNativeIds.remove(id)
                            val reason = cursor.getInt(reasonIdx)
                            emitDownloadError(callbackId, "Android DownloadManager failed (code $reason).")
                        }
                    }
                }
            }

            if (activeNativeIds.isNotEmpty()) {
                mainHandler.postDelayed(this, 600)
            } else {
                pollingScheduled = false
            }
        }
    }

    private fun dispatchJs(script: String) {
        mainHandler.post {
            webView.evaluateJavascript(script, null)
        }
    }
}
