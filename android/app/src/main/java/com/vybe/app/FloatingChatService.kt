package com.vybe.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.Bridge

class FloatingChatService : Service() {

    companion object {
        const val ACTION_START = "com.vybe.app.floating.START"
        const val ACTION_STOP = "com.vybe.app.floating.STOP"
        const val ACTION_EXPAND = "com.vybe.app.floating.EXPAND"
        const val ACTION_COLLAPSE = "com.vybe.app.floating.COLLAPSE"

        private const val CHANNEL_ID = "floating_chat"
        private const val MSG_CHANNEL_ID = "vybe_msgs"
        private const val NOTIFICATION_ID = 4101
        private const val BUBBLE_SIZE_DP = 56
        private const val PANEL_RATIO = 0.48f
        private const val PANEL_RADIUS_DP = 20
        private const val BUBBLE_RADIUS_DP = 18

        @Volatile
        var isRunning = false
            private set

        var bridge: Bridge? = null
        var appBaseUrl: String? = null

        private var instance: FloatingChatService? = null
        private val mainHandler = Handler(Looper.getMainLooper())

        fun expand() {
            mainHandler.post { instance?.setExpanded(true) }
        }

        fun collapse() {
            mainHandler.post { instance?.setExpanded(false) }
        }

        @Volatile
        var pendingPermissionRequest: PermissionRequest? = null
            private set

        // Вызывается из CallPermissionActivity после системного диалога.
        fun onCallPermissionsResult(granted: Boolean) {
            mainHandler.post {
                val req = pendingPermissionRequest ?: return@post
                pendingPermissionRequest = null
                if (granted) req.grant(req.resources) else req.deny()
            }
        }
    }

