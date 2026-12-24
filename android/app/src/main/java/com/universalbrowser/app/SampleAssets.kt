package com.universalbrowser.app

import android.content.Context
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class SampleAsset(
    val bytes: ByteArray,
    val mimeType: String,
    val filename: String
)

object SampleAssets {
    private val cache = HashMap<String, SampleAsset>()

    val portalHtml: String = """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>Public Media &amp; Resource Sandbox — Universal Browser</title>
          <meta name="description" content="A clean, publicly accessible test page with animated GIF, animated WebP, APNG, MP4, WebM video, static images, SVG graphics, PDF documentation, and resumable ZIP archives." />
          <meta property="og:image" content="/api/sample/cobalt-horizon.png" />
        </head>
        <body>
          <article>
            <h1>Public Media &amp; Download Sandbox</h1>
            <p>This page is hosted cleanly by the application to demonstrate real webpage inspection, animated GIF/WebP/APNG preservation, MP4/WebM streaming, original-vs-thumbnail extraction, and byte-range resumable downloads.</p>
            <h2>Animated Images &amp; Motion Media</h2>
            <figure>
              <a href="/api/sample/animated-orbit.gif">
                <img src="/api/sample/static-poster.jpg" data-original="/api/sample/animated-orbit.gif" width="320" height="240" alt="Animated Orbit GIF (wrapped with static JPEG thumbnail)" />
              </a>
              <figcaption>Animated Orbit GIF (wrapped with static JPEG poster thumbnail)</figcaption>
            </figure>
            <figure>
              <img src="/api/sample/animated-pulse.webp" width="320" height="240" alt="Animated Pulse WebP Graphic" />
              <figcaption>Animated Pulse (Animated WebP)</figcaption>
            </figure>
            <figure>
              <img src="/api/sample/animated-beacon.apng" width="320" height="240" alt="Animated Beacon APNG Sequence" />
              <figcaption>Animated Beacon (APNG)</figcaption>
            </figure>
            <h2>Playable Video &amp; Static-Preview-Only Examples</h2>
            <figure>
              <video poster="/api/sample/cobalt-horizon.png" controls loop muted playsinline>
                <source src="/api/sample/sample-motion.mp4" type="video/mp4" />
                <source src="/api/sample/sample-motion.webm" type="video/webm" />
              </video>
              <figcaption>Sample Motion Video (MP4 + WebM with audio)</figcaption>
            </figure>
            <figure>
              <video poster="/api/sample/static-poster.jpg" src="blob:https://example.org/protected-media-stream"></video>
              <figcaption>Streamed Blob Video (exposes static JPEG poster only)</figcaption>
            </figure>
            <h2>Static Artwork &amp; Vector Images</h2>
            <img src="/api/sample/cobalt-horizon.png" width="800" height="500" alt="Cobalt Horizon Procedural PNG Artwork" />
            <img src="/api/sample/emerald-wave.png" width="800" height="500" alt="Emerald Wave Procedural PNG Artwork" />
            <img src="/api/sample/static-poster.jpg" width="320" height="240" alt="Static Poster Reference JPEG" />
            <img src="/api/sample/vector-blueprint.svg" width="960" height="540" alt="Vector Blueprint SVG Diagram" />
            <h2>Downloadable Documents &amp; Archives</h2>
            <ul>
              <li><a href="/api/sample/reference-guide.pdf">Download Reference Guide (PDF)</a></li>
              <li><a href="/api/sample/starter-bundle.zip">Download Starter Bundle (ZIP)</a></li>
              <li><a href="/api/sample/resumable-media-pack.zip">Download Resumable Media Pack (1.4 MB ZIP)</a></li>
              <li><a href="https://example.com">Visit Example.com</a></li>
            </ul>
          </article>
        </body>
        </html>
    """.trimIndent()

