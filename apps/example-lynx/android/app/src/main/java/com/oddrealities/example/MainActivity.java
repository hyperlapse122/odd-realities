package com.oddrealities.example;

import android.app.Activity;
import android.os.Bundle;
import com.lynx.tasm.LynxView;
import com.lynx.tasm.LynxViewBuilder;
import com.lynx.tasm.TemplateData;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

public final class MainActivity extends Activity {
  private LynxView view;
  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    view = new LynxViewBuilder().build(this);
    setContentView(view);
    if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      view.addLynxViewClient(new com.lynx.tasm.LynxViewClient() {
        @Override public void onReceivedError(com.lynx.tasm.LynxError error) {
          android.util.Log.e("OddLynx", "Lynx error " + error.getErrorCode() + " (" + error.getSubCode() + ")");
        }
      });
      java.util.Map<String, Object> props = new java.util.HashMap<>();
      String url = getIntent().getStringExtra("emulatorUrl");
      String token = getIntent().getStringExtra("emulatorToken");
      if (url != null && token != null) {
        props.put("emulatorUrl", url);
        props.put("emulatorToken", token);
        view.setGlobalProps(props);
      }
    }
    try (InputStream input = getAssets().open("main.lynx.bundle");
        ByteArrayOutputStream output = new ByteArrayOutputStream()) {
      byte[] buffer = new byte[8192];
      int count;
      while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
      view.renderTemplateWithBaseUrl(output.toByteArray(), TemplateData.empty(), "main.lynx.bundle");
    } catch (IOException error) {
      throw new IllegalStateException("Could not load Lynx example bundle", error);
    }
  }
  @Override
  protected void onDestroy() {
    if (view != null)
      view.destroy();
    super.onDestroy();
  }
}
