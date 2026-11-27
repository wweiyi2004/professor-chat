package app.professorchat.qa.notification;

import android.app.Activity;
import android.app.ActivityOptions;
import android.app.PendingIntent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.widget.TextView;

public final class ProbeActivity extends Activity {
    private static final String TAG = "PC_NotificationProbe";
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        String action = getIntent().getStringExtra("qa_action");
        if (!"complete".equals(action) && !"stop".equals(action)) {
            finish();
            return;
        }
        TextView label = new TextView(this);
        label.setText("Professor Chat notification QA");
        setContentView(label);
        long deadline = SystemClock.elapsedRealtime() + 8_000;
        main.postDelayed(() -> trySend(action, deadline), 500);
    }

    private void trySend(String action, long deadline) {
        PendingIntent intent = ProbeListener.notificationIntent("complete".equals(action));
        if (intent == null && SystemClock.elapsedRealtime() < deadline) {
            main.postDelayed(() -> trySend(action, deadline), 250);
            return;
        }
        if (intent == null) {
            Log.w(TAG, "No matching Professor Chat notification for " + action);
            finish();
            return;
        }
        try {
            ActivityOptions options = ActivityOptions.makeBasic();
            if (Build.VERSION.SDK_INT >= 34) {
                options.setPendingIntentBackgroundActivityStartMode(
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED);
            }
            intent.send(this, 0, null, null, null, null, options.toBundle());
            Log.i(TAG, "Sent actual Professor Chat notification PendingIntent " + action);
        } catch (PendingIntent.CanceledException failure) {
            Log.w(TAG, "Notification PendingIntent cancelled");
        } finally {
            finish();
        }
    }
}
