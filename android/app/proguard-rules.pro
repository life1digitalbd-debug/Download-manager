# Keep WebView JS bridge methods intact
-keepclassmembers class com.universalbrowser.app.AndroidDownloadBridge {
    @android.webkit.JavascriptInterface <methods>;
}
