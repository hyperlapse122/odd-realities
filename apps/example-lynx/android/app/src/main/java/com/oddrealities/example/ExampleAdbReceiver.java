package com.oddrealities.example;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ExampleAdbReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    ExampleAdb bridge = ExampleAdb.current;
    if (bridge == null || intent == null)
      return;
    if ("com.even.kotlin.DEBUG_BLE_BRIDGE_START".equals(intent.getAction())) {
      bridge.start(Math.max(1024, Math.min(65535, intent.getIntExtra("port", 8765))));
    } else if ("com.even.kotlin.DEBUG_BLE_BRIDGE_STOP".equals(intent.getAction()))
      bridge.stop();
  }
}
