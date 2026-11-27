package app.professorchat.client

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  companion object {
    // Wry associates its native window and its WebView configuration with this key.
    private const val WRY_ACTIVITY_ID = "__wryActivityId"
    private var nativeWindowId: Int? = null
  }

  private var retainingNativeWindow = false
  private var backHandler: OnBackPressedCallback? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    val windowId = nativeWindowId
    val restoredState = if (windowId != null) {
      (savedInstanceState?.let(::Bundle) ?: Bundle()).apply { putInt(WRY_ACTIVITY_ID, windowId) }
    } else {
      savedInstanceState
    }
    super.onCreate(restoredState)
    nativeWindowId = id
    if (savedInstanceState == null) {
      AndroidPlatformState.handleIncomingIntent(applicationContext, intent)
    }
    attachWindowInsetsPadding()
  }

  override fun onNewIntent(intent: Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
    AndroidPlatformState.handleIncomingIntent(applicationContext, intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    backHandler?.remove()
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript(
          "typeof window.__professorChatHandleAndroidBack === 'function' && window.__professorChatHandleAndroidBack()",
        ) { consumed ->
          if (consumed != "true" && !isDestroyed && !isFinishing) {
            // With no in-app layers, use the same system fallback as a root Activity.
            isEnabled = false
            try {
              onBackPressedDispatcher.onBackPressed()
            } finally {
              isEnabled = true
            }
          }
        }
      }
    }
    backHandler = callback
    onBackPressedDispatcher.addCallback(this, callback)
  }

  override fun onResume() {
    super.onResume()
    AndroidPlatformState.onActivityResumed(System.identityHashCode(this))
  }

  override fun onPause() {
    AndroidPlatformState.onActivityPaused(System.identityHashCode(this))
    super.onPause()
  }

  override fun onDestroy() {
    // Keep the logical Wry window while this Activity instance and WebView go away.
    // The next instance reuses its ID. A dead process has no retained window ID.
    retainingNativeWindow = true
    try {
      super.onDestroy()
    } finally {
      retainingNativeWindow = false
    }
  }

  override fun isChangingConfigurations(): Boolean =
    retainingNativeWindow || super.isChangingConfigurations()

  private fun attachWindowInsetsPadding() {
    val contentRoot = findViewById<View>(android.R.id.content) ?: return
    ViewCompat.setOnApplyWindowInsetsListener(contentRoot) { view, windowInsets ->
      val bars = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
      val bottom = maxOf(bars.bottom, ime.bottom)
      view.setPadding(bars.left, bars.top, bars.right, bottom)

      val density = resources.displayMetrics.density.coerceAtLeast(1f)
      AndroidPlatformState.updateInsets(
        WindowInsetsSnapshot(
          top = bars.top,
          bottom = bottom,
          left = bars.left,
          right = bars.right,
          imeBottom = ime.bottom,
          imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()),
          density = density,
        ),
      )
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentRoot)
  }
}
