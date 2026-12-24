package com.universalbrowser.app

import android.content.Context
import android.util.Base64
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

class AndroidAuthBridge(context: Context) {

    private val prefs = context.getSharedPreferences("ldbd_private_auth_v1", Context.MODE_PRIVATE)
    private val keySalt = "passcode_salt"
    private val keyHash = "passcode_hash"
    private val keyDeviceUnlocked = "device_unlocked"
    private val keyDeviceUnlockedExpiresAt = "device_unlocked_expires_at"
    private val sessionTtlMs = 24L * 60L * 60L * 1000L // 24 hours
    private val iterations = 120_000

    private fun deriveHash(passcode: String, salt: ByteArray): ByteArray {
        val spec = PBEKeySpec(passcode.toCharArray(), salt, iterations, 256)
        val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        return factory.generateSecret(spec).encoded
    }

    private fun isConfigured(): Boolean {
        return !prefs.getString(keySalt, null).isNullOrEmpty() &&
            !prefs.getString(keyHash, null).isNullOrEmpty()
    }

    @JavascriptInterface
    fun getStatusJson(): String {
        val configured = isConfigured()
        val now = System.currentTimeMillis()
        val storedUnlocked = prefs.getBoolean(keyDeviceUnlocked, false)
        val expiresAt = prefs.getLong(keyDeviceUnlockedExpiresAt, 0L)
        val unlocked = configured && storedUnlocked && expiresAt > now
        if (storedUnlocked && !unlocked) {
            prefs.edit()
                .putBoolean(keyDeviceUnlocked, false)
                .remove(keyDeviceUnlockedExpiresAt)
                .apply()
        }
        return JSONObject()
            .put("configured", configured)
            .put("authenticated", unlocked)
            .put("expiresAt", if (unlocked) expiresAt else JSONObject.NULL)
            .toString()
    }

    @JavascriptInterface
    fun setupPasscode(rawPasscode: String): String {
        val passcode = rawPasscode.trim()
        if (passcode.length < 6 || passcode.length > 64) {
            return JSONObject()
                .put("ok", false)
                .put("error", "Passcode must be between 6 and 64 characters.")
                .toString()
        }
        if (isConfigured()) {
            return JSONObject()
                .put("ok", false)
                .put("error", "Passcode is already configured on this device.")
                .toString()
        }
        val salt = ByteArray(16)
        SecureRandom().nextBytes(salt)
        val hash = deriveHash(passcode, salt)
        val expiresAt = System.currentTimeMillis() + sessionTtlMs
        prefs.edit()
            .putString(keySalt, Base64.encodeToString(salt, Base64.NO_WRAP))
            .putString(keyHash, Base64.encodeToString(hash, Base64.NO_WRAP))
            .putBoolean(keyDeviceUnlocked, true)
            .putLong(keyDeviceUnlockedExpiresAt, expiresAt)
            .apply()
        return JSONObject()
            .put("ok", true)
            .put("authenticated", true)
            .put("expiresAt", expiresAt)
            .toString()
    }

    @JavascriptInterface
    fun unlock(rawPasscode: String): String {
        val passcode = rawPasscode.trim()
        val saltStr = prefs.getString(keySalt, null)
        val hashStr = prefs.getString(keyHash, null)
        if (saltStr.isNullOrEmpty() || hashStr.isNullOrEmpty()) {
            return JSONObject()
                .put("ok", false)
                .put("error", "No passcode configured yet.")
                .toString()
        }
        val salt = Base64.decode(saltStr, Base64.NO_WRAP)
        val expected = Base64.decode(hashStr, Base64.NO_WRAP)
        val actual = deriveHash(passcode, salt)
        val match = MessageDigest.isEqual(expected, actual)
        if (!match) {
            return JSONObject()
                .put("ok", false)
                .put("error", "Incorrect passcode.")
                .toString()
        }
        val expiresAt = System.currentTimeMillis() + sessionTtlMs
        prefs.edit()
            .putBoolean(keyDeviceUnlocked, true)
            .putLong(keyDeviceUnlockedExpiresAt, expiresAt)
            .apply()
        return JSONObject()
            .put("ok", true)
            .put("authenticated", true)
            .put("expiresAt", expiresAt)
            .toString()
    }

    @JavascriptInterface
    fun lock(): Boolean {
        prefs.edit()
            .putBoolean(keyDeviceUnlocked, false)
            .remove(keyDeviceUnlockedExpiresAt)
            .apply()
        return true
    }
}
