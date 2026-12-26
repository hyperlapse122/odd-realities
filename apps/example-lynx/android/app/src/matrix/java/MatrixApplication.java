package com.oddrealities.example;

import android.content.Context;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import com.lynx.tasm.LynxEnv;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public final class MatrixApplication extends ExampleApplication {
  @Override public void onCreate() {
    super.onCreate();
    LynxEnv.inst().registerModule("MatrixHttp", MatrixHttp.class);
  }
  public static final class MatrixHttp extends LynxModule {
    private final OkHttpClient client = new OkHttpClient.Builder()
        .readTimeout(6, TimeUnit.MINUTES).followRedirects(false).build();
    public MatrixHttp(Context context) { super(context); }
    @LynxMethod public void exchange(String path, String body, Callback reply) {
      if (!path.matches("next|config|result")) { reply.invoke(""); return; }
      Request.Builder req = new Request.Builder().url("http://127.0.0.1:48271/" + path);
      if ("result".equals(path)) req.post(RequestBody.create(body, okhttp3.MediaType.get("application/json")));
      client.newCall(req.build()).enqueue(new okhttp3.Callback() {
        @Override public void onFailure(okhttp3.Call call, java.io.IOException e) { reply.invoke(""); }
        @Override public void onResponse(okhttp3.Call call, Response response) {
          try (Response result = response) { reply.invoke(result.body().string()); }
          catch (java.io.IOException e) { reply.invoke(""); }
        }
      });
    }
    @Override public void destroy() { client.dispatcher().cancelAll(); super.destroy(); }
  }
}
