package com.oddrealities.lynx;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.*;
import android.bluetooth.le.*;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Base64;
import com.lynx.jsbridge.LynxMethod;
import com.lynx.jsbridge.LynxModule;
import com.lynx.react.bridge.Callback;
import com.lynx.tasm.behavior.LynxContext;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

/** Android BLE adapter for the Lynx background JavaScript runtime. */
@SuppressWarnings({"MissingPermission", "deprecation"})
public final class OddBleModule extends LynxModule {
  private final Context context;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final BluetoothAdapter adapter;
  private final Map<String, BluetoothGatt> connections = new HashMap<>();
  private final Map<String, Pending> pending = new HashMap<>();
  private final Map<String, ArrayDeque<Queued>> queues = new HashMap<>();
  private final Map<String, Integer> mtus = new HashMap<>();
  private final ArrayDeque<JSONObject> events = new ArrayDeque<>();
  private ScanCallback scanCallback;
  private boolean receiverRegistered;
  private final BroadcastReceiver stateReceiver = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(intent.getAction()))
        handler.post(() -> event("state", null, state(), null));
    }
  };

  private static final class Pending {
    final String operation;
    final Callback callback;
    Pending(String operation, Callback callback) {
      this.operation = operation;
      this.callback = callback;
    }
  }
  private static final class Queued {
    final String method;
    final JSONArray arguments;
    final Callback callback;
    Queued(String method, JSONArray arguments, Callback callback) {
      this.method = method;
      this.arguments = arguments;
      this.callback = callback;
    }
  }

  public OddBleModule(Context context) {
    super(context);
    this.context = context instanceof LynxContext ? ((LynxContext) context).getContext() : context;
    BluetoothManager manager =
        (BluetoothManager) this.context.getSystemService(Context.BLUETOOTH_SERVICE);
    adapter = manager == null ? null : manager.getAdapter();
    ensureReceiver();
  }
  private void ensureReceiver() {
    if (receiverRegistered)
      return;
    IntentFilter filter = new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED);
    if (Build.VERSION.SDK_INT >= 33)
      context.registerReceiver(stateReceiver, filter, Context.RECEIVER_EXPORTED);
    else
      context.registerReceiver(stateReceiver, filter);
    receiverRegistered = true;
  }
  @Override
  public void destroy() {
    handler.post(() -> cleanup());
    super.destroy();
  }
  private void cleanup() {
    try {
      if (scanCallback != null && adapter != null && adapter.getBluetoothLeScanner() != null)
        adapter.getBluetoothLeScanner().stopScan(scanCallback);
      for (BluetoothGatt g : connections.values()) {
        g.disconnect();
        g.close();
      }
    } catch (SecurityException ignored) {
    }
    scanCallback = null;
    connections.clear();
    for (Pending p : pending.values()) fail(p.callback, "BLE manager destroyed");
    pending.clear();
    for (String queuedId : new ArrayList<>(queues.keySet()))
      rejectQueue(queuedId, "BLE manager destroyed");
    events.clear();
    if (receiverRegistered) {
      context.unregisterReceiver(stateReceiver);
      receiverRegistered = false;
    }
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
  private void answer(Callback callback, Object value) {
    callback.invoke(obj("value", value).toString());
  }
  private void fail(Callback callback, String message) {
    callback.invoke(obj("error", message).toString());
  }
  private void event(String type, String id, Object value, String error) {
    JSONObject item = obj("type", type, "id", id, "value", value, "error", error);
    if (events.size() >= 2048)
      events.removeFirst();
    events.addLast(item);
  }
  private boolean allowed(String permission) {
    return Build.VERSION.SDK_INT < 23
        || context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
  }
  private boolean permitted() {
    return Build.VERSION.SDK_INT >= 31
        ? allowed(Manifest.permission.BLUETOOTH_SCAN) && allowed(Manifest.permission.BLUETOOTH_CONNECT)
        : allowed(Manifest.permission.ACCESS_FINE_LOCATION);
  }
  private String state() {
    if (adapter == null)
      return "Unsupported";
    if (!permitted())
      return "Unauthorized";
    return adapter.isEnabled() ? "PoweredOn" : "PoweredOff";
  }
  private JSONObject device(BluetoothDevice d, Integer rssi) {
    return obj("id", d.getAddress(), "name", d.getName(), "localName", d.getName(), "rssi", rssi, "mtu",
        mtus.get(d.getAddress()));
  }
  private JSONObject characteristic(BluetoothGattCharacteristic c) {
    return characteristic(c, c.getValue());
  }
  private JSONObject characteristic(BluetoothGattCharacteristic c, byte[] bytes) {
    int props = c.getProperties();
    return obj("uuid", c.getUuid().toString(), "serviceUUID", c.getService().getUuid().toString(),
        "value", bytes == null ? null : Base64.encodeToString(bytes, Base64.NO_WRAP),
        "isWritableWithResponse", (props & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0,
        "isWritableWithoutResponse",
        (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0, "isNotifiable",
        (props
            & (BluetoothGattCharacteristic.PROPERTY_NOTIFY
                | BluetoothGattCharacteristic.PROPERTY_INDICATE))
            != 0);
  }
  private void begin(String id, String op, Callback callback) {
    if (pending.containsKey(id))
      throw new IllegalStateException("A GATT operation is already pending for " + id);
    pending.put(id, new Pending(op, callback));
  }
  private void complete(String id, String op, Object value, String error) {
    Pending p = pending.get(id);
    if (p == null || !p.operation.equals(op))
      return;
    pending.remove(id);
    if (error == null)
      answer(p.callback, value);
    else
      fail(p.callback, error);
    runNext(id);
  }
  private void runNext(String id) {
    ArrayDeque<Queued> queue = queues.get(id);
    if (queue == null || pending.containsKey(id))
      return;
    Queued next = queue.pollFirst();
    if (queue.isEmpty())
      queues.remove(id);
    if (next == null)
      return;
    try {
      dispatch(next.method, next.arguments, next.callback);
    } catch (Exception e) {
      Pending current = pending.get(id);
      if (current != null && current.callback == next.callback)
        pending.remove(id);
      fail(next.callback, e.getMessage() == null ? e.toString() : e.getMessage());
    }
    if (!pending.containsKey(id))
      runNext(id);
  }
  private void rejectQueue(String id, String error) {
    ArrayDeque<Queued> queue = queues.remove(id);
    if (queue != null)
      for (Queued q : queue) fail(q.callback, error);
  }
  private BluetoothGatt gatt(String id) {
    BluetoothGatt g = connections.get(id);
    if (g == null)
      throw new IllegalStateException("Device is not connected: " + id);
    return g;
  }
  private BluetoothGattCharacteristic find(JSONArray a) {
    BluetoothGattService s = gatt(a.optString(0)).getService(UUID.fromString(a.optString(1)));
    BluetoothGattCharacteristic c =
        s == null ? null : s.getCharacteristic(UUID.fromString(a.optString(2)));
    if (c == null)
      throw new IllegalArgumentException("GATT characteristic not found");
    return c;
  }
  private void start(String id, String op, Callback callback, boolean started) {
    if (!started) {
      complete(id, op, null, "Could not start " + op);
    }
  }
  private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
    @Override
    public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
      handler.post(() -> {
        String id = g.getDevice().getAddress();
        if (connections.get(id) != g) {
          g.close();
          return;
        }
        if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
          connections.put(id, g);
          complete(id, "connect", device(g.getDevice(), null), null);
        } else if (newState == BluetoothProfile.STATE_DISCONNECTED
            || status != BluetoothGatt.GATT_SUCCESS) {
          connections.remove(id);
          mtus.remove(id);
          String error =
              status == BluetoothGatt.GATT_SUCCESS ? null : "GATT connection error " + status;
          Pending p = pending.remove(id);
          if (p != null)
            fail(p.callback, error == null ? "Device disconnected" : error);
          rejectQueue(id, "Device disconnected");
          event("disconnect", id, device(g.getDevice(), null), error);
          g.close();
        }
      });
    }
    @Override
    public void onServicesDiscovered(BluetoothGatt g, int status) {
      handler.post(() -> {
        String id = g.getDevice().getAddress();
        if (connections.get(id) == g)
          complete(id, "discover", device(g.getDevice(), null),
              status == 0 ? null : "Discovery failed: " + status);
      });
    }
    @Override
    public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
      handler.post(() -> {
        String id = g.getDevice().getAddress();
        if (connections.get(id) != g)
          return;
        if (status == 0)
          mtus.put(id, mtu);
        complete(id, "mtu", device(g.getDevice(), null), status == 0 ? null : "MTU failed: " + status);
      });
    }
    @Override
    public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
      onCharacteristicRead(g, c, c.getValue(), status);
    }
    @Override
    public void onCharacteristicRead(
        BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
      JSONObject snapshot = characteristic(c, value);
      String id = g.getDevice().getAddress();
      handler.post(() -> {
        if (connections.get(id) == g)
          complete(id, "read", snapshot, status == 0 ? null : "Read failed: " + status);
      });
    }
    @Override
    public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
      handler.post(() -> {
        String id = g.getDevice().getAddress();
        if (connections.get(id) == g)
          complete(id, "write", null, status == 0 ? null : "Write failed: " + status);
      });
    }
    @Override
    public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
      handler.post(() -> {
        String id = g.getDevice().getAddress();
        if (connections.get(id) != g)
          return;
        Pending current = pending.get(id);
        if (current != null
            && (current.operation.equals("monitor") || current.operation.equals("unmonitor")))
          complete(id, current.operation, characteristic(d.getCharacteristic()),
              status == 0 ? null : "Subscription failed: " + status);
      });
    }
    @Override
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
      onCharacteristicChanged(g, c, c.getValue());
    }
    @Override
    public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
      JSONObject snapshot = characteristic(c, value);
      String id = g.getDevice().getAddress();
      handler.post(() -> {
        if (connections.get(id) == g)
          event("notification", id, snapshot, null);
      });
    }
  };

  private void requestPermissions(Callback callback) {
    if (permitted()) {
      answer(callback, true);
      return;
    }
    Context current = context;
    while (current instanceof android.content.ContextWrapper && !(current instanceof Activity))
      current = ((android.content.ContextWrapper) current).getBaseContext();
    if (!(current instanceof Activity)) {
      fail(callback, "An Activity is required to request Bluetooth permissions");
      return;
    }
    String[] permissions = Build.VERSION.SDK_INT >= 31
        ? new String[] {Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}
        : new String[] {Manifest.permission.ACCESS_FINE_LOCATION};
    Activity activity = (Activity) current;
    PermissionFragment fragment = new PermissionFragment();
    fragment.result = () -> answer(callback, permitted());
    activity.getFragmentManager().beginTransaction().add(fragment, "OddBlePermissions").commit();
    activity.getFragmentManager().executePendingTransactions();
    fragment.requestPermissions(permissions, 32841);
  }

  public static final class PermissionFragment extends android.app.Fragment {
    private Runnable result;
    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] grants) {
      if (code != 32841)
        return;
      if (result != null)
        result.run();
      result = null;
      if (isAdded())
        getFragmentManager().beginTransaction().remove(this).commitAllowingStateLoss();
    }
  }
  private JSONObject bond(BluetoothDevice device) {
    int state = device.getBondState();
    return obj("supported", true, "available", true, "state",
        state == BluetoothDevice.BOND_BONDED        ? "bonded"
            : state == BluetoothDevice.BOND_BONDING ? "bonding"
                                                    : "none",
        "reason", null);
  }
  private void waitBond(BluetoothDevice device, boolean target, long deadline, Callback callback) {
    JSONObject result = bond(device);
    boolean done = target ? device.getBondState() == BluetoothDevice.BOND_BONDED
                          : device.getBondState() == BluetoothDevice.BOND_NONE;
    if (done || android.os.SystemClock.elapsedRealtime() >= deadline) {
      try {
        result.put(target ? "completed" : "removed", done);
        if (!done)
          result.put("reason", "timeout");
      } catch (Exception ignored) {
      }
      answer(callback, result);
    } else
      handler.postDelayed(() -> waitBond(device, target, deadline, callback), 200);
  }
  @LynxMethod
  public void call(String method, String arguments, Callback callback) {
    handler.post(() -> {
      try {
        dispatch(method, new JSONArray(arguments), callback);
      } catch (Exception e) {
        String id = "";
        try {
          id = new JSONArray(arguments).optString(0);
        } catch (Exception ignored) {
        }
        Pending current = pending.get(id);
        if (current != null && current.callback == callback)
          pending.remove(id);
        fail(callback, e.getMessage() == null ? e.toString() : e.getMessage());
        runNext(id);
      }
    });
  }
  private void dispatch(String method, JSONArray a, Callback callback) throws Exception {
    String id = a.optString(0);
    boolean gattOperation = method.equals("connectToDevice")
        || method.equals("discoverAllServicesAndCharacteristicsForDevice")
        || method.equals("servicesForDevice") || method.equals("characteristicsForDevice")
        || method.equals("readCharacteristicForDevice") || method.startsWith("writeCharacteristic")
        || method.equals("monitorCharacteristicForDevice") || method.equals("unmonitor")
        || method.equals("requestMTUForDevice");
    if (gattOperation && pending.containsKey(id)) {
      ArrayDeque<Queued> queue = queues.get(id);
      if (queue == null) {
        queue = new ArrayDeque<>();
        queues.put(id, queue);
      }
      if (queue.size() >= 128)
        throw new IllegalStateException("GATT operation queue is full");
      queue.addLast(new Queued(method, a, callback));
      return;
    }
    switch (method) {
      case "info":
        ensureReceiver();
        answer(callback, obj("os", "android", "androidApiLevel", Build.VERSION.SDK_INT));
        return;
      case "requestPermissions":
        requestPermissions(callback);
        return;
      case "state":
        answer(callback, state());
        return;
      case "poll":
        JSONArray batch = new JSONArray();
        while (!events.isEmpty()) batch.put(events.removeFirst());
        answer(callback, batch);
        return;
      case "startDeviceScan": {
        if (adapter == null || adapter.getBluetoothLeScanner() == null)
          throw new IllegalStateException("Bluetooth scanning unavailable");
        if (scanCallback != null)
          adapter.getBluetoothLeScanner().stopScan(scanCallback);
        List<ScanFilter> filters = new ArrayList<>();
        JSONArray uuids = a.optJSONArray(0);
        if (uuids != null)
          for (int i = 0; i < uuids.length(); i++)
            filters.add(new ScanFilter.Builder()
                    .setServiceUuid(new ParcelUuid(UUID.fromString(uuids.getString(i))))
                    .build());
        scanCallback = new ScanCallback() {
          @Override
          public void onScanResult(int type, ScanResult result) {
            handler.post(()
                             -> event("scan", result.getDevice().getAddress(),
                                 device(result.getDevice(), result.getRssi()), null));
          }
          @Override
          public void onScanFailed(int code) {
            handler.post(() -> event("scan", null, null, "Scan failed: " + code));
          }
        };
        adapter.getBluetoothLeScanner().startScan(filters,
            new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
            scanCallback);
        answer(callback, null);
        return;
      }
      case "stopDeviceScan":
        if (scanCallback != null && adapter != null && adapter.getBluetoothLeScanner() != null)
          adapter.getBluetoothLeScanner().stopScan(scanCallback);
        scanCallback = null;
        answer(callback, null);
        return;
      case "connectToDevice": {
        if (connections.containsKey(id)) {
          answer(callback, device(connections.get(id).getDevice(), null));
          return;
        }
        BluetoothDevice d = adapter.getRemoteDevice(id);
        begin(id, "connect", callback);
        JSONObject options = a.optJSONObject(1);
        boolean auto = options != null && options.optBoolean("autoConnect", false);
        BluetoothGatt g = d.connectGatt(context, auto, gattCallback, BluetoothDevice.TRANSPORT_LE);
        if (g == null)
          complete(id, "connect", null, "Unable to connect");
        else
          connections.put(id, g);
        return;
      }
      case "cancelDeviceConnection": {
        BluetoothGatt g = connections.remove(id);
        mtus.remove(id);
        if (g != null) {
          g.disconnect();
          g.close();
        }
        Pending p = pending.remove(id);
        if (p != null)
          fail(p.callback, "Connection cancelled");
        rejectQueue(id, "Connection cancelled");
        answer(callback, null);
        return;
      }
      case "discoverAllServicesAndCharacteristicsForDevice": {
        BluetoothGatt g = gatt(id);
        begin(id, "discover", callback);
        start(id, "discover", callback, g.discoverServices());
        return;
      }
      case "servicesForDevice": {
        JSONArray list = new JSONArray();
        for (BluetoothGattService s : gatt(id).getServices())
          list.put(obj("uuid", s.getUuid().toString()));
        answer(callback, list);
        return;
      }
      case "characteristicsForDevice": {
        BluetoothGattService s = gatt(id).getService(UUID.fromString(a.getString(1)));
        if (s == null)
          throw new IllegalArgumentException("Service not found");
        JSONArray list = new JSONArray();
        for (BluetoothGattCharacteristic c : s.getCharacteristics()) list.put(characteristic(c));
        answer(callback, list);
        return;
      }
      case "readCharacteristicForDevice": {
        BluetoothGatt g = gatt(id);
        BluetoothGattCharacteristic c = find(a);
        begin(id, "read", callback);
        start(id, "read", callback, g.readCharacteristic(c));
        return;
      }
      case "writeCharacteristicWithResponseForDevice":
      case "writeCharacteristicWithoutResponseForDevice": {
        BluetoothGatt g = gatt(id);
        BluetoothGattCharacteristic c = find(a);
        c.setWriteType(method.contains("Without") ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                                                  : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        c.setValue(Base64.decode(a.getString(3), Base64.DEFAULT));
        begin(id, "write", callback);
        start(id, "write", callback, g.writeCharacteristic(c));
        return;
      }
      case "monitorCharacteristicForDevice": {
        BluetoothGatt g = gatt(id);
        BluetoothGattCharacteristic c = find(a);
        if (!g.setCharacteristicNotification(c, true))
          throw new IllegalStateException("Cannot enable notification");
        BluetoothGattDescriptor descriptor =
            c.getDescriptor(UUID.fromString("00002902-0000-1000-8000-00805f9b34fb"));
        if (descriptor == null)
          throw new IllegalStateException("CCCD missing");
        descriptor.setValue((c.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
        begin(id, "monitor", callback);
        start(id, "monitor", callback, g.writeDescriptor(descriptor));
        return;
      }
      case "unmonitor": {
        BluetoothGatt g = gatt(id);
        BluetoothGattCharacteristic c = find(a);
        g.setCharacteristicNotification(c, false);
        BluetoothGattDescriptor descriptor =
            c.getDescriptor(UUID.fromString("00002902-0000-1000-8000-00805f9b34fb"));
        if (descriptor == null) {
          answer(callback, null);
          return;
        }
        descriptor.setValue(BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
        begin(id, "unmonitor", callback);
        start(id, "unmonitor", callback, g.writeDescriptor(descriptor));
        return;
      }
      case "requestMTUForDevice": {
        BluetoothGatt g = gatt(id);
        begin(id, "mtu", callback);
        start(id, "mtu", callback, g.requestMtu(a.getInt(1)));
        return;
      }
      case "bondState":
        answer(callback, bond(adapter.getRemoteDevice(id)));
        return;
      case "ensureBond": {
        BluetoothDevice d = adapter.getRemoteDevice(id);
        if (d.getBondState() == BluetoothDevice.BOND_NONE && !d.createBond())
          throw new IllegalStateException("Failed to start bonding");
        waitBond(d, true, android.os.SystemClock.elapsedRealtime() + a.optLong(1, 25000), callback);
        return;
      }
      case "unbond": {
        BluetoothDevice d = adapter.getRemoteDevice(id);
        if (d.getBondState() != BluetoothDevice.BOND_NONE
            && !((Boolean) BluetoothDevice.class.getMethod("removeBond").invoke(d)))
          throw new IllegalStateException("Failed to remove bond");
        waitBond(d, false, android.os.SystemClock.elapsedRealtime() + 25000, callback);
        return;
      }
      case "destroy":
        cleanup();
        answer(callback, null);
        return;
      default:
        throw new IllegalArgumentException("Unknown BLE method: " + method);
    }
  }
}
