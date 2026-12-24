package com.universalbrowser.app

import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URL
import java.util.Locale

data class ValidationOutcome(
    val ok: Boolean,
    val url: URL? = null,
    val reason: String? = null,
    val statusCode: Int = 400
)

data class SafeHttpResult(
    val connection: HttpURLConnection,
    val finalUrl: String,
    val statusCode: Int
)

object SecurityUtils {
    private val blockedHostnames = setOf(
        "localhost",
        "localhost.localdomain",
        "ip6-localhost",
        "ip6-loopback",
        "metadata",
        "metadata.google.internal",
        "metadata.aws.internal",
        "instance-data"
    )

    private val executableExtensions = setOf(
        "exe", "dll", "bat", "cmd", "com", "msi", "scr", "ps1",
        "vbs", "vbe", "jse", "wsf", "sh", "bash", "apk", "app", "dmg", "pkg"
    )

    private val blockedExecutableMimes = setOf(
        "application/x-msdownload",
        "application/x-dosexec",
        "application/x-msdos-program",
        "application/x-executable",
        "application/x-sh",
        "application/x-csh",
        "application/x-bat",
        "application/vnd.microsoft.portable-executable"
    )

    private val mimeToExt = mapOf(
        "image/jpeg" to "jpg",
        "image/jpg" to "jpg",
        "image/png" to "png",
        "image/apng" to "apng",
        "image/webp" to "webp",
        "image/gif" to "gif",
        "image/svg+xml" to "svg",
        "image/avif" to "avif",
        "image/bmp" to "bmp",
        "video/mp4" to "mp4",
        "video/webm" to "webm",
        "video/ogg" to "ogv",
        "video/quicktime" to "mov",
        "video/x-matroska" to "mkv",
        "audio/mpeg" to "mp3",
        "audio/mp4" to "m4a",
        "audio/ogg" to "ogg",
        "audio/wav" to "wav",
        "application/pdf" to "pdf",
        "application/zip" to "zip",
        "application/x-zip-compressed" to "zip",
        "application/gzip" to "gz",
        "application/json" to "json",
        "application/x-svga" to "svga",
        "application/vnd.svga" to "svga",
        "text/plain" to "txt",
        "text/csv" to "csv"
    )

    fun isPrivateOrReservedAddress(addr: InetAddress): Boolean {
        if (addr.isAnyLocalAddress ||
            addr.isLoopbackAddress ||
            addr.isLinkLocalAddress ||
            addr.isMulticastAddress ||
            addr.isSiteLocalAddress
        ) {
            return true
        }

        if (addr is Inet4Address) {
            val b = addr.address
            val o0 = b[0].toInt() and 0xFF
            val o1 = b[1].toInt() and 0xFF
            if (o0 == 0 || o0 == 10 || o0 == 127) return true
            if (o0 == 100 && o1 in 64..127) return true // CGNAT
            if (o0 == 169 && o1 == 254) return true // Link-local / cloud metadata
            if (o0 == 172 && o1 in 16..31) return true
            if (o0 == 192 && o1 == 168) return true
            if (o0 == 198 && (o1 == 18 || o1 == 19)) return true
            if (o0 >= 224) return true
            return false
        }

        if (addr is Inet6Address) {
            val bytes = addr.address
            val first = bytes[0].toInt() and 0xFF
            // Unique Local fc00::/7
            if ((first and 0xFE) == 0xFC) return true
            // Link-local fe80::/10
            val second = bytes[1].toInt() and 0xFF
            if (first == 0xFE && (second and 0xC0) == 0x80) return true
            return false
        }

        return true
    }

    fun validatePublicUrl(rawUrl: String?): ValidationOutcome {
        val trimmed = rawUrl?.trim() ?: ""
        if (trimmed.isEmpty() || trimmed.length > 2048) {
            return ValidationOutcome(false, reason = "A valid URL is required.", statusCode = 400)
        }

        val parsed = try {
            URL(trimmed)
        } catch (_: Exception) {
            return ValidationOutcome(false, reason = "Invalid URL format.", statusCode = 400)
        }

        val scheme = parsed.protocol.lowercase(Locale.US)
        if (scheme != "http" && scheme != "https") {
            return ValidationOutcome(
                false,
                reason = "Unsupported protocol \"$scheme\". Only http and https are allowed.",
                statusCode = 400
            )
        }

        if (!parsed.userInfo.isNullOrEmpty()) {
            return ValidationOutcome(false, reason = "Embedded URL credentials are not permitted.", statusCode = 400)
        }

        val host = parsed.host.lowercase(Locale.US).removePrefix("[").removeSuffix("]")
        if (host.isEmpty()) {
            return ValidationOutcome(false, reason = "URL must include a valid hostname.", statusCode = 400)
        }

        if (blockedHostnames.contains(host) ||
            host.endsWith(".localhost") ||
            host.endsWith(".local") ||
            host.endsWith(".internal") ||
            host.endsWith(".arpa")
        ) {
            return ValidationOutcome(
                false,
                reason = "Access to localhost or internal hostnames is blocked for security.",
                statusCode = 403
            )
        }

        return try {
            val resolved = InetAddress.getAllByName(host)
            if (resolved.isEmpty() || resolved.any { isPrivateOrReservedAddress(it) }) {
                ValidationOutcome(
                    false,
                    reason = "Destination resolves to a private or reserved network address and is blocked.",
                    statusCode = 403
                )
            } else {
                ValidationOutcome(true, url = parsed)
            }
        } catch (_: Exception) {
            ValidationOutcome(false, reason = "Unable to resolve host \"$host\".", statusCode = 502)
        }
    }

