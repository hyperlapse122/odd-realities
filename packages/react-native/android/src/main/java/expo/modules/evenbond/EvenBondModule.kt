package expo.modules.evenbond

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Explicit OS bond control for Android. `react-native-ble-plx` has no API to
 * create or remove an OS SMP bond, which the Even R1 requires.
 *
 * This module owns only the OS bond operations for one address at a time.
 * App-level bonding and ownership stay in session state; unbond removes only
 * the target device's OS bond and never toggles global Bluetooth state.
 */
private fun statusResult(
  supported: Boolean,
  available: Boolean,
  state: String,
  reason: String?
): Map<String, Any?> = mapOf(
  "supported" to supported,
  "available" to available,
  "state" to state,
  "reason" to reason
)

private fun ensureResult(
  supported: Boolean,
  available: Boolean,
  state: String,
  reason: String?,
  completed: Boolean
): Map<String, Any?> = mapOf(
  "supported" to supported,
  "available" to available,
  "state" to state,
  "reason" to reason,
  "completed" to completed
)

private fun unbondResult(
  supported: Boolean,
  available: Boolean,
  removed: Boolean,
  state: String,
  reason: String?
): Map<String, Any?> = mapOf(
  "supported" to supported,
  "available" to available,
  "removed" to removed,
  "state" to state,
  "reason" to reason
)

class EvenBondModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val lock = Any()
  private val waiters = mutableMapOf<String, BondWaiter>()

  override fun definition() = ModuleDefinition {
    Name("EvenBond")

    AsyncFunction("bondState") { address: String -> bondState(address) }
    AsyncFunction("ensureBond") { address: String, timeoutMs: Double ->
      ensureBond(address, timeoutMs.toLong())
    }
    AsyncFunction("unbond") { address: String -> unbond(address) }

    OnDestroy {
      cancelAllWaiters()
    }
  }

  private data class Target(
    val context: Context,
    val device: BluetoothDevice
  )

  private data class TargetError(
    val supported: Boolean,
    val available: Boolean,
    val state: String,
    val reason: String
  ) {
    fun toStatus(): Map<String, Any?> = statusResult(supported, available, state, reason)
    fun toEnsure(): Map<String, Any?> = ensureResult(supported, available, state, reason, false)
    fun toUnbond(): Map<String, Any?> = unbondResult(supported, available, false, state, reason)
  }

  private data class TargetResolution(
    val target: Target?,
    val failure: TargetError?
  )

  private class BondWaiter(
    val address: String,
    val context: Context,
    val receiver: BroadcastReceiver,
    val timeout: Runnable,
    val callback: (Map<String, Any?>) -> Unit,
    var sawBonding: Boolean = false,
    var done: Boolean = false
  )

  private fun reactContext(): Context? {
    return try {
      appContext.reactContext
    } catch (_: Throwable) {
      null
    }
  }

  private fun hasBlePermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 31) return true
    return try {
      context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) ==
        PackageManager.PERMISSION_GRANTED
    } catch (_: Throwable) {
      false
    }
  }

  private fun stateName(value: Int): String = when (value) {
    BluetoothDevice.BOND_NONE -> "none"
    BluetoothDevice.BOND_BONDING -> "bonding"
    BluetoothDevice.BOND_BONDED -> "bonded"
    else -> "unknown"
  }

  private fun resolveTarget(address: String): TargetResolution {
    val trimmed = address.trim()
    if (!MAC_ADDRESS.matches(trimmed)) {
      return TargetResolution(null, TargetError(true, true, "unknown", "invalid_address"))
    }
    val context = reactContext()
      ?: return TargetResolution(null, TargetError(true, false, "unknown", "context_unavailable"))
    if (!hasBlePermission(context)) {
      return TargetResolution(null, TargetError(true, false, "unknown", "permission_denied"))
    }
    val manager = try {
      context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    } catch (_: Throwable) {
      null
    }
    val adapter: BluetoothAdapter? = try {
      manager?.adapter
    } catch (_: SecurityException) {
      null
    } catch (_: Throwable) {
      null
    }
    if (adapter == null) {
      return TargetResolution(null, TargetError(true, false, "unknown", "adapter_unavailable"))
    }
    val enabled = try {
      adapter.isEnabled
    } catch (_: Throwable) {
      false
    }
    if (!enabled) {
      return TargetResolution(null, TargetError(true, false, "unknown", "bluetooth_off"))
    }
    val device = try {
      adapter.getRemoteDevice(trimmed)
    } catch (_: IllegalArgumentException) {
      return TargetResolution(null, TargetError(true, true, "unknown", "invalid_address"))
    } catch (_: SecurityException) {
      return TargetResolution(null, TargetError(true, false, "unknown", "permission_denied"))
    } catch (_: Throwable) {
      return TargetResolution(null, TargetError(true, false, "unknown", "native_error"))
    }
    return TargetResolution(Target(context, device), null)
  }

  @SuppressLint("MissingPermission")
  private fun safeBondState(device: BluetoothDevice): String {
    return try {
      stateName(device.bondState)
    } catch (_: Throwable) {
      "unknown"
    }
  }

  @SuppressLint("MissingPermission")
  private fun bondState(address: String): Map<String, Any?> {
    val resolution = resolveTarget(address)
    resolution.failure?.let { return it.toStatus() }
    val target = resolution.target
      ?: return statusResult(true, false, "unknown", "native_error")
    return try {
      statusResult(true, true, stateName(target.device.bondState), null)
    } catch (_: SecurityException) {
      statusResult(true, false, "unknown", "permission_denied")
    } catch (_: Throwable) {
      statusResult(true, false, "unknown", "native_error")
    }
  }

  @SuppressLint("MissingPermission")
  private fun ensureBond(address: String, timeoutMs: Long): Map<String, Any?> {
    if (timeoutMs <= 0) {
      return ensureResult(true, true, "unknown", "invalid_timeout", false)
    }
    val effectiveTimeout = timeoutMs.coerceIn(1L, MAX_BOND_TIMEOUT_MS)
    val resolution = resolveTarget(address)
    resolution.failure?.let { return it.toEnsure() }
    val target = resolution.target
      ?: return ensureResult(true, false, "unknown", "native_error", false)
    val initial = try {
      target.device.bondState
    } catch (_: SecurityException) {
      return ensureResult(true, false, "unknown", "permission_denied", false)
    } catch (_: Throwable) {
      return ensureResult(true, false, "unknown", "native_error", false)
    }
    if (initial == BluetoothDevice.BOND_BONDED) {
      return ensureResult(true, true, "bonded", null, true)
    }
    val addressKey = target.device.address.lowercase()
    val busy = synchronized(lock) { waiters.containsKey(addressKey) }
    if (busy) {
      return ensureResult(true, true, stateName(initial), "busy", false)
    }

    val latch = CountDownLatch(1)
    val result = AtomicReference<Map<String, Any?>>()
    mainHandler.post {
      try {
        startWaiting(target, initial, effectiveTimeout) { value ->
          result.set(value)
          latch.countDown()
        }
      } catch (_: Throwable) {
        result.set(ensureResult(true, false, stateName(initial), "native_error", false))
        latch.countDown()
      }
    }
    val finished = try {
      latch.await(effectiveTimeout + LATCH_GRACE_MS, TimeUnit.MILLISECONDS)
    } catch (_: InterruptedException) {
      false
    }
    if (!finished) {
      mainHandler.post {
        val waiter = synchronized(lock) { waiters[addressKey] }
        if (waiter != null) {
          finishWaiter(waiter, ensureResult(true, true, safeBondState(target.device), "timeout", false))
        }
      }
      return ensureResult(true, true, "unknown", "timeout", false)
    }
    return result.get() ?: ensureResult(true, false, "unknown", "native_error", false)
  }

  @SuppressLint("MissingPermission")
  private fun startWaiting(
    target: Target,
    initial: Int,
    timeoutMs: Long,
    callback: (Map<String, Any?>) -> Unit
  ) {
    val addressKey = target.device.address.lowercase()
    var waiterRef: BondWaiter? = null
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action != BluetoothDevice.ACTION_BOND_STATE_CHANGED) return
        val device = deviceFromIntent(intent) ?: return
        val address = try {
          device.address
        } catch (_: Throwable) {
          return
        }
        if (!address.equals(addressKey, ignoreCase = true)) return
        val waiter = waiterRef ?: return
        val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)
        when (state) {
          BluetoothDevice.BOND_BONDED -> finishWaiter(
            waiter,
            ensureResult(true, true, "bonded", null, true)
          )
          BluetoothDevice.BOND_BONDING -> {
            waiter.sawBonding = true
          }
          BluetoothDevice.BOND_NONE -> {
            if (waiter.sawBonding) {
              finishWaiter(
                waiter,
                ensureResult(true, true, "none", "request_failed", false)
              )
            }
          }
        }
      }
    }
    val timeoutRunnable = Runnable {
      val waiter = waiterRef ?: return@Runnable
      finishWaiter(
        waiter,
        ensureResult(true, true, safeBondState(target.device), "timeout", false)
      )
    }
    val waiter = BondWaiter(addressKey, target.context, receiver, timeoutRunnable, callback)
    waiterRef = waiter
    synchronized(lock) { waiters[addressKey] = waiter }
    val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
    try {
      if (Build.VERSION.SDK_INT >= 33) {
        target.context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        target.context.registerReceiver(receiver, filter)
      }
    } catch (_: SecurityException) {
      finishWaiter(
        waiter,
        ensureResult(true, false, stateName(initial), "permission_denied", false)
      )
      return
    } catch (_: Throwable) {
      finishWaiter(
        waiter,
        ensureResult(true, false, stateName(initial), "receiver_error", false)
      )
      return
    }
    mainHandler.postDelayed(timeoutRunnable, timeoutMs)
    if (initial != BluetoothDevice.BOND_BONDING) {
      val requested = try {
        target.device.createBond()
      } catch (_: SecurityException) {
        finishWaiter(
          waiter,
          ensureResult(true, false, stateName(initial), "permission_denied", false)
        )
        return
      } catch (_: Throwable) {
        false
      }
      if (!requested) {
        finishWaiter(
          waiter,
          ensureResult(true, true, stateName(initial), "request_failed", false)
        )
      }
    }
  }

  private fun finishWaiter(waiter: BondWaiter, value: Map<String, Any?>) {
    synchronized(lock) {
      if (waiter.done) return
      waiter.done = true
      if (waiters[waiter.address] === waiter) {
        waiters.remove(waiter.address)
      }
    }
    mainHandler.removeCallbacks(waiter.timeout)
    try {
      waiter.context.unregisterReceiver(waiter.receiver)
    } catch (_: IllegalArgumentException) {
    } catch (_: SecurityException) {
    } catch (_: Throwable) {
    }
    waiter.callback(value)
  }

  private fun cancelAllWaiters() {
    val active = synchronized(lock) { waiters.values.toList() }
    for (waiter in active) {
      finishWaiter(waiter, ensureResult(true, false, "unknown", "native_error", false))
    }
  }

  @SuppressLint("MissingPermission")
  private fun unbond(address: String): Map<String, Any?> {
    val resolution = resolveTarget(address)
    resolution.failure?.let { return it.toUnbond() }
    val target = resolution.target
      ?: return unbondResult(true, false, false, "unknown", "native_error")
    return try {
      val method = target.device.javaClass.getMethod("removeBond")
      val removed = (method.invoke(target.device) as? Boolean) ?: true
      val state = safeBondState(target.device)
      unbondResult(
        true,
        true,
        removed,
        state,
        if (removed) null else "remove_failed"
      )
    } catch (_: SecurityException) {
      unbondResult(true, false, false, safeBondState(target.device), "permission_denied")
    } catch (_: NoSuchMethodException) {
      unbondResult(true, true, false, safeBondState(target.device), "remove_failed")
    } catch (_: Throwable) {
      unbondResult(true, false, false, safeBondState(target.device), "native_error")
    }
  }

  private fun deviceFromIntent(intent: Intent): BluetoothDevice? {
    return try {
      if (Build.VERSION.SDK_INT >= 33) {
        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
      }
    } catch (_: Throwable) {
      null
    }
  }

  companion object {
    private val MAC_ADDRESS = Regex("^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")
    private const val MAX_BOND_TIMEOUT_MS = 60_000L
    private const val LATCH_GRACE_MS = 1_000L
  }
}
