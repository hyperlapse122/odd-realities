package com.oddrealities.example;

import android.Manifest;
import android.app.Activity;
import android.app.Fragment;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import expo.modules.evenlc3.EvenLc3Native;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ExampleAudio extends LynxModule {
  private final Context context;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final ArrayDeque<JSONObject> events = new ArrayDeque<>();
  private final Set<Long> handles = new HashSet<>();
  private volatile AudioRecord recorder;
  private int sequence;
  public ExampleAudio(Context context) {
    super(context);
    this.context = context;
  }
  private static JSONObject obj(Object... parts) {
    JSONObject out = new JSONObject();
    try {
      for (int i = 0; i < parts.length; i += 2) out.put((String) parts[i], parts[i + 1]);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
    return out;
  }
  private static JSONObject fail(String code) {
    return obj("ok", false, "code", code, "message", code);
  }
  private static JSONObject lcError(int code) {
    String[] names = {"ok", "invalid_handle", "closed_handle", "invalid_config", "invalid_length",
        "invalid_argument", "decode_failed", "handle_limit", "out_of_memory", "native_error"};
    return fail(code > 0 && code < names.length ? names[code] : "native_error");
  }
  private static String b64(byte[] data, int length) {
    return Base64.encodeToString(data, 0, length, Base64.NO_WRAP);
  }
  private boolean granted() {
    return context.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
        == PackageManager.PERMISSION_GRANTED;
  }
  private void reply(Callback callback, Object value) {
    callback.invoke(value.toString());
  }
  @LynxMethod
  public void call(String method, String json, Callback callback) {
    main.post(() -> {
      try {
        dispatch(method, new JSONArray(json), callback);
      } catch (Throwable e) {
        reply(callback, fail("native_error"));
      }
    });
  }
  private void dispatch(String method, JSONArray args, Callback callback) throws Exception {
    switch (method) {
      case "getPermission":
        reply(callback,
            obj("ok", true, "permission",
                granted() ? "granted"
                    : context.getSharedPreferences("odd-audio", Context.MODE_PRIVATE)
                          .getBoolean("requested", false)
                    ? "denied"
                    : "undetermined"));
        return;
      case "requestPermission": {
        if (granted()) {
          reply(callback, obj("ok", true, "permission", "granted"));
          return;
        }
        Context current = context;
        while (current instanceof ContextWrapper && !(current instanceof Activity))
          current = ((ContextWrapper) current).getBaseContext();
        if (!(current instanceof Activity)) {
          reply(callback, fail("unavailable"));
          return;
        }
        Activity activity = (Activity) current;
        Permission fragment = new Permission();
        fragment.finish = () -> {
          context.getSharedPreferences("odd-audio", Context.MODE_PRIVATE)
              .edit()
              .putBoolean("requested", true)
              .apply();
          reply(callback, obj("ok", true, "permission", granted() ? "granted" : "denied"));
        };
        activity.getFragmentManager().beginTransaction().add(fragment, "OddAudioPermission").commit();
        activity.getFragmentManager().executePendingTransactions();
        fragment.requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, 32216);
        return;
      }
      case "start": {
        if (!granted()) {
          reply(callback, fail("permission_denied"));
          return;
        }
        if (recorder != null) {
          reply(callback, fail("already_running"));
          return;
        }
        int bufferSize = AudioRecord.getMinBufferSize(
            16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (bufferSize < 0) {
          reply(callback, fail("unavailable"));
          return;
        }
        AudioRecord input = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(bufferSize, 3200));
        if (input.getState() != AudioRecord.STATE_INITIALIZED) {
          input.release();
          reply(callback, fail("unavailable"));
          return;
        }
        input.startRecording();
        recorder = input;
        sequence = 0;
        new Thread(() -> capture(input), "OddAudioCapture").start();
        reply(callback, obj("ok", true));
        return;
      }
      case "stop": {
        AudioRecord input = recorder;
        recorder = null;
        if (input != null)
          input.stop();
        synchronized (events) {
          events.clear();
        }
        reply(callback, obj("wasRunning", input != null));
        return;
      }
      case "poll": {
        JSONArray out = new JSONArray();
        synchronized (events) {
          while (!events.isEmpty()) out.put(events.removeFirst());
        }
        reply(callback, out);
        return;
      }
      case "open": {
        long h =
            EvenLc3Native.nativeOpen(args.getInt(0), args.getInt(1), args.getInt(2), args.getInt(3));
        if (h > 0) {
          handles.add(h);
          reply(callback, obj("ok", true, "handle", h));
        } else
          reply(callback, lcError((int) -h));
        return;
      }
      case "reset": {
        int result = EvenLc3Native.nativeReset(args.getLong(0));
        reply(callback, result == 0 ? obj("ok", true) : lcError(result));
        return;
      }
      case "close": {
        long h = args.getLong(0);
        int result = EvenLc3Native.nativeClose(h);
        handles.remove(h);
        reply(callback, result == 0 ? obj("ok", true) : lcError(result));
        return;
      }
      case "decodePacket": {
        byte[] data = Base64.decode(args.getString(1), Base64.DEFAULT), pcm = new byte[1600],
               raw = new byte[205], stream = new byte[200], metadata = new byte[5];
        int[] stats = new int[13];
        int code =
            EvenLc3Native.nativeDecodePacket(args.getLong(0), data, pcm, raw, stream, metadata, stats);
        if (code != 0) {
          reply(callback, lcError(code));
          return;
        }
        JSONArray statuses = new JSONArray();
        for (int i = 8; i < 13; i++)
          statuses.put(stats[i] == 0 ? "ok" : stats[i] == 1 ? "plc" : "error");
        reply(callback,
            obj("ok", true, "pcmBase64", b64(pcm, stats[7]), "pcmBytes", stats[7], "frames", stats[0],
                "okFrames", stats[1], "plcFrames", stats[2], "frameStatus", statuses, "rawBase64",
                b64(raw, stats[4]), "rawBytes", stats[4], "streamBase64", b64(stream, stats[5]),
                "streamBytes", stats[5], "metadataBase64", b64(metadata, stats[6]), "metadataBytes",
                stats[6]));
        return;
      }
      default:
        reply(callback, fail("unavailable"));
    }
  }
  private void capture(AudioRecord input) {
    byte[] buffer = new byte[3200];
    try {
      while (recorder == input) {
        int count = input.read(buffer, 0, buffer.length);
        if (count <= 0)
          throw new IllegalStateException("Audio capture failed");
        JSONObject event =
            obj("type", "onPcm", "value", obj("sequence", sequence++, "pcmBase64", b64(buffer, count)));
        synchronized (events) {
          if (recorder != input)
            break;
          if (events.size() >= 128)
            throw new IllegalStateException("Audio consumer fell behind");
          events.addLast(event);
        }
      }
    } catch (Exception e) {
      if (recorder == input) {
        recorder = null;
        synchronized (events) {
          events.addLast(
              obj("type", "onEnded", "value", obj("code", "interrupted", "message", e.getMessage())));
        }
      }
    } finally {
      input.release();
    }
  }
  @Override
  public void destroy() {
    AudioRecord input = recorder;
    recorder = null;
    if (input != null)
      input.stop();
    for (long handle : handles) EvenLc3Native.nativeClose(handle);
    handles.clear();
    super.destroy();
  }
  public static final class Permission extends Fragment {
    Runnable finish;
    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
      if (code != 32216)
        return;
      if (finish != null)
        finish.run();
      finish = null;
      if (isAdded())
        getFragmentManager().beginTransaction().remove(this).commitAllowingStateLoss();
    }
  }
}
