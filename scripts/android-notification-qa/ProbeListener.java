package app.professorchat.qa.notification;

import android.app.Notification;
import android.app.PendingIntent;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

public final class ProbeListener extends NotificationListenerService {
    private static final String APP = "app.professorchat.client";
    private static volatile ProbeListener listener;

    @Override public void onListenerConnected() {
        listener = this;
    }

    @Override public void onListenerDisconnected() {
        listener = null;
    }

    static PendingIntent notificationIntent(boolean completion) {
        ProbeListener active = listener;
        if (active == null) return null;
        StatusBarNotification newest = null;
        String channel = completion ? "professor_chat_generation_complete"
                                    : "professor_chat_generation_ongoing";
        StatusBarNotification[] notifications;
        try {
            notifications = active.getActiveNotifications();
        } catch (SecurityException disconnected) {
            return null;
        }
        if (notifications == null) return null;
        for (StatusBarNotification candidate : notifications) {
            if (APP.equals(candidate.getPackageName())
                && channel.equals(candidate.getNotification().getChannelId())
                && (newest == null || candidate.getPostTime() > newest.getPostTime())) {
                newest = candidate;
            }
        }
        if (newest == null) return null;
        Notification notification = newest.getNotification();
        PendingIntent action = notification.contentIntent;
        if (!completion) {
            // This app only publishes one action on the pinned progress notification.
            if (notification.actions == null || notification.actions.length != 1) return null;
            action = notification.actions[0].actionIntent;
        }
        return action != null && APP.equals(action.getCreatorPackage()) ? action : null;
    }
}
