package com.oddrealities.example;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ExampleFiles extends LynxModule {
  private final SharedPreferences prefs;
  private final File cache;
  private final ExecutorService executor = Executors.newSingleThreadExecutor();
  private final ExecutorService downloads = Executors.newSingleThreadExecutor();
  public ExampleFiles(Context context) {
    super(context);
    prefs = context.getSharedPreferences("odd-example", Context.MODE_PRIVATE);
    cache = new File(context.getCacheDir(), "odd-firmware");
  }
  @LynxMethod
  public void call(String method, String input, Callback callback) {
    (method.equals("firmware") ? downloads : executor).execute(() -> {
      try {
        JSONArray args = new JSONArray(input);
        Object value;
        if (method.equals("all")) {
          JSONObject result = new JSONObject();
          for (Map.Entry<String, ?> entry : prefs.getAll().entrySet())
            if (entry.getValue() instanceof String)
              result.put(entry.getKey(), entry.getValue());
          value = result;
        } else if (method.equals("write")) {
          String key = args.getString(0);
          if (!key.matches("[A-Za-z0-9_.-]{1,100}"))
            throw new IllegalArgumentException("Invalid storage key");
          SharedPreferences.Editor edit = prefs.edit();
          if (args.isNull(1))
            edit.remove(key);
          else
            edit.putString(key, args.getString(1));
          if (!edit.commit())
            throw new IllegalStateException("Could not save app data");
          value = JSONObject.NULL;
        } else if (method.equals("firmware")) {
          value = Base64.encodeToString(
              firmware(args.getString(0), args.getString(1), args.getInt(2)), Base64.NO_WRAP);
        } else
          throw new IllegalArgumentException("Unknown file operation");
        callback.invoke(new JSONObject().put("value", value).toString());
      } catch (Exception error) {
        try {
          callback.invoke(new JSONObject().put("error", error.toString()).toString());
        } catch (Exception ignored) {
        }
      }
    });
  }
  private byte[] firmware(String device, String address, int size) throws Exception {
    String url, hash;
    if (device.equals("g2")) {
      url = "https://cdn.evenreal.co/firmware/c92706d7d1031818933b65b56f67637c.bin";
      hash = "1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce";
      if (size != 4627169)
        throw new IllegalArgumentException("Unexpected firmware size");
    } else if (device.equals("r1")) {
      url = "https://cdn.evenreal.co/firmware/2101b3849ddc3569e1bc5e23b0d18b77.zip";
      hash = "488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6";
      if (size != 625483)
        throw new IllegalArgumentException("Unexpected firmware size");
    } else
      throw new IllegalArgumentException("Unknown firmware device");
    if (!url.equals(address))
      throw new IllegalArgumentException("Unexpected firmware URL");
    if (!cache.isDirectory() && !cache.mkdirs())
      throw new IllegalStateException("Could not create firmware cache");
    File file = new File(cache, hash);
    if (file.isFile()) {
      try (InputStream input = new FileInputStream(file)) {
        byte[] data = readBounded(input, size);
        if (valid(data, size, hash))
          return data;
      } catch (Exception ignored) {
      }
      if (!file.delete())
        throw new IllegalStateException("Could not remove invalid firmware cache");
    }
    HttpsURLConnection connection = (HttpsURLConnection) new URL(url).openConnection();
    connection.setInstanceFollowRedirects(false);
    connection.setConnectTimeout(15000);
    connection.setReadTimeout(30000);
    byte[] data;
    try {
      if (connection.getResponseCode() != 200)
        throw new IllegalStateException(
            "Firmware download failed: HTTP " + connection.getResponseCode());
      try (InputStream input = connection.getInputStream()) {
        data = readBounded(input, size);
      }
    } finally {
      connection.disconnect();
    }
    if (!valid(data, size, hash))
      throw new IllegalStateException("Firmware integrity verification failed");
    File temp = File.createTempFile("download-", ".tmp", cache);
    try {
      try (FileOutputStream output = new FileOutputStream(temp)) {
        output.write(data);
        output.getFD().sync();
      }
      if (!temp.renameTo(file))
        throw new IllegalStateException("Could not store firmware cache");
    } finally {
      if (temp.exists())
        temp.delete();
    }
    return data;
  }
  private static byte[] readBounded(InputStream input, int size) throws Exception {
    ByteArrayOutputStream output = new ByteArrayOutputStream(size);
    byte[] buffer = new byte[16384];
    int count;
    while ((count = input.read(buffer)) != -1) {
      if (output.size() + count > size)
        throw new IllegalStateException("Firmware exceeds expected size");
      output.write(buffer, 0, count);
    }
    return output.toByteArray();
  }
  private static boolean valid(byte[] data, int size, String expected) throws Exception {
    if (data.length != size)
      return false;
    byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
    StringBuilder hex = new StringBuilder();
    for (byte b : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
    return expected.equals(hex.toString());
  }
  @Override
  public void destroy() {
    executor.shutdown();
    downloads.shutdown();
    super.destroy();
  }
}
