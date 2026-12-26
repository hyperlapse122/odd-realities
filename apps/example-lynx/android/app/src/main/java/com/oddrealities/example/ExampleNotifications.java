package com.oddrealities.example;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import com.lynx.tasm.behavior.LynxContext;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ExampleNotifications extends LynxModule {
  private final Context context;
  private final Handler main = new Handler(Looper.getMainLooper());
  public ExampleNotifications(Context context) {
    super(context);
    this.context = context instanceof LynxContext ? ((LynxContext) context).getContext() : context;
  }
  private JSONObject status(String reason) throws Exception {
    String enabled =
        Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
    boolean access = false;
    if (enabled != null)
      for (String entry : enabled.split(":"))
        if (entry.startsWith(context.getPackageName() + "/"))
          access = true;
    boolean permission = Build.VERSION.SDK_INT < 33
        || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    return new JSONObject()
        .put("supported", true)
        .put("available", true)
        .put("accessGranted", access)
        .put("permissionGranted", permission)
        .put("reason", reason == null ? JSONObject.NULL : reason);
  }
  @LynxMethod
  public void call(String operation, String input, Callback callback) {
    main.post(() -> {
      try {
        JSONArray args = new JSONArray(input);
        Object value;
        switch (operation) {
          case "status":
            value = status(null);
            break;
          case "open":
            try {
              context.startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
              value = new JSONObject().put("ok", true).put("reason", JSONObject.NULL);
            } catch (Exception e) {
              value = new JSONObject().put("ok", false).put("reason", "launch_failed");
            }
            break;
          case "permission": {
            Context activity = context;
            while (activity instanceof ContextWrapper && !(activity instanceof Activity))
              activity = ((ContextWrapper) activity).getBaseContext();
            if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
              if (!(activity instanceof Activity)) {
                value = status("no_activity");
                break;
              }
              ((Activity) activity)
                  .requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 4242);
            }
            value = status(null);
            break;
          }
          case "filter":
            value = ((NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE))
                        .getCurrentInterruptionFilter();
            break;
          case "drain":
            value = ExampleNotificationListener.events(true);
            break;
          case "peek":
            value = ExampleNotificationListener.events(false);
            break;
          case "ack":
            ExampleNotificationListener.ack(args.getLong(0));
            value = JSONObject.NULL;
            break;
          case "enable":
            synchronized (ExampleNotificationListener.class) {
              ExampleNotificationListener.enabled = args.getBoolean(0);
            }
            value = JSONObject.NULL;
            break;
          default:
            throw new IllegalArgumentException("Unknown notification operation");
        }
        callback.invoke(new JSONObject().put("value", value).toString());
      } catch (Exception error) {
        try {
          callback.invoke(new JSONObject().put("error", error.toString()).toString());
        } catch (Exception ignored) {
        }
      }
    });
  }
  @Override
  public void destroy() {
    synchronized (ExampleNotificationListener.class) {
      ExampleNotificationListener.enabled = false;
    }
    super.destroy();
  }
}
