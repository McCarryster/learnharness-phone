package ai.learnharness.phone

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.concurrent.thread

/**
 * LearnHarness for Android: a thin client for the LearnHarness desktop app's
 * private server. All data lives on the PC, so this app is always in sync with
 * it. First launch asks for the server address + phone password (shown on the
 * PC under  Menu > Phone Access…). After that it opens straight into the app.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var connectView: View
    private lateinit var errorView: View
    private lateinit var errorText: TextView
    private lateinit var urlField: EditText
    private lateinit var passField: EditText
    private lateinit var statusText: TextView
    private lateinit var connectButton: Button

    private var serverUrl: String? = null
    private var autoLoginTried = false
    private var pendingPermission: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val prefs by lazy { getSharedPreferences("lh", MODE_PRIVATE) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this).apply { setBackgroundColor(BG) }
        web = buildWebView()
        connectView = buildConnectView()
        errorView = buildErrorView()
        root.addView(web, match())
        root.addView(connectView, match())
        root.addView(errorView, match())
        setContentView(root)

        serverUrl = prefs.getString("url", null)
        if (serverUrl == null) showConnect() else openApp()
    }

    // ───────────────────────── screens ─────────────────────────

    private fun showOnly(which: View?) {
        web.visibility = if (which === web) View.VISIBLE else View.GONE
        connectView.visibility = if (which === connectView) View.VISIBLE else View.GONE
        errorView.visibility = if (which === errorView) View.VISIBLE else View.GONE
    }

    private fun showConnect() {
        urlField.setText(serverUrl ?: "")
        passField.setText("")
        statusText.text = ""
        connectButton.isEnabled = true
        showOnly(connectView)
    }

    private fun openApp() {
        val base = serverUrl ?: return showConnect()
        autoLoginTried = false
        showOnly(web)
        web.loadUrl("$base/")
    }

    private fun connect() {
        val base = normalize(urlField.text.toString())
        val password = passField.text.toString()
        if (base == null || password.length < 8) {
            statusText.text = "Enter the server address and the password shown on your PC."
            return
        }
        connectButton.isEnabled = false
        statusText.text = "Connecting…"
        thread {
            val problem = try {
                val c = URL("$base/__ping").openConnection() as HttpURLConnection
                c.connectTimeout = 8000; c.readTimeout = 8000
                val body = c.inputStream.bufferedReader().readText()
                if (c.responseCode == 200 && body.contains("learnharness")) null
                else "That address answered, but it is not a LearnHarness phone server."
            } catch (e: Exception) {
                "Cannot reach $base. Is the PC on, LearnHarness running, and Tailscale connected on this phone?"
            }
            runOnUiThread {
                connectButton.isEnabled = true
                if (problem != null) { statusText.text = problem; return@runOnUiThread }
                serverUrl = base
                prefs.edit().putString("url", base).putString("password", password).apply()
                login(password)
            }
        }
    }

    /** POSTs the password to the server's login form; the session cookie then lives in the WebView. */
    private fun login(password: String) {
        val base = serverUrl ?: return
        autoLoginTried = true
        showOnly(web)
        val body = "password=" + URLEncoder.encode(password, "UTF-8") + "&next=%2F"
        web.postUrl("$base/__login", body.toByteArray())
    }

    private fun normalize(input: String): String? {
        var s = input.trim().trimEnd('/')
        if (s.isEmpty()) return null
        if (!s.contains("://")) s = "https://$s"
        return try { URL(s); s } catch (e: Exception) { null }
    }

    // ───────────────────────── views ─────────────────────────

    private fun buildWebView(): WebView = WebView(this).apply {
        setBackgroundColor(BG)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)

        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url
                val home = serverUrl?.let { Uri.parse(it) }
                if (home != null && target.host == home.host) return false
                // Anything that isn't the user's server opens in the real browser.
                try { startActivity(Intent(Intent.ACTION_VIEW, target)) } catch (_: Exception) {}
                return true
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                CookieManager.getInstance().flush()
            }

            override fun onPageFinished(view: WebView, url: String) {
                // Session cookie expired (or password changed): sign in again silently once.
                if (url.contains("/__login") && !autoLoginTried) {
                    val saved = prefs.getString("password", null)
                    if (saved != null) login(saved)
                } else if (!url.contains("/__login")) {
                    autoLoginTried = false
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                errorText.text = "Can't reach your PC.\n\nMake sure it is on, LearnHarness is running, and Tailscale is connected on this phone."
                showOnly(errorView)
            }
        }

        webChromeClient = object : WebChromeClient() {
            // Dictation: grant the microphone to the user's own server only.
            override fun onPermissionRequest(request: PermissionRequest) {
                val home = serverUrl?.let { Uri.parse(it) }
                if (home == null || request.origin.host != home.host) { request.deny(); return }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.resources)
                } else {
                    pendingPermission = request
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
                }
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    startActivityForResult(params.createIntent(), REQ_FILE)
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }
        }
    }

    private fun buildConnectView(): View {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
            setBackgroundColor(BG)
        }
        col.addView(label("LearnHarness", 24f, Color.WHITE))
        col.addView(label("Connect to your PC. On the PC open LearnHarness → menu → Phone Access… to see the address and password.", 14f, MUTED).apply { setPadding(0, dp(8), 0, dp(20)) })
        urlField = field("https://my-pc.tailnet-name.ts.net", InputType.TYPE_TEXT_VARIATION_URI)
        passField = field("Phone password", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        connectButton = Button(this).apply { text = "Connect"; setOnClickListener { connect() } }
        statusText = label("", 14f, Color.rgb(248, 113, 113)).apply { setPadding(0, dp(12), 0, 0) }
        col.addView(urlField, LinearLayout.LayoutParams(-1, -2))
        col.addView(passField, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        col.addView(connectButton, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        col.addView(statusText)
        return col
    }

    private fun buildErrorView(): View {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
            setBackgroundColor(BG)
        }
        errorText = label("", 16f, Color.WHITE).apply { gravity = Gravity.CENTER }
        col.addView(errorText)
        col.addView(Button(this).apply { text = "Retry"; setOnClickListener { openApp() } }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(20) })
        col.addView(Button(this).apply { text = "Change server"; setOnClickListener { showConnect() } }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        return col
    }

    private fun label(text: String, size: Float, color: Int) = TextView(this).apply {
        this.text = text; textSize = size; setTextColor(color)
    }

    private fun field(hint: String, type: Int) = EditText(this).apply {
        this.hint = hint; inputType = type; setSingleLine(true)
        setTextColor(Color.WHITE); setHintTextColor(MUTED)
    }

    private fun match() = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    // ───────────────────────── results ─────────────────────────

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        if (code != REQ_AUDIO) return
        val req = pendingPermission ?: return
        pendingPermission = null
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) req.grant(req.resources) else req.deny()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_FILE) {
            fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.visibility == View.VISIBLE && web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onPause() { CookieManager.getInstance().flush(); super.onPause() }

    companion object {
        private const val REQ_AUDIO = 1
        private const val REQ_FILE = 2
        private val BG = Color.parseColor("#111111")
        private val MUTED = Color.parseColor("#9a9a9a")
    }
}