    private fun readAssetFixture(context: Context, name: String): ByteArray? {
        return try {
            context.assets.open("fixtures/$name").use { it.readBytes() }
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    fun getAsset(context: Context, name: String): SampleAsset? {
        if (cache.isEmpty()) {
            cache["cobalt-horizon.png"] = SampleAsset(createSamplePng(800, 500, true), "image/png", "cobalt-horizon.png")
            cache["emerald-wave.png"] = SampleAsset(createSamplePng(800, 500, false), "image/png", "emerald-wave.png")
            cache["vector-blueprint.svg"] = SampleAsset(createSampleSvg().toByteArray(Charsets.UTF_8), "image/svg+xml", "vector-blueprint.svg")
            cache["reference-guide.pdf"] = SampleAsset(createSamplePdf(), "application/pdf", "reference-guide.pdf")
            cache["starter-bundle.zip"] = SampleAsset(createSampleZip("universal-browser-readme.txt", "Universal Browser & Download Manager\nSample authorized ZIP archive.\n"), "application/zip", "starter-bundle.zip")
            cache["resumable-media-pack.zip"] = SampleAsset(createResumableZip(), "application/zip", "resumable-media-pack.zip")

            val fixtures = listOf(
                "animated-orbit.gif" to "image/gif",
                "animated-pulse.webp" to "image/webp",
                "animated-beacon.apng" to "image/apng",
                "sample-motion.mp4" to "video/mp4",
                "sample-motion.webm" to "video/webm",
                "static-poster.jpg" to "image/jpeg"
            )
            for ((fixtureName, mimeType) in fixtures) {
                readAssetFixture(context, fixtureName)?.let { bytes ->
                    cache[fixtureName] = SampleAsset(bytes, mimeType, fixtureName)
                }
            }
        }
        return cache[name]
    }

    private fun pngChunk(type: String, data: ByteArray): ByteArray {
        val typeBytes = type.toByteArray(Charsets.US_ASCII)
        val crc = CRC32().apply {
            update(typeBytes)
            update(data)
        }.value
        val out = ByteArrayOutputStream(12 + data.size)
        val buf = ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN)
        buf.putInt(data.size)
        out.write(buf.array())
        out.write(typeBytes)
        out.write(data)
        buf.clear()
        buf.putInt(crc.toInt())
        out.write(buf.array())
        return out.toByteArray()
    }

    private fun createSamplePng(width: Int, height: Int, cobalt: Boolean): ByteArray {
        val ihdr = ByteBuffer.allocate(13).order(ByteOrder.BIG_ENDIAN).apply {
            putInt(width)
            putInt(height)
            put(8)
            put(2)
            put(0)
            put(0)
            put(0)
        }.array()

        val stride = width * 3 + 1
        val raw = ByteArray(stride * height)
        for (y in 0 until height) {
            val rowStart = y * stride
            raw[rowStart] = 0
            val fy = y.toDouble() / height
            for (x in 0 until width) {
                val idx = rowStart + 1 + x * 3
                val fx = x.toDouble() / width
                if (cobalt) {
                    raw[idx] = (24 + (45 * fx).toInt()).toByte()
                    raw[idx + 1] = (70 + (100 * (1.0 - fy)).toInt()).toByte()
                    raw[idx + 2] = (165 + (80 * fx).toInt()).toByte()
                } else {
                    raw[idx] = (18 + (30 * fx).toInt()).toByte()
                    raw[idx + 1] = (115 + (95 * (1.0 - fy)).toInt()).toByte()
                    raw[idx + 2] = (95 + (75 * fx).toInt()).toByte()
                }
            }
        }

        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val compressedOut = ByteArrayOutputStream()
        val tmp = ByteArray(8192)
        while (!deflater.finished()) {
            val count = deflater.deflate(tmp)
            compressedOut.write(tmp, 0, count)
        }
        deflater.end()

        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(137.toByte(), 80, 78, 71, 13, 10, 26, 10))
        out.write(pngChunk("IHDR", ihdr))
        out.write(pngChunk("IDAT", compressedOut.toByteArray()))
        out.write(pngChunk("IEND", ByteArray(0)))
        return out.toByteArray()
    }

    private fun createSampleSvg(): String = """
        <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
          <defs>
            <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#0f172a"/>
              <stop offset="100%" stop-color="#1d4ed8"/>
            </linearGradient>
          </defs>
          <rect width="960" height="540" fill="url(#bg)"/>
          <circle cx="480" cy="270" r="150" fill="none" stroke="#60a5fa" stroke-width="4" opacity="0.6"/>
          <text x="480" y="270" fill="#f8fafc" font-family="sans-serif" font-size="28" font-weight="600" text-anchor="middle">Universal Browser Sample Vector</text>
        </svg>
    """.trimIndent()

    private fun createSamplePdf(): ByteArray {
        val pdf = listOf(
            "%PDF-1.4",
            "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
            "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
            "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
            "4 0 obj << /Length 138 >> stream",
            "BT /F1 18 Tf 72 700 Td (Universal Browser & Download Manager) Tj 0 -28 Td /F1 12 Tf (Sample Authorized PDF Document) Tj ET",
            "endstream endobj",
            "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
            "xref",
            "0 6",
            "0000000000 65535 f ",
            "0000000009 00000 n ",
            "0000000058 00000 n ",
            "0000000115 00000 n ",
            "0000000241 00000 n ",
            "0000000430 00000 n ",
            "trailer << /Size 6 /Root 1 0 R >>",
            "startxref",
            "500",
            "%%EOF"
        ).joinToString("\n")
        return pdf.toByteArray(Charsets.UTF_8)
    }

    private fun createSampleZip(entryName: String, content: String): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zos ->
            zos.putNextEntry(ZipEntry(entryName))
            zos.write(content.toByteArray(Charsets.UTF_8))
            zos.closeEntry()
        }
        return out.toByteArray()
    }

    private fun createResumableZip(): ByteArray {
        val sb = StringBuilder()
        val line = "Universal Browser & Download Manager - Resumable Media Pack Sample Line.\n"
        repeat(8000) { sb.append(line) }
        return createSampleZip("sample-media-pack.txt", sb.toString())
    }
}
