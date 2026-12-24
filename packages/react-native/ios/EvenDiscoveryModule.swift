import ExpoModulesCore
import Network

/**
 * Browses DNS-SD with NWBrowser and resolves each instance to a host and port by opening a short
 * TCP connection to the service endpoint, which is how Network.framework exposes resolution.
 * IPv4 is tried first, then any address family. All state lives on `queue`.
 */
public class EvenDiscoveryModule: Module {
  private let queue = DispatchQueue(label: "org.oddrealities.sdk.discovery")
  private var browser: NWBrowser?
  private var resolving: [String: NWConnection] = [:]
  private var found = Set<String>()

  public func definition() -> ModuleDefinition {
    Name("EvenDiscovery")

    Events("onFound", "onLost", "onReady", "onError")

    AsyncFunction("start") { (serviceType: String) in
      self.queue.async { self.startBrowsing(serviceType) }
    }

    AsyncFunction("stop") {
      self.queue.async { self.stopBrowsing() }
    }

    OnDestroy {
      self.queue.sync { self.stopBrowsing() }
    }
  }

  private func startBrowsing(_ serviceType: String) {
    stopBrowsing()
    let browser = NWBrowser(for: .bonjourWithTXTRecord(type: serviceType, domain: "local."), using: NWParameters())
    browser.stateUpdateHandler = { [weak self] state in
      switch state {
      case .ready:
        self?.sendEvent("onReady", [:])
      case .failed(let error), .waiting(let error):
        // A denied Local Network permission arrives here as a waiting state.
        self?.sendEvent("onError", ["message": "\(error)"])
      default:
        break
      }
    }
    browser.browseResultsChangedHandler = { [weak self] _, changes in
      self?.apply(changes)
    }
    self.browser = browser
    browser.start(queue: queue)
  }

  private func stopBrowsing() {
    browser?.cancel()
    browser = nil
    for connection in resolving.values {
      connection.cancel()
    }
    resolving.removeAll()
    found.removeAll()
  }

  private func apply(_ changes: Set<NWBrowser.Result.Change>) {
    for change in changes {
      switch change {
      case .added(let result):
        resolve(result, ipv4Only: true)
      case .changed(old: _, new: let result, flags: _):
        resolve(result, ipv4Only: true)
      case .removed(let result):
        lose(result)
      default:
        break
      }
    }
  }

  private static func instanceName(_ endpoint: NWEndpoint) -> String? {
    if case let .service(name, _, _, _) = endpoint {
      return name
    }
    return nil
  }

  private static func txtRecord(_ result: NWBrowser.Result) -> [String: String] {
    if case let .bonjour(record) = result.metadata {
      return record.dictionary
    }
    return [:]
  }

  private static func hostText(_ host: NWEndpoint.Host) -> String {
    switch host {
    case .ipv4(let address):
      return address.rawValue.map { String($0) }.joined(separator: ".")
    case .ipv6(let address):
      // Keeps the `%scope` zone, without which a link-local address cannot be reached.
      return "\(address)"
    case .name(let name, _):
      return name
    @unknown default:
      return "\(host)"
    }
  }

  private func resolve(_ result: NWBrowser.Result, ipv4Only: Bool) {
    guard let id = Self.instanceName(result.endpoint) else { return }
    let txt = Self.txtRecord(result)
    resolving[id]?.cancel()
    let parameters = NWParameters.tcp
    if ipv4Only, let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options {
      ip.version = .v4
    }
    let connection = NWConnection(to: result.endpoint, using: parameters)
    resolving[id] = connection
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      guard let self, let connection else { return }
      switch state {
      case .ready:
        guard self.resolving[id] === connection else {
          connection.cancel()
          return
        }
        if case let .hostPort(host, port)? = connection.currentPath?.remoteEndpoint {
          self.found.insert(id)
          self.sendEvent("onFound", [
            "id": id,
            "host": Self.hostText(host),
            "port": Int(port.rawValue),
            "txt": txt
          ])
        }
        connection.cancel()
      case .failed(let error), .waiting(let error):
        connection.cancel()
        // A connection that `lose`, `stopBrowsing`, or a newer resolve replaced reports nothing.
        guard self.resolving[id] === connection else { return }
        if ipv4Only {
          self.resolve(result, ipv4Only: false)
        } else {
          self.sendEvent("onError", ["message": "Could not resolve \(id): \(error)"])
        }
      case .cancelled:
        if self.resolving[id] === connection {
          self.resolving[id] = nil
        }
      default:
        break
      }
    }
    connection.start(queue: queue)
  }

  private func lose(_ result: NWBrowser.Result) {
    guard let id = Self.instanceName(result.endpoint) else { return }
    resolving[id]?.cancel()
    resolving[id] = nil
    if found.remove(id) != nil {
      sendEvent("onLost", ["id": id])
    }
  }
}