    private var windowManager: WindowManager? = null
    private var bubbleView: View? = null
    private var panelView: View? = null
    private var webView: WebView? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var panelParams: WindowManager.LayoutParams? = null
    private var expanded = false
    private var viewsCreated = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        isRunning = true
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                shutdown()
                return START_NOT_STICKY
            }
            ACTION_EXPAND -> {
                mainHandler.post { setExpanded(true) }
                return START_STICKY
            }
            ACTION_COLLAPSE -> {
                mainHandler.post { setExpanded(false) }
                return START_STICKY
            }
        }
        goForeground()
        if (Settings.canDrawOverlays(this)) {
            mainHandler.post { ensureViews(); showBubble() }
        } else {
            shutdown()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        removeViews()
        webView?.let {
            it.stopLoading()
            it.destroy()
        }
        webView = null
        instance = null
        isRunning = false
        super.onDestroy()
    }

    // ---------- Foreground ----------

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Плавающий чат",
            NotificationManager.IMPORTANCE_LOW
        ).apply { description = "Плавающий виджет чата VYBE поверх других приложений" }
        val msgs = NotificationChannel(
            MSG_CHANNEL_ID,
            "Сообщения",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply { description = "Новые сообщения VYBE" }
        getSystemService(NotificationManager::class.java)?.let {
            it.createNotificationChannel(channel)
            it.createNotificationChannel(msgs)
        }
    }

    private fun buildNotification(): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val pending = PendingIntent.getActivity(
            this, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_vybe)
            .setContentTitle("VYBE")
            .setContentText("Плавающий чат активен")
            .setContentIntent(pending)
            .setOngoing(true)
            .build()
    }

    private fun goForeground() {
        val type = if (Build.VERSION.SDK_INT >= 34) {
            android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), type)
    }

    // ---------- Окна ----------

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private fun ensureViews() {
        if (viewsCreated) return
        viewsCreated = true
        bubbleView = buildBubble()
        panelView = buildPanel()
    }

    private fun buildBubble(): View {
        val size = dp(BUBBLE_SIZE_DP)
        val bubble = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(BUBBLE_RADIUS_DP).toFloat()
                setColor(Color.parseColor("#1E0F3C"))
                setStroke(dp(2), Color.parseColor("#6C5CE7"))
            }
            elevation = dp(6).toFloat()
            clipToOutline = true
            outlineProvider = ViewOutlineProvider.BACKGROUND
        }
        val pad = dp(7)
        val icon = ImageView(this).apply {
            setImageDrawable(packageManager.getApplicationIcon(packageName))
            scaleType = ImageView.ScaleType.CENTER_CROP
        }
        bubble.addView(icon, FrameLayout.LayoutParams(size - pad * 2, size - pad * 2, Gravity.CENTER))

        bubble.setOnTouchListener(BubbleTouchListener())
        return bubble
    }

    private inner class BubbleTouchListener : View.OnTouchListener {
        private var downRawX = 0f
        private var downRawY = 0f
        private var startX = 0
        private var startY = 0
        private var moved = false

        override fun onTouch(v: View, event: MotionEvent): Boolean {
            val params = bubbleParams ?: return false
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    return true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downRawX).toInt()
                    val dy = (event.rawY - downRawY).toInt()
                    if (kotlin.math.abs(dx) > 8 || kotlin.math.abs(dy) > 8) moved = true
                    val size = dp(BUBBLE_SIZE_DP)
                    val metrics = resources.displayMetrics
                    params.x = (startX + dx).coerceIn(0, metrics.widthPixels - size)
                    params.y = (startY + dy).coerceIn(0, metrics.heightPixels - size - dp(80))
                    runCatching { windowManager?.updateViewLayout(v, params) }
                    return true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) setExpanded(true)
                    return true
                }
            }
            return false
        }
    }

    private fun buildPanel(): View {
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(PANEL_RADIUS_DP).toFloat()
                setColor(Color.parseColor("#17171F"))
            }
            elevation = dp(10).toFloat()
            clipToOutline = true
            outlineProvider = ViewOutlineProvider.BACKGROUND
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), 0, dp(8), 0)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(48)
            )
        }
        header.background = ColorDrawable(Color.parseColor("#23232F"))

        val title = TextView(this).apply {
            text = "VYBE"
            setTextColor(Color.WHITE)
            textSize = 16f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f)
        }
        header.addView(title)

        header.addView(headerButton("–") { setExpanded(false) })
        header.addView(headerButton("✕") { shutdown() })
        panel.addView(header)

        val wv = WebView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                loadWithOverviewMode = true
                useWideViewPort = true
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
                cacheMode = WebSettings.LOAD_DEFAULT
            }
            isFocusable = true
            isFocusableInTouchMode = true
            setBackgroundColor(Color.parseColor("#17171F"))
            // getUserMedia (звонки): разрешаем камеру/микрофон,
            // при отсутствии runtime-разрешений запускаем CallPermissionActivity.
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val res = request.resources
                    val needsCam = res.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                    val needsMic = res.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (!needsCam && !needsMic) {
                        request.grant(res)
                        return
                    }
                    val missing = mutableListOf<String>()
                    if (needsCam && ContextCompat.checkSelfPermission(
                            this@FloatingChatService, Manifest.permission.CAMERA
                        ) != PackageManager.PERMISSION_GRANTED
                    ) missing.add(Manifest.permission.CAMERA)
                    if (needsMic && ContextCompat.checkSelfPermission(
                            this@FloatingChatService, Manifest.permission.RECORD_AUDIO
                        ) != PackageManager.PERMISSION_GRANTED
                    ) missing.add(Manifest.permission.RECORD_AUDIO)
                    if (missing.isEmpty()) {
                        request.grant(res)
                        return
                    }
                    pendingPermissionRequest?.deny()
                    pendingPermissionRequest = request
                    runCatching {
                        startActivity(
                            Intent(this@FloatingChatService, CallPermissionActivity::class.java)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        )
                    }.onFailure {
                        pendingPermissionRequest?.deny()
                        pendingPermissionRequest = null
                    }
                }
            }
            addJavascriptInterface(VybeBridge(), "VybeNotify")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return bridge?.localServer?.shouldInterceptRequest(request)
                }
            }
        }
        panel.addView(wv)
        webView = wv
        wv.loadUrl(messengerUrl())
        return panel
    }

    private fun headerButton(label: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
            text = label
            setTextColor(Color.parseColor("#B9B9C7"))
            textSize = 20f
            gravity = Gravity.CENTER
            val pad = dp(12)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(dp(44), LinearLayout.LayoutParams.MATCH_PARENT)
            setOnClickListener { onClick() }
        }
    }

    // JS-мост для системных уведомлений из плавающего WebView
    // (там нет Capacitor bridge, поэтому LocalNotifications недоступен).
    inner class VybeBridge {
        @JavascriptInterface
        fun notify(title: String, body: String) {
            runCatching { postMessageNotification(title, body) }
        }
    }

    private fun postMessageNotification(title: String, body: String) {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        val expand = PendingIntent.getService(
            this, 4102,
            Intent(this, FloatingChatService::class.java).setAction(ACTION_EXPAND),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val n = Notification.Builder(this, MSG_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_vybe)
            .setContentTitle(title.ifBlank { "VYBE" })
            .setContentText(body)
            .setContentIntent(expand)
            .setAutoCancel(true)
            .build()
        nm.notify(((System.currentTimeMillis() % 100000).toInt()) + 100, n)
    }

    private fun messengerUrl(): String {
        val base = appBaseUrl
        return if (base != null) {
            "$base/new-app.html?floating=1"
        } else {
            "file:///android_asset/public/new-app.html?floating=1"
        }
    }

    private fun showBubble() {
        val wm = windowManager ?: return
        val bubble = bubbleView ?: return
        if (bubbleParams == null) {
            val size = dp(BUBBLE_SIZE_DP)
            bubbleParams = WindowManager.LayoutParams(
                size, size,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                val metrics = resources.displayMetrics
                x = metrics.widthPixels - size - dp(16)
                y = metrics.heightPixels / 3
            }
        }
        if (expanded) return
        if (!bubble.isAttachedToWindow()) {
            runCatching { wm.addView(bubble, bubbleParams) }
        }
    }

    private fun showPanel() {
        val wm = windowManager ?: return
        val panel = panelView ?: return
        if (panelParams == null) {
            // Строго квадратное окно ~¼ экрана: сторона = 48% ширины экрана
            // (в альбомной ориентации ограничено высотой, чтобы не вылезать за экран).
            val dm = resources.displayMetrics
            val size = (minOf(dm.widthPixels, dm.heightPixels) * PANEL_RATIO).toInt()
            panelParams = WindowManager.LayoutParams(
                size, size,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                // Без FLAG_NOT_FOCUSABLE окно фокусируемое — иначе не появится
                // экранная клавиатура при вводе в WebView.
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT
            ).apply {
                // Клавиатура не сдвигает и не ресайзит окно — квадрат
                // остаётся на месте; панель прижата к верхней половине,
                // чтобы поле ввода не оказывалось под клавиатурой.
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                y = resources.displayMetrics.heightPixels / 14
                softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING or
                    WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN
            }
        }
        if (!panel.isAttachedToWindow()) {
            runCatching { wm.addView(panel, panelParams) }
        }
    }

    private fun setExpanded(value: Boolean) {
        ensureViews()
        if (value == expanded) {
            if (value) showPanel() else showBubble()
            return
        }
        expanded = value
        val wm = windowManager ?: return
        val bubble = bubbleView
        val panel = panelView
        if (value) {
            bubble?.let { if (it.isAttachedToWindow()) runCatching { wm.removeView(it) } }
            panel?.let { showPanel() }
        } else {
            panel?.let { if (it.isAttachedToWindow()) runCatching { wm.removeView(it) } }
            bubble?.let { showBubble() }
        }
    }

    private fun removeViews() {
        val wm = windowManager ?: return
        bubbleView?.let { if (it.isAttachedToWindow()) runCatching { wm.removeView(it) } }
        panelView?.let { if (it.isAttachedToWindow()) runCatching { wm.removeView(it) } }
    }

    private fun shutdown() {
        removeViews()
        webView?.let {
            it.stopLoading()
            it.destroy()
        }
        webView = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }
}
