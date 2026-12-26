package com.oddrealities.example;

import android.app.Notification;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.ArrayDeque;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ExampleNotificationListener extends NotificationListenerService {
  static final ArrayDeque<JSONObject> queue = new ArrayDeque<>();
  static boolean enabled;
  static long sequence;
  static synchronized void capture(JSONObject value) {
    if (!enabled)
      return;
    try {
      value.put("sequence", ++sequence);
    } catch (Exception ignored) {
      return;
    }
    if (queue.size() >= 64)
      queue.removeFirst();
    queue.addLast(value);
  }
  static synchronized JSONArray events(boolean clear) {
    JSONArray result = new JSONArray();
    for (JSONObject value : queue) result.put(value);
    if (clear)
      queue.clear();
    return result;
  }
  static synchronized void ack(long sequence) {
    while (!queue.isEmpty() && queue.peekFirst().optLong("sequence") <= sequence) queue.removeFirst();
  }
  @Override
  public void onNotificationPosted(StatusBarNotification sbn) {
    if (sbn == null || sbn.getNotification() == null)
      return;
    Notification notification = sbn.getNotification();
    if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0)
      return;
    Bundle extras = notification.extras;
    if (extras == null)
      return;
    String title = text(extras.getCharSequence(Notification.EXTRA_TITLE_BIG));
    if (title.isEmpty())
      title = text(extras.getCharSequence(Notification.EXTRA_TITLE));
    String message = text(extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
    if (message.isEmpty()) {
      CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
      if (lines != null) {
        StringBuilder joined = new StringBuilder();
        for (CharSequence line : lines) {
          if (joined.length() > 0)
            joined.append('\n');
          joined.append(line);
        }
        message = joined.toString();
      }
    }
    if (message.isEmpty())
      message = text(extras.getCharSequence(Notification.EXTRA_TEXT));
    if (title.isEmpty() && message.isEmpty())
      return;
    String name;
    try {
      ApplicationInfo app = getPackageManager().getApplicationInfo(sbn.getPackageName(), 0);
      name = getPackageManager().getApplicationLabel(app).toString();
    } catch (Exception ignored) {
      name = sbn.getPackageName();
    }
    try {
      capture(new JSONObject()
              .put("type", "posted")
              .put("key", sbn.getKey())
              .put("packageName", sbn.getPackageName())
              .put("appName", name)
              .put("title", title)
              .put("subtitle", text(extras.getCharSequence(Notification.EXTRA_SUB_TEXT)))
              .put("message", message)
              .put("timeMs", sbn.getPostTime()));
    } catch (Exception ignored) {
    }
  }
  @Override
  public void onNotificationRemoved(StatusBarNotification sbn) {
    if (sbn == null)
      return;
    try {
      capture(new JSONObject()
              .put("type", "removed")
              .put("key", sbn.getKey())
              .put("packageName", sbn.getPackageName())
              .put("appName", sbn.getPackageName())
              .put("title", "")
              .put("subtitle", "")
              .put("message", "")
              .put("timeMs", System.currentTimeMillis()));
    } catch (Exception ignored) {
    }
  }
  private static String text(CharSequence value) {
    return value == null ? "" : value.toString().trim();
  }
}
