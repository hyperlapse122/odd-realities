package expo.modules.evenadbbridge

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * JS face of [AdbBleBridgeServer]: start/stop the localhost socket, answer one
 * client, broadcast to all, and receive request lines and state changes as events.
 */
class EvenAdbBridgeModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val listener = object : AdbBleBridgeServer.Listener {
    override fun onRequest(clientId: Int, line: String) {
      emit("onRequest", mapOf("clientId" to clientId, "line" to line))
    }

    override fun onState(state: Map<String, Any?>) {
      emit("onState", state)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("EvenAdbBridge")
    Events("onRequest", "onState")

    OnCreate {
      AdbBleBridgeServer.attach(listener)
    }

    // A JS reload destroys this module, so it stops the bridge; start it again from the reloaded app.
    // A late destroy from a replaced module must not stop the bridge the new module owns.
    OnDestroy {
      if (AdbBleBridgeServer.detach(listener)) AdbBleBridgeServer.stop()
    }

    AsyncFunction("start") { port: Int ->
      AdbBleBridgeServer.start(port)
    }

    AsyncFunction("stop") {
      AdbBleBridgeServer.stop()
    }

    Function("send") { clientId: Int, line: String ->
      AdbBleBridgeServer.send(clientId, line)
    }

    Function("broadcast") { line: String ->
      AdbBleBridgeServer.broadcast(line)
    }
  }

  private fun emit(name: String, body: Map<String, Any?>) {
    mainHandler.post {
      try {
        sendEvent(name, body)
      } catch (_: Throwable) {
      }
    }
  }
}
