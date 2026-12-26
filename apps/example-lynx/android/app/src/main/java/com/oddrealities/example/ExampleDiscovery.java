package com.oddrealities.example;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

@SuppressWarnings("deprecation")
public final class ExampleDiscovery extends LynxModule {
  private final NsdManager manager;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final ArrayDeque<JSONObject> events = new ArrayDeque<>();
  private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
  private final Set<String> present = new HashSet<>();
  private final Set<String> found = new HashSet<>();
  private NsdManager.DiscoveryListener listener;
  private boolean resolving;
  private int generation;

  public ExampleDiscovery(Context context) {
    super(context);
    manager = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
  }
  private static JSONObject object(Object... entries) {
    JSONObject value = new JSONObject();
    try {
      for (int i = 0; i < entries.length; i += 2) value.put((String) entries[i], entries[i + 1]);
    } catch (Exception error) {
      throw new IllegalStateException(error);
    }
    return value;
  }
  private void emit(String name, JSONObject value) {
    if (events.size() == 256)
      events.removeFirst();
    events.addLast(object("name", name, "value", value));
  }
  private void stop() {
    generation++;
    pending.clear();
    present.clear();
    found.clear();
    events.clear();
    if (manager != null && listener != null) {
      try {
        manager.stopServiceDiscovery(listener);
      } catch (IllegalArgumentException ignored) {
      }
    }
    listener = null;
  }
  private void next() {
    if (resolving || listener == null || pending.isEmpty())
      return;
    NsdServiceInfo info = pending.removeFirst();
    int current = generation;
    resolving = true;
    try {
      manager.resolveService(info, new NsdManager.ResolveListener() {
        @Override
        public void onResolveFailed(NsdServiceInfo service, int code) {
          handler.post(() -> {
            resolving = false;
            next();
          });
        }
        @Override
        public void onServiceResolved(NsdServiceInfo service) {
          handler.post(() -> {
            InetAddress address = null;
            if (Build.VERSION.SDK_INT >= 34) {
              for (InetAddress candidate : service.getHostAddresses()) {
                if (address == null || candidate instanceof Inet4Address)
                  address = candidate;
                if (candidate instanceof Inet4Address)
                  break;
              }
            } else
              address = service.getHost();
            if (current == generation && present.contains(service.getServiceName())
                && address != null) {
              JSONObject txt = new JSONObject();
              for (java.util.Map.Entry<String, byte[]> entry : service.getAttributes().entrySet())
                if (entry.getValue() != null)
                  try {
                    txt.put(entry.getKey(), new String(entry.getValue(), StandardCharsets.UTF_8));
                  } catch (Exception ignored) {
                  }
              found.add(service.getServiceName());
              emit("onFound",
                  object("id", service.getServiceName(), "host", address.getHostAddress(), "port",
                      service.getPort(), "txt", txt));
            }
            resolving = false;
            next();
          });
        }
      });
    } catch (RuntimeException error) {
      resolving = false;
      emit("onError", object("message", "Could not resolve service: " + error.getMessage()));
      next();
    }
  }
  private void start(String type) {
    stop();
    if (manager == null) {
      emit("onError", object("message", "Network service discovery is unavailable"));
      return;
    }
    final int current = generation;
    listener = new NsdManager.DiscoveryListener() {
      @Override
      public void onStartDiscoveryFailed(String type, int code) {
        handler.post(() -> {
          if (current == generation)
            emit("onError", object("message", "Discovery failed: " + code));
        });
      }
      @Override
      public void onStopDiscoveryFailed(String type, int code) {}
      @Override
      public void onDiscoveryStarted(String type) {
        handler.post(() -> {
          if (current == generation)
            emit("onReady", object());
        });
      }
      @Override
      public void onDiscoveryStopped(String type) {}
      @Override
      public void onServiceFound(NsdServiceInfo info) {
        handler.post(() -> {
          if (current != generation)
            return;
          present.add(info.getServiceName());
          pending.addLast(info);
          next();
        });
      }
      @Override
      public void onServiceLost(NsdServiceInfo info) {
        handler.post(() -> {
          if (current != generation)
            return;
          present.remove(info.getServiceName());
          for (java.util.Iterator<NsdServiceInfo> it = pending.iterator(); it.hasNext();) {
            if (it.next().getServiceName().equals(info.getServiceName())) it.remove();
          }
          if (found.remove(info.getServiceName()))
            emit("onLost", object("id", info.getServiceName()));
        });
      }
    };
    manager.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
  }
  @LynxMethod
  public void call(String method, String args, Callback callback) {
    handler.post(() -> {
      try {
        switch (method) {
          case "start":
            start(new JSONArray(args).getString(0));
            break;
          case "stop":
            stop();
            break;
          case "poll":
            JSONArray list = new JSONArray();
            while (!events.isEmpty()) list.put(events.removeFirst());
            callback.invoke(object("value", list).toString());
            return;
          default:
            throw new IllegalArgumentException("Unknown method: " + method);
        }
        callback.invoke(object("value", JSONObject.NULL).toString());
      } catch (Exception error) {
        callback.invoke(object("error", error.toString()).toString());
      }
    });
  }
  @Override
  public void destroy() {
    handler.post(this::stop);
    super.destroy();
  }
}
