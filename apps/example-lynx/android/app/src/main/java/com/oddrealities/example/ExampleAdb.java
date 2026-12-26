package com.oddrealities.example;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ExampleAdb extends LynxModule {
  static volatile ExampleAdb current;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Map<Integer, Client> clients = new ConcurrentHashMap<>();
  private final AtomicInteger next = new AtomicInteger(1);
  private final ArrayDeque<JSONObject> events = new ArrayDeque<>();
  private volatile ServerSocket server;
  private int port = 8765;
  private String error;
  public ExampleAdb(Context context) {
    super(context);
    ExampleAdb previous = current;
    if (previous != null)
      previous.stop();
    current = this;
  }
  private static JSONObject obj(Object... values) {
    JSONObject result = new JSONObject();
    try {
      for (int i = 0; i < values.length; i += 2)
        result.put((String) values[i], values[i + 1] == null ? JSONObject.NULL : values[i + 1]);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
    return result;
  }
  private synchronized JSONObject state() {
    return obj("running", server != null, "port", port, "clients", clients.size(), "error", error);
  }
  private void event(String type, JSONObject value) {
    boolean full;
    synchronized (events) {
      full = events.size() >= 2048;
      if (!full)
        events.addLast(obj("type", type, "value", value));
      else
        events.clear();
    }
    if (full)
      stop();
  }
  private void changed() {
    event("onState", state());
  }
  @LynxMethod
  public void call(String method, String args, Callback callback) {
    handler.post(() -> {
      try {
        JSONArray params = new JSONArray(args);
        Object answer = JSONObject.NULL;
        switch (method) {
          case "start":
            answer = start(params.getInt(0));
            break;
          case "stop":
            stop();
            break;
          case "send":
            send(params.getInt(0), params.getString(1));
            break;
          case "broadcast":
            for (int id : clients.keySet()) send(id, params.getString(0));
            break;
          case "poll":
            JSONArray batch = new JSONArray();
            synchronized (events) {
              while (!events.isEmpty()) batch.put(events.removeFirst());
            }
            answer = batch;
            break;
        }
        callback.invoke(answer.toString());
      } catch (Exception e) {
        callback.invoke("null");
      }
    });
  }
  synchronized JSONObject start(int requested) {
    if (server != null)
      return state();
    port = requested;
    try {
      ServerSocket socket = new ServerSocket();
      socket.setReuseAddress(true);
      socket.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
      server = socket;
      error = null;
      new Thread(() -> accept(socket), "OddAdbAccept").start();
    } catch (Exception e) {
      error = "Failed to bind localhost:" + port;
    }
    changed();
    return state();
  }
  private void accept(ServerSocket active) {
    try {
      while (server == active) {
        Socket socket = active.accept();
        if (clients.size() >= 4) {
          socket.close();
          continue;
        }
        int id = next.getAndIncrement();
        Client client = new Client(socket);
        clients.put(id, client);
        client.writer = new Thread(client::write, "OddAdbWrite");
        client.writer.start();
        changed();
        new Thread(() -> read(active, id, socket), "OddAdbClient").start();
      }
    } catch (IOException ignored) {
    }
  }
  private void read(ServerSocket active, int id, Socket socket) {
    try (BufferedReader reader = new BufferedReader(
             new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))) {
      StringBuilder line = new StringBuilder();
      int character;
      while (server == active && (character = reader.read()) != -1) {
        if (character == '\n') {
          String text = line.toString().trim();
          line.setLength(0);
          if (!text.isEmpty())
            event("onRequest", obj("clientId", id, "line", text));
        } else {
          line.append((char) character);
          if (line.length() > 65536)
            break;
        }
      }
    } catch (IOException ignored) {
    } finally {
      Client client = clients.remove(id);
      if (client != null)
        client.close();
      if (server == active)
        changed();
    }
  }
  private static final class Client {
    final Socket socket;
    final ArrayBlockingQueue<String> output = new ArrayBlockingQueue<>(512);
    volatile boolean closed;
    Thread writer;
    Client(Socket socket) {
      this.socket = socket;
    }
    void send(String line) {
      if (!closed && !output.offer(line))
        close();
    }
    void close() {
      closed = true;
      if (writer != null)
        writer.interrupt();
      try {
        socket.close();
      } catch (IOException ignored) {
      }
    }
    void write() {
      try {
        while (!closed) {
          String line = output.take();
          socket.getOutputStream().write((line + "\n").getBytes(StandardCharsets.UTF_8));
          socket.getOutputStream().flush();
        }
      } catch (IOException | InterruptedException ignored) {
        close();
      }
    }
  }
  private void send(int id, String line) {
    Client client = clients.get(id);
    if (client != null && line.indexOf('\n') < 0)
      client.send(line);
  }
  synchronized void stop() {
    ServerSocket previous = server;
    server = null;
    error = null;
    try {
      if (previous != null)
        previous.close();
    } catch (IOException ignored) {
    }
    for (Client client : clients.values()) client.close();
    clients.clear();
    changed();
  }
  @Override
  public void destroy() {
    if (current == this) {
      current = null;
      stop();
    }
    super.destroy();
  }
}
