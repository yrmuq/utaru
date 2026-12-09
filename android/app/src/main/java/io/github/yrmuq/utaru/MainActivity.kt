package io.github.yrmuq.utaru

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import io.github.yrmuq.utaru.databinding.ActivityMainBinding
import java.io.File
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_SERVER_ID = "utaru_server_id"
        const val EXTRA_PROFILE = "utaru_profile"
        const val EXTRA_PROJECT = "utaru_project"
        const val EXTRA_CHAT = "utaru_chat"
    }

    private lateinit var binding: ActivityMainBinding
    private lateinit var store: ServerStore
    private val io = Executors.newSingleThreadExecutor()
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var cameraOutputUri: Uri? = null
    private var biometricVerified = false
    private var pendingDeepLink: Bundle? = null

    private val requestNotifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = fileChooserCallback
        fileChooserCallback = null
        if (callback == null) return@registerForActivityResult
        val uris = mutableListOf<Uri>()
        if (result.resultCode == RESULT_OK) {
            val data = result.data
            if (data?.clipData != null) {
                for (i in 0 until data.clipData!!.itemCount) {
                    data.clipData!!.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else if (data?.data != null) {
                uris.add(data.data!!)
            } else if (cameraOutputUri != null) {
                uris.add(cameraOutputUri!!)
            }
        }
        cameraOutputUri = null
        callback.onReceiveValue(uris.toTypedArray())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        store = ServerStore(this)
        pendingDeepLink = intent?.extras

        setupWebView()
        setupLoginUi()
        setupBackNavigation()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (store.biometricLock && store.activeServer() != null) {
            authenticateBiometric { openActiveOrLogin() }
        } else {
            biometricVerified = true
            openActiveOrLogin()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingDeepLink = intent.extras
        val targetServerId = pendingDeepLink?.getString(EXTRA_SERVER_ID)
        if (!targetServerId.isNullOrBlank() && store.findById(targetServerId) != null) {
            store.activeServerId = targetServerId
        }
        if (biometricVerified) {
            openActiveOrLogin()
        }
    }

    private fun authenticateBiometric(onSuccess: () -> Unit) {
        val manager = BiometricManager.from(this)
        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.BIOMETRIC_WEAK or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        if (manager.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            biometricVerified = true
            onSuccess()
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    biometricVerified = true
                    onSuccess()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    Toast.makeText(this@MainActivity, errString, Toast.LENGTH_SHORT).show()
                    finish()
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_prompt_title))
            .setSubtitle(getString(R.string.biometric_prompt_subtitle))
            .setAllowedAuthenticators(authenticators)
            .build()
        prompt.authenticate(info)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val settings: WebSettings = binding.webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.mediaPlaybackRequiresUserGesture = false

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(binding.webView, false)

        binding.webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url ?: return false
                val activeBase = store.activeServer()?.baseUrl?.let { Uri.parse(it) }
                if (activeBase != null && url.host == activeBase.host && url.scheme == activeBase.scheme) {
                    return false
                }
                startActivity(Intent(Intent.ACTION_VIEW, url))
                return true
            }
        }

        binding.webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                binding.webProgress.progress = newProgress
                binding.webProgress.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                val cameraIntent = createCameraIntent()
                val chooser = Intent.createChooser(contentIntent, getString(R.string.app_name)).apply {
                    if (cameraIntent != null) putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                }
                fileChooserLauncher.launch(chooser)
                return true
            }
        }

        binding.webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val cookie = CookieManager.getInstance().getCookie(url)
            val req = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(mimeType)
                if (!cookie.isNullOrBlank()) addRequestHeader("Cookie", cookie)
                addRequestHeader("User-Agent", userAgent)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
            }
            val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(req)
            Toast.makeText(this, "Загрузка началась", Toast.LENGTH_SHORT).show()
        }

        binding.switchServerBtn.setOnClickListener { showServerPickerDialog() }
        binding.appSettingsBtn.setOnClickListener { showAppSettingsDialog() }
    }

    private fun createCameraIntent(): Intent? {
        return runCatching {
            val dir = File(cacheDir, "captures").apply { mkdirs() }
            val file = File.createTempFile("utaru_", ".jpg", dir)
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            cameraOutputUri = uri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            }
        }.getOrNull()
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (binding.workspaceContainer.visibility == View.VISIBLE && binding.webView.canGoBack()) {
                        binding.webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            },
        )
    }

    private fun setupLoginUi() {
        binding.loginSubmitBtn.setOnClickListener { submitLogin() }
        binding.openSetupBtn.setOnClickListener {
            val rawUrl = binding.inputServerUrl.text?.toString().orEmpty()
            runCatching { UtaruApi.normalizeUrl(rawUrl) }
                .onSuccess { url ->
                    binding.loginContainer.visibility = View.GONE
                    binding.workspaceContainer.visibility = View.VISIBLE
                    binding.serverTitle.text = binding.inputServerName.text?.toString()?.ifBlank { url } ?: url
                    binding.webView.loadUrl(url)
                }
                .onFailure { showLoginError(it.message ?: "Ошибка URL") }
        }
    }

    private fun showLoginError(message: String?) {
        binding.loginError.text = message ?: ""
        binding.loginError.visibility = if (message.isNullOrBlank()) View.GONE else View.VISIBLE
    }

    private fun renderSavedServersInLogin() {
        val servers = store.listServers()
        binding.savedServersBox.removeAllViews()
        binding.savedServersBox.visibility = if (servers.isEmpty()) View.GONE else View.VISIBLE
        for (server in servers) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
            }
            val pickBtn = Button(this).apply {
                text = "${server.name} (${server.baseUrl})"
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                setOnClickListener {
                    store.activeServerId = server.id
                    openActiveOrLogin()
                }
            }
            row.addView(pickBtn)
            binding.savedServersBox.addView(row)
        }
    }

    private fun submitLogin() {
        showLoginError(null)
        binding.openSetupBtn.visibility = View.GONE
        val rawUrl = binding.inputServerUrl.text?.toString().orEmpty()
        val serverUrl = try {
            UtaruApi.normalizeUrl(rawUrl)
        } catch (e: Exception) {
            showLoginError(e.message)
            return
        }
        val name = binding.inputServerName.text?.toString()?.trim()?.ifEmpty { Uri.parse(serverUrl).host ?: "Utaru" } ?: "Utaru"
        val user = binding.inputUsername.text?.toString()?.trim().orEmpty()
        val pass = binding.inputPassword.text?.toString().orEmpty()
        val totp = binding.inputTotp.text?.toString()?.trim()
        if (user.isBlank() || pass.isBlank()) {
            showLoginError("Введите логин и пароль")
            return
        }
        binding.loginSubmitBtn.isEnabled = false
        io.execute {
            try {
                val status = UtaruApi.checkAuthStatus(serverUrl)
                if (status.setupRequired) {
                    runOnUiThread {
                        binding.loginSubmitBtn.isEnabled = true
                        showLoginError(getString(R.string.setup_required_hint))
                        binding.openSetupBtn.visibility = View.VISIBLE
                    }
                    return@execute
                }
                val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
                val login = UtaruApi.loginDevice(serverUrl, user, pass, totp, deviceName)
                val mobileStatus = UtaruApi.fetchMobileStatus(serverUrl, login.deviceToken)
                val saved = store.saveServer(
                    ServerEntry(
                        id = "",
                        name = name,
                        baseUrl = serverUrl,
                        username = login.username,
                        deviceId = login.deviceId,
                        deviceToken = login.deviceToken,
                        notificationChannel = mobileStatus.channel,
                        firebaseClient = mobileStatus.firebaseClient,
                        ntfy = mobileStatus.ntfy,
                    ),
                )
                if (mobileStatus.channel == "firebase" && mobileStatus.firebaseClient.isValid) {
                    UtaruFirebaseMessagingService.syncDynamicConfig(this, saved)
                }
                runOnUiThread {
                    binding.loginSubmitBtn.isEnabled = true
                    binding.inputPassword.setText("")
                    binding.inputTotp.setText("")
                    binding.totpLayout.visibility = View.GONE
                    openServerWorkspace(saved)
                }
            } catch (e: ApiFault) {
                runOnUiThread {
                    binding.loginSubmitBtn.isEnabled = true
                    if (e.code == "UTR-552") {
                        binding.totpLayout.visibility = View.VISIBLE
                        binding.inputTotp.requestFocus()
                    }
                    showLoginError(e.message)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    binding.loginSubmitBtn.isEnabled = true
                    showLoginError(e.message ?: "Не удалось подключиться к серверу")
                }
            }
        }
    }

    private fun openActiveOrLogin() {
        val active = store.activeServer()
        if (active == null || active.deviceToken.isBlank()) {
            showLoginView()
        } else {
            openServerWorkspace(active)
        }
    }

    private fun showLoginView() {
        binding.workspaceContainer.visibility = View.GONE
        binding.loginContainer.visibility = View.VISIBLE
        renderSavedServersInLogin()
    }

    private fun openServerWorkspace(server: ServerEntry) {
        binding.loginContainer.visibility = View.GONE
        binding.workspaceContainer.visibility = View.VISIBLE
        binding.serverTitle.text = server.name
        binding.bgStatusChip.visibility = View.VISIBLE
        binding.bgStatusChip.text = server.notificationChannel.uppercase()
        UtaruBackgroundService.sync(this)

        val deep = pendingDeepLink
        pendingDeepLink = null
        val targetUrl = buildTargetUrl(server.baseUrl, deep)

        io.execute {
            try {
                val cookie = UtaruApi.createWebViewCookie(server.baseUrl, server.deviceToken)
                val status = UtaruApi.fetchMobileStatus(server.baseUrl, server.deviceToken)
                val updated = server.copy(
                    notificationChannel = status.channel,
                    firebaseClient = status.firebaseClient,
                    ntfy = status.ntfy,
                )
                store.saveServer(updated)
                if (status.channel == "firebase" && status.firebaseClient.isValid) {
                    UtaruFirebaseMessagingService.syncDynamicConfig(this, updated)
                }
                runOnUiThread {
                    binding.bgStatusChip.text = status.channel.uppercase()
                    val cm = CookieManager.getInstance()
                    cm.setCookie(server.baseUrl, cookie)
                    cm.flush()
                    binding.webView.loadUrl(targetUrl)
                }
            } catch (e: ApiFault) {
                runOnUiThread {
                    if (e.status == 401) {
                        Toast.makeText(this, "Устройство было отключено на сервере", Toast.LENGTH_LONG).show()
                        store.removeServer(server.id)
                        UtaruBackgroundService.sync(this)
                        showLoginView()
                    } else {
                        Toast.makeText(this, e.message, Toast.LENGTH_LONG).show()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(this, e.message ?: "Ошибка сети", Toast.LENGTH_SHORT).show()
                    binding.webView.loadUrl(targetUrl)
                }
            }
        }
    }

    private fun buildTargetUrl(baseUrl: String, extras: Bundle?): String {
        val project = extras?.getString(EXTRA_PROJECT)
        val chat = extras?.getString(EXTRA_CHAT)
        val profile = extras?.getString(EXTRA_PROFILE)
        if (project.isNullOrBlank() && chat.isNullOrBlank()) return baseUrl
        val builder = Uri.parse(baseUrl).buildUpon()
        if (!profile.isNullOrBlank()) builder.appendQueryParameter("profile", profile)
        if (!project.isNullOrBlank()) builder.appendQueryParameter("project", project)
        if (!chat.isNullOrBlank()) builder.appendQueryParameter("chat", chat)
        return builder.build().toString()
    }

    private fun showServerPickerDialog() {
        val servers = store.listServers()
        val labels = servers.map { "${it.name} — ${it.baseUrl}" } + getString(R.string.add_server)
        AlertDialog.Builder(this)
            .setTitle(R.string.switch_server)
            .setItems(labels.toTypedArray()) { _, which ->
                if (which == servers.size) {
                    binding.inputServerName.setText("")
                    binding.inputServerUrl.setText("")
                    binding.inputUsername.setText("")
                    binding.inputPassword.setText("")
                    binding.inputTotp.setText("")
                    binding.totpLayout.visibility = View.GONE
                    showLoginView()
                } else {
                    val chosen = servers[which]
                    store.activeServerId = chosen.id
                    openServerWorkspace(chosen)
                }
            }
            .show()
    }

    private fun showAppSettingsDialog() {
        val options = arrayOf(
            "${getString(R.string.biometric_lock)}: ${if (store.biometricLock) "ВКЛ" else "ВЫКЛ"}",
            "${getString(R.string.background_always)}: ${if (store.backgroundAlways) "ВКЛ" else "ВЫКЛ"}",
            getString(R.string.sign_out_server),
        )
        AlertDialog.Builder(this)
            .setTitle(R.string.app_settings)
            .setItems(options) { _, which ->
                when (which) {
                    0 -> {
                        store.biometricLock = !store.biometricLock
                        Toast.makeText(this, if (store.biometricLock) "Защита отпечатком включена" else "Защита отпечатком выключена", Toast.LENGTH_SHORT).show()
                    }
                    1 -> {
                        store.backgroundAlways = !store.backgroundAlways
                        UtaruBackgroundService.sync(this)
                    }
                    2 -> {
                        val active = store.activeServer()
                        if (active != null) {
                            io.execute { runCatching { UtaruApi.revokeDevice(active.baseUrl, active.deviceToken, active.deviceId) } }
                            store.removeServer(active.id)
                        }
                        CookieManager.getInstance().removeAllCookies(null)
                        UtaruBackgroundService.sync(this)
                        openActiveOrLogin()
                    }
                }
            }
            .show()
    }

    override fun onDestroy() {
        io.shutdownNow()
        super.onDestroy()
    }
}
