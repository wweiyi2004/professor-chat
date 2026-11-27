package app.professorchat.benchmark.tauri

import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    if (intent?.getBooleanExtra("benchmark_devtools", false) == true) {
      WebView.setWebContentsDebuggingEnabled(true)
    }
    val nowElapsed = SystemClock.elapsedRealtime()
    val nowEpoch = System.currentTimeMillis()
    val procStartElapsed = Process.getStartElapsedRealtime()
    val procStartEpoch = nowEpoch - (nowElapsed - procStartElapsed)
    Log.i(
      "ProfessorChatBench",
      "host=Tauri procStartElapsedMs=$procStartElapsed createElapsedMs=$nowElapsed procStartEpochMs=$procStartEpoch"
    )
    super.onCreate(savedInstanceState)
  }
}