    fun openSafeConnectionWithRedirects(
        rawUrl: String,
        acceptHeader: String = "*/*",
        timeoutMs: Int = 12000,
        maxRedirects: Int = 5,
        extraHeaders: Map<String, String> = emptyMap()
    ): SafeHttpResult {
        var currentUrl = rawUrl
        for (hop in 0..maxRedirects) {
            val check = validatePublicUrl(currentUrl)
            if (!check.ok || check.url == null) {
                throw SecurityHttpException(check.statusCode, check.reason ?: "Invalid destination URL.")
            }

            val conn = (check.url.openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                setRequestProperty("User-Agent", "UniversalBrowserManager/1.0 (Android)")
                setRequestProperty("Accept", acceptHeader)
                for ((k, v) in extraHeaders) {
                    setRequestProperty(k, v)
                }
            }

            val status = conn.responseCode
            if (status in 300..399) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) {
                    throw SecurityHttpException(502, "Redirect response missing Location header.")
                }
                if (hop == maxRedirects) {
                    throw SecurityHttpException(502, "Too many redirects from destination server.")
                }
                currentUrl = URL(check.url, location).toString()
                continue
            }

            return SafeHttpResult(conn, check.url.toString(), status)
        }
        throw SecurityHttpException(502, "Redirect limit exceeded.")
    }

    fun inferExtensionFromMime(mimeType: String): String {
        val clean = mimeType.substringBefore(';').trim().lowercase(Locale.US)
        mimeToExt[clean]?.let { return it }
        if (clean.startsWith("image/")) return clean.removePrefix("image/").replace(Regex("[^a-z0-9]"), "").ifEmpty { "img" }
        if (clean.startsWith("video/")) return clean.removePrefix("video/").replace(Regex("[^a-z0-9]"), "").ifEmpty { "mp4" }
        if (clean.startsWith("audio/")) return clean.removePrefix("audio/").replace(Regex("[^a-z0-9]"), "").ifEmpty { "mp3" }
        return ""
    }

    fun sanitizeFilename(rawName: String, fallbackExt: String = ""): String {
        val base = rawName.substringBefore('?').substringBefore('#').substringAfterLast('/').substringAfterLast('\\')
        var cleaned = base
            .replace(Regex("[\\u0000-\\u001f\\u007f]"), "")
            .replace(Regex("[<>:\"/\\\\|?*]"), "_")
            .trimStart('.')
            .trim()
        if (cleaned.isEmpty()) cleaned = "download"
        if (cleaned.length > 120) {
            val dot = cleaned.lastIndexOf('.')
            cleaned = if (dot > 0) cleaned.take(110) + cleaned.substring(dot) else cleaned.take(120)
        }
        val currentExt = cleaned.substringAfterLast('.', "").lowercase(Locale.US)
        if (executableExtensions.contains(currentExt)) {
            cleaned = "$cleaned.txt"
        } else if (!cleaned.contains('.') && fallbackExt.isNotEmpty()) {
            val safeExt = fallbackExt.replace(Regex("[^a-zA-Z0-9]"), "").lowercase(Locale.US)
            if (safeExt.isNotEmpty() && !executableExtensions.contains(safeExt)) {
                cleaned = "$cleaned.$safeExt"
            }
        }
        return cleaned
    }

    fun isAllowedDownloadContentType(mimeType: String, extension: String): Boolean {
        val clean = mimeType.substringBefore(';').trim().lowercase(Locale.US)
        if (blockedExecutableMimes.contains(clean)) return false
        if (executableExtensions.contains(extension.lowercase(Locale.US))) return false
        return true
    }

    private val compatibleExtGroups = listOf(
        setOf("jpg", "jpeg"),
        setOf("png", "apng"),
        setOf("tif", "tiff"),
        setOf("htm", "html"),
        setOf("mp4", "m4v")
    )

    private fun areExtensionsCompatible(extA: String, extB: String): Boolean {
        val a = extA.lowercase(Locale.US)
        val b = extB.lowercase(Locale.US)
        if (a.isEmpty() || b.isEmpty()) return false
        if (a == b) return true
        return compatibleExtGroups.any { it.contains(a) && it.contains(b) }
    }

    fun inferMimeFromExtension(ext: String): String {
        val clean = ext.removePrefix(".").trim().lowercase(Locale.US)
        if (clean == "apng") return "image/apng"
        if (clean == "jpeg") return "image/jpeg"
        return mimeToExt.entries.firstOrNull { it.value == clean }?.key ?: ""
    }

    fun parseContentDispositionFilename(header: String?): String? {
        if (header.isNullOrBlank()) return null
        val starMatch = Regex("filename\\*=[^']*''([^;\\r\\n]+)", RegexOption.IGNORE_CASE).find(header)
        if (starMatch != null) {
            return try {
                java.net.URLDecoder.decode(starMatch.groupValues[1].trim().trim('"'), "UTF-8")
            } catch (_: Exception) {
                starMatch.groupValues[1].trim().trim('"')
            }
        }
        val match = Regex("filename=\"?([^\";\\r\\n]+)\"?", RegexOption.IGNORE_CASE).find(header)
        return match?.groupValues?.getOrNull(1)?.trim()
    }

    fun resolvePreservedFilename(
        requestedFilename: String,
        cdName: String?,
        urlBase: String,
        upstreamContentType: String,
        signatureVerified: Boolean = false
    ): Triple<String, String, String> {
        val cleanMime = upstreamContentType.substringBefore(';').trim().lowercase(Locale.US)
        val isGenericMime = cleanMime.isEmpty() || cleanMime == "application/octet-stream" || cleanMime == "binary/octet-stream"
        val mimeExt = if (isGenericMime) "" else inferExtensionFromMime(cleanMime)
        val rawCandidate = cdName?.takeIf { it.isNotBlank() }
            ?: requestedFilename.takeIf { it.isNotBlank() }
            ?: urlBase.takeIf { it.isNotBlank() }
            ?: "download"
        var sanitized = sanitizeFilename(rawCandidate, mimeExt)
        var currentExt = sanitized.substringAfterLast('.', "").lowercase(Locale.US)
        if (!sanitized.contains('.')) currentExt = ""

        if (mimeExt.isNotEmpty() && !isGenericMime) {
            val isGenericOrMissing = currentExt.isEmpty() || currentExt == "img" || currentExt == "bin"
            val isIncompatibleGuess = currentExt.isNotEmpty() && !areExtensionsCompatible(currentExt, mimeExt) && (signatureVerified || cdName.isNullOrBlank())
            if (isGenericOrMissing || isIncompatibleGuess) {
                val stem = if (currentExt.isNotEmpty()) sanitized.dropLast(currentExt.length + 1) else sanitized
                sanitized = sanitizeFilename("${stem.ifEmpty { "download" }}.$mimeExt", mimeExt)
                currentExt = sanitized.substringAfterLast('.', "").lowercase(Locale.US)
                if (!sanitized.contains('.')) currentExt = ""
            }
        }

        val finalExt = currentExt.ifEmpty { mimeExt.ifEmpty { "bin" } }
        val effectiveMime = if (!isGenericMime) {
            cleanMime
        } else {
            inferMimeFromExtension(finalExt).ifEmpty { "application/octet-stream" }
        }
        return Triple(sanitized, finalExt, effectiveMime)
    }

    fun categorizeFile(mimeType: String, extension: String): String {
        val clean = mimeType.substringBefore(';').trim().lowercase(Locale.US)
        val ext = extension.lowercase(Locale.US)
        return when {
            clean.startsWith("image/") || ext in setOf("jpg", "jpeg", "png", "apng", "webp", "gif", "svg", "avif", "bmp", "ico") -> "image"
            clean.startsWith("video/") || ext in setOf("mp4", "webm", "mov", "ogv", "m4v", "mkv") -> "video"
            clean.startsWith("audio/") || ext in setOf("mp3", "wav", "ogg", "m4a", "flac", "aac", "weba") -> "audio"
            clean == "application/pdf" || clean.startsWith("text/") || ext in setOf("pdf", "txt", "csv", "json", "md", "doc", "docx") -> "document"
            clean.contains("zip") || clean.contains("gzip") || ext in setOf("zip", "gz", "tar", "7z", "rar") -> "archive"
            else -> "other"
        }
    }
}

class SecurityHttpException(val statusCode: Int, override val message: String) : Exception(message)
