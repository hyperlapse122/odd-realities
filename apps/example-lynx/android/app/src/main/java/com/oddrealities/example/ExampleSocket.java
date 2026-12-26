package com.oddrealities.example;

import android.content.Context;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import java.util.ArrayDeque;
import okhttp3.*;

public final class ExampleSocket extends LynxModule {
  private static final OkHttpClient client = new OkHttpClient.Builder().followRedirects(false).build();
  private final ArrayDeque<String> messages = new ArrayDeque<>();
  private WebSocket active;
  private Callback opening;
  private Callback waiting;

  public ExampleSocket(Context context) {
    super(context);
  }

  @LynxMethod
  public void infer(String path, String body, Callback reply) {
    if (!"/generate".equals(path) && !"/transcribe".equals(path)) {
      reply.invoke("");
      return;
    }
    Request request = new Request.Builder().url("http://127.0.0.1:17865" + path)
        .post(RequestBody.create(body, MediaType.get("application/json"))).build();
    client.newCall(request).enqueue(new okhttp3.Callback() {
      @Override public void onFailure(Call call, java.io.IOException error) {
        reply.invoke("");
      }
      @Override public void onResponse(Call call, Response response) {
        try (Response result = response) {
          reply.invoke(result.code() + result.body().string());
        } catch (java.io.IOException error) {
          reply.invoke("");
        }
      }
    });
  }

  @LynxMethod
  public synchronized void connect(String url, Callback callback) {
    close();
    opening = callback;
    try {
      active = client.newWebSocket(new Request.Builder().url(url).build(), new WebSocketListener() {
        @Override
        public void onOpen(WebSocket socket, Response response) {
          synchronized (ExampleSocket.this) {
            if (socket != active)
              return;
            Callback cb = opening;
            opening = null;
            cb.invoke("open");
          }
        }
        @Override
        public void onMessage(WebSocket socket, String text) {
          synchronized (ExampleSocket.this) {
            if (socket != active)
              return;
            if (waiting != null) {
              Callback cb = waiting;
              waiting = null;
              cb.invoke(text);
            } else if (messages.size() < 512)
              messages.addLast(text);
            else
              close();
          }
        }
        @Override
        public void onFailure(WebSocket socket, Throwable cause, Response response) {
          end(socket);
        }
        @Override
        public void onClosing(WebSocket socket, int code, String reason) {
          end(socket);
        }
      });
    } catch (IllegalArgumentException e) {
      close();
    }
  }
  private synchronized void end(WebSocket socket) {
    if (active == socket)
      close();
  }
  @LynxMethod
  public synchronized void receive(Callback callback) {
    if (active == null)
      callback.invoke("");
    else if (!messages.isEmpty())
      callback.invoke(messages.removeFirst());
    else
      waiting = callback;
  }
  @LynxMethod
  public synchronized void send(String text) {
    if (active != null && !active.send(text))
      close();
  }
  @LynxMethod
  public synchronized void close() {
    if (active != null)
      active.cancel();
    active = null;
    messages.clear();
    if (opening != null)
      opening.invoke("");
    if (waiting != null)
      waiting.invoke("");
    opening = waiting = null;
  }
  @Override
  public void destroy() {
    close();
    super.destroy();
  }
}
