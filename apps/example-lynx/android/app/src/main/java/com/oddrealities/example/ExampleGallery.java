package com.oddrealities.example;

import android.app.Activity;
import android.app.Fragment;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@SuppressWarnings("deprecation")
public final class ExampleGallery extends LynxModule {
  private static final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final Context context;
  private final Handler main = new Handler(Looper.getMainLooper());
  private boolean busy;

  public ExampleGallery(Context context) {
    super(context);
    this.context = context;
  }
  private static void reply(Callback callback, String key, Object value) {
    try {
      callback.invoke(new JSONObject().put(key, value == null ? JSONObject.NULL : value).toString());
    } catch (Exception error) {
      callback.invoke("{\"error\":\"Could not return image\"}");
    }
  }
  @LynxMethod
  public void pick(Callback callback) {
    main.post(() -> {
      if (busy) {
        reply(callback, "error", "Photo picker is already open");
        return;
      }
      Context current = context;
      while (current instanceof ContextWrapper && !(current instanceof Activity))
        current = ((ContextWrapper) current).getBaseContext();
      if (!(current instanceof Activity)) {
        reply(callback, "error", "Photo selection requires an Activity");
        return;
      }
      Activity activity = (Activity) current;
      Picker fragment = new Picker();
      busy = true;
      fragment.finished = (uri, error) -> {
        if (error != null) {
          busy = false;
          reply(callback, "error", error);
          return;
        }
        if (uri == null) {
          busy = false;
          reply(callback, "png", null);
          return;
        }
        worker.execute(() -> {
          try {
            String png = encode(activity, uri);
            main.post(() -> {
              busy = false;
              reply(callback, "png", png);
            });
          } catch (Exception failure) {
            main.post(() -> {
              busy = false;
              reply(callback, "error", "Could not read image: " + failure.getMessage());
            });
          }
        });
      };
      try {
        activity.getFragmentManager().beginTransaction().add(fragment, "OddGalleryPicker").commit();
        activity.getFragmentManager().executePendingTransactions();
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("image/*");
        fragment.startActivityForResult(intent, 28051);
      } catch (RuntimeException error) {
        busy = false;
        if (fragment.isAdded())
          activity.getFragmentManager().beginTransaction().remove(fragment).commitAllowingStateLoss();
        reply(callback, "error", "Could not open photo picker: " + error.getMessage());
      }
    });
  }
  private static String encode(Context context, Uri uri) throws Exception {
    BitmapFactory.Options bounds = new BitmapFactory.Options();
    bounds.inJustDecodeBounds = true;
    try (InputStream input = context.getContentResolver().openInputStream(uri)) {
      BitmapFactory.decodeStream(input, null, bounds);
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0)
      throw new IllegalArgumentException("Unsupported image format");
    int orientation = ExifInterface.ORIENTATION_NORMAL;
    if (Build.VERSION.SDK_INT >= 24) {
      try (InputStream input = context.getContentResolver().openInputStream(uri)) {
        if (input != null)
          orientation = new ExifInterface(input).getAttributeInt(
              ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
      } catch (java.io.IOException ignored) {
      }
    }
    boolean rotated = orientation >= ExifInterface.ORIENTATION_TRANSPOSE
        && orientation <= ExifInterface.ORIENTATION_ROTATE_270;
    int imageWidth = rotated ? bounds.outHeight : bounds.outWidth;
    int imageHeight = rotated ? bounds.outWidth : bounds.outHeight;
    BitmapFactory.Options options = new BitmapFactory.Options();
    options.inSampleSize = 1;
    while (imageWidth / (options.inSampleSize * 2) >= 576
        || imageHeight / (options.inSampleSize * 2) >= 256)
      options.inSampleSize *= 2;
    Bitmap source;
    try (InputStream input = context.getContentResolver().openInputStream(uri)) {
      source = BitmapFactory.decodeStream(input, null, options);
    }
    if (source == null)
      throw new IllegalArgumentException("Unsupported image format");
    Bitmap oriented = source;
    Bitmap image = source;
    try {
      Matrix transform = new Matrix();
      switch (orientation) {
        case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
          transform.setScale(-1, 1);
          break;
        case ExifInterface.ORIENTATION_ROTATE_180:
          transform.setRotate(180);
          break;
        case ExifInterface.ORIENTATION_FLIP_VERTICAL:
          transform.setScale(1, -1);
          break;
        case ExifInterface.ORIENTATION_TRANSPOSE:
          transform.setRotate(90);
          transform.postScale(-1, 1);
          break;
        case ExifInterface.ORIENTATION_ROTATE_90:
          transform.setRotate(90);
          break;
        case ExifInterface.ORIENTATION_TRANSVERSE:
          transform.setRotate(-90);
          transform.postScale(-1, 1);
          break;
        case ExifInterface.ORIENTATION_ROTATE_270:
          transform.setRotate(-90);
          break;
      }
      if (!transform.isIdentity())
        oriented =
            Bitmap.createBitmap(source, 0, 0, source.getWidth(), source.getHeight(), transform, true);
      image = oriented;
      double scale = Math.min(1, Math.min(576.0 / oriented.getWidth(), 256.0 / oriented.getHeight()));
      if (scale < 1)
        image = Bitmap.createScaledBitmap(oriented, Math.max(1, (int) (oriented.getWidth() * scale)),
            Math.max(1, (int) (oriented.getHeight() * scale)), true);
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      if (!image.compress(Bitmap.CompressFormat.PNG, 100, bytes))
        throw new IllegalStateException("PNG encoding failed");
      return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    } finally {
      if (image != oriented)
        image.recycle();
      if (oriented != source)
        oriented.recycle();
      source.recycle();
    }
  }
  private interface Result {
    void finish(Uri uri, String error);
  }
  public static final class Picker extends Fragment {
    private Result finished;
    @Override
    public void onCreate(Bundle state) {
      super.onCreate(state);
    }
    @Override
    public void onActivityResult(int request, int result, Intent data) {
      super.onActivityResult(request, result, data);
      if (request != 28051)
        return;
      if (finished != null)
        finished.finish(result == Activity.RESULT_OK && data != null ? data.getData() : null, null);
      finished = null;
      if (isAdded())
        getFragmentManager().beginTransaction().remove(this).commitAllowingStateLoss();
    }
  }
}
