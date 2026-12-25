package io.github.seriousrising.discshelf

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.AtomicFile
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

internal const val HOST = "appassets.androidplatform.net"
private val API_HOSTS = setOf("thediscdb.com", "api.upcitemdb.com", "api.themoviedb.org")
private val IMAGE_HOSTS = setOf("thediscdb.com", "image.tmdb.org")
private const val MAX_BYTES = 20_000_000

/** Shows the page in assets/ and gives it the things a page cannot do: scan, save, fetch and pick files. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private val background = Executors.newFixedThreadPool(4)
    private val collection by lazy { AtomicFile(File(filesDir, "collection.json")) }
    private val covers by lazy { File(noBackupFilesDir, "covers").apply { mkdirs() } }
    private var exporting: String? = null

    private val scanner by lazy {
        GmsBarcodeScanning.getClient(
            this,
            GmsBarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_UPC_A, Barcode.FORMAT_EAN_13)
                .enableAutoZoom()
                .build(),
        )
    }

    private val exportFile = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val json = exporting
        exporting = null
        if (uri != null) background.execute {
            val saved = json != null && runCatching {
                contentResolver.openOutputStream(uri, "wt")!!.use { it.write(json.toByteArray()) }
            }.isSuccess
            tell("exported", saved)
        }
    }

    private val importFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) background.execute {
            val json = runCatching { contentResolver.openInputStream(uri)!!.use { String(it.readLimited()) } }
            tell("imported", json.getOrDefault("unreadable"))
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            addJavascriptInterface(Bridge(), "Android")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val url = request.url
                    if (url.host != HOST) return missing()
                    return if (url.path == "/cover") cover(url.getQueryParameter("u")) else assets.shouldInterceptRequest(url) ?: missing()
                }

                // The bridge is reachable from any page shown here, so only the app's own page may load.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == HOST) return false
                    if (request.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                    return true
                }
            }
        }
        root = FrameLayout(this).apply { addView(web) }
        setContentView(root)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        onBackPressedDispatcher.addCallback(this) {
            web.evaluateJavascript("onNative('back')") { handled -> if (handled != "true") finish() }
        }
        // A sideloaded app does not get the scanner module at install time, so ask for it before the first scan.
        ModuleInstall.getClient(this).installModules(ModuleInstallRequest.newBuilder().addApi(scanner).build())
        web.loadUrl("https://$HOST/assets/index.html")
    }

    override fun onDestroy() {
        background.shutdown()
        web.destroy()
        super.onDestroy()
    }

    /** Calls onNative(name, ...args) in the page. JSONArray does the quoting. */
    private fun tell(vararg message: Any) = runOnUiThread {
        if (!isDestroyed) web.evaluateJavascript("onNative(...${JSONArray(message)})", null)
    }

    private fun missing() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)

    /** Serves a cover from the phone, fetching it the first time. Runs on a WebView worker thread. */
    private fun cover(address: String?): WebResourceResponse {
        val url = address?.let(Uri::parse) ?: return missing()
        val name = MessageDigest.getInstance("SHA-256").digest(address.toByteArray()).joinToString("") { "%02x".format(it) }
        val file = File(covers, name)
        if (!file.exists()) {
            try {
                val image = connect(url, IMAGE_HOSTS).run {
                    try {
                        if (responseCode != 200 || contentType?.startsWith("image/") != true) return missing()
                        inputStream.readLimited()
                    } finally {
                        disconnect()
                    }
                }
                val partial = File.createTempFile("new", null, covers)
                partial.writeBytes(image)
                partial.renameTo(file)
            } catch (e: IOException) {
                return missing()
            }
        }
        return WebResourceResponse("image/*", null, file.inputStream())
    }

    private fun connect(url: Uri, hosts: Set<String>): HttpURLConnection {
        if (url.scheme != "https" || url.host !in hosts) throw IOException("Host not allowed")
        return (URL(url.toString()).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 20_000
            instanceFollowRedirects = false
            setRequestProperty("User-Agent", "DiscShelf/1.0")
        }
    }

    private fun InputStream.readLimited(): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16_384)
        while (true) {
            val n = read(buffer)
            if (n < 0) return out.toByteArray()
            out.write(buffer, 0, n)
            if (out.size() > MAX_BYTES) throw IOException("Too large")
        }
    }

    /** The page's `Android` object. Its methods run on a WebView thread, not the main one. */
    inner class Bridge {
        @JavascriptInterface
        fun load(): String = if (collection.baseFile.exists()) String(collection.readFully()) else ""

        @JavascriptInterface
        fun save(json: String): Boolean {
            val out = try { collection.startWrite() } catch (e: IOException) { return false }
            return try {
                out.write(json.toByteArray())
                collection.finishWrite(out)
                true
            } catch (e: IOException) {
                collection.failWrite(out)
                false
            }
        }

        @JavascriptInterface
        fun request(id: Int, url: String, body: String, token: String) = background.execute {
            try {
                connect(Uri.parse(url), API_HOSTS).run {
                    try {
                        setRequestProperty("Accept", "application/json")
                        if (token.isNotEmpty()) setRequestProperty("Authorization", "Bearer $token")
                        if (body.isNotEmpty()) {
                            doOutput = true
                            setRequestProperty("Content-Type", "application/json")
                            outputStream.use { it.write(body.toByteArray()) }
                        }
                        val status = responseCode
                        tell("response", id, status, if (status == 200) String(inputStream.readLimited()) else "")
                    } finally {
                        disconnect()
                    }
                }
            } catch (e: Exception) {
                tell("response", id, 0, "")
            }
        }

        @JavascriptInterface
        fun scan() = runOnUiThread {
            scanner.startScan()
                .addOnSuccessListener { code -> tell("scanned", code.rawValue.orEmpty()) }
                .addOnFailureListener {
                    tell("scanFailed", "The scanner is not ready. Google Play may still be downloading it, so wait a minute and try again.")
                }
        }

        @JavascriptInterface
        fun exportFile(name: String, json: String) = runOnUiThread {
            exporting = json
            runCatching { exportFile.launch(name) }.onFailure { tell("exported", false) }
        }

        @JavascriptInterface
        fun importFile() = runOnUiThread {
            // Some file apps label a .json download as plain text or unknown data.
            runCatching { importFile.launch(arrayOf("application/json", "text/*", "application/octet-stream")) }
        }

        @JavascriptInterface
        fun theme(dark: Boolean) = runOnUiThread {
            root.setBackgroundColor(Color.parseColor(if (dark) "#0D0F17" else "#F7F4EE"))
            WindowCompat.getInsetsController(window, web).run {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
}
