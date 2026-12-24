package expo.modules.evendiscovery

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.Inet4Address
import java.net.InetAddress

/**
 * Browses DNS-SD with NsdManager and resolves found instances one at a time, because
 * resolveService allows a single resolution in flight before API 34. `resolving` tracks that
 * resolution across `stop()`, so a new browse waits for it instead of failing with
 * FAILURE_ALREADY_ACTIVE. `generation` drops callbacks from a browse that was stopped, and
 * `present` drops a resolution whose instance was lost while it was queued or in flight.
 */
class EvenDiscoveryModule : Module() {
  private val lock = Any()
  private var manager: NsdManager? = null
  private var listener: NsdManager.DiscoveryListener? = null
  private val pending = ArrayDeque<NsdServiceInfo>()
  private val present = mutableSetOf<String>()
  private val found = mutableSetOf<String>()
  private var resolving = false
  private var generation = 0

  override fun definition() = ModuleDefinition {
    Name("EvenDiscovery")

    Events("onFound", "onLost", "onReady", "onError")

    AsyncFunction("start") { serviceType: String -> start(serviceType) }

    AsyncFunction("stop") { stop() }

    OnDestroy { stop() }
  }

  private fun start(serviceType: String) {
    stop()
    val context = appContext.reactContext
    val nsd = context?.getSystemService(Context.NSD_SERVICE) as? NsdManager
    if (nsd == null) {
      sendEvent("onError", mapOf("message" to "Network service discovery is unavailable"))
      return
    }
    val browse = synchronized(lock) { generation }
    val discovery = object : NsdManager.DiscoveryListener {
      override fun onStartDiscoveryFailed(type: String, errorCode: Int) {
        if (isCurrent(browse)) sendEvent("onError", mapOf("message" to "Discovery failed to start (code $errorCode)"))
      }

      override fun onStopDiscoveryFailed(type: String, errorCode: Int) {}

      override fun onDiscoveryStarted(type: String) {
        if (isCurrent(browse)) sendEvent("onReady", emptyMap<String, Any>())
      }

      override fun onDiscoveryStopped(type: String) {}

      override fun onServiceFound(info: NsdServiceInfo) {
        synchronized(lock) {
          if (browse != generation) return
          present.add(info.serviceName)
          pending.addLast(info)
        }
        resolveNext()
      }

      override fun onServiceLost(info: NsdServiceInfo) {
        val wasFound = synchronized(lock) {
          if (browse != generation) return
          present.remove(info.serviceName)
          pending.removeAll { it.serviceName == info.serviceName }
          found.remove(info.serviceName)
        }
        if (wasFound) sendEvent("onLost", mapOf("id" to info.serviceName))
      }
    }
    synchronized(lock) {
      manager = nsd
      listener = discovery
    }
    nsd.discoverServices(serviceType, NsdManager.PROTOCOL_DNS_SD, discovery)
  }

  private fun stop() {
    val (nsd, discovery) = synchronized(lock) {
      generation += 1
      pending.clear()
      present.clear()
      found.clear()
      val current = manager to listener
      manager = null
      listener = null
      current
    }
    if (nsd != null && discovery != null) {
      try {
        nsd.stopServiceDiscovery(discovery)
      } catch (_: IllegalArgumentException) {
        // The listener was never registered because discovery failed to start.
      }
    }
  }

  private fun isCurrent(browse: Int): Boolean = synchronized(lock) { browse == generation }

  @Suppress("DEPRECATION")
  private fun resolveNext() {
    val nsd: NsdManager
    val info: NsdServiceInfo
    val browse: Int
    synchronized(lock) {
      if (resolving) return
      nsd = manager ?: return
      info = pending.removeFirstOrNull() ?: return
      resolving = true
      browse = generation
    }
    nsd.resolveService(info, object : NsdManager.ResolveListener {
      override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
        finishResolve()
      }

      override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
        val host = hostOf(serviceInfo)
        if (host != null && markFound(browse, serviceInfo.serviceName)) {
          sendEvent(
            "onFound",
            mapOf(
              "id" to serviceInfo.serviceName,
              "host" to host,
              "port" to serviceInfo.port,
              "txt" to txtOf(serviceInfo)
            )
          )
        }
        finishResolve()
      }
    })
  }

  private fun markFound(browse: Int, name: String): Boolean = synchronized(lock) {
    val current = browse == generation && name in present
    if (current) found.add(name)
    current
  }

  private fun finishResolve() {
    synchronized(lock) { resolving = false }
    resolveNext()
  }

  @Suppress("DEPRECATION")
  private fun hostOf(info: NsdServiceInfo): String? {
    val addresses: List<InetAddress> = if (Build.VERSION.SDK_INT >= 34) {
      info.hostAddresses
    } else {
      listOfNotNull(info.host)
    }
    val address = addresses.firstOrNull { it is Inet4Address } ?: addresses.firstOrNull()
    // An IPv6 host keeps its `%scope` zone, without which a link-local address cannot be reached.
    return address?.hostAddress
  }

  private fun txtOf(info: NsdServiceInfo): Map<String, String> =
    info.attributes.mapNotNull { (key, value) ->
      value?.let { key to String(it, Charsets.UTF_8) }
    }.toMap()
}
