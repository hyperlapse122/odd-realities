#!/usr/bin/env python3
"""Host CLI for the Odd Realities example adb BLE bridge (shares the app's G2/R1 links).

The app exposes a localhost JSON-lines bridge on 127.0.0.1:8765 that shares its
existing G2 R/L and R1 GATT connections. Connect through the app normally, then:

    adb forward tcp:8765 tcp:8765
    python3 knowledge/tools/adb_ble_bridge.py status
    python3 knowledge/tools/adb_ble_bridge.py connections
    python3 knowledge/tools/adb_ble_bridge.py monitor --role g2 --direction rx
    python3 knowledge/tools/adb_ble_bridge.py send g2 <raw-hex-bytes>
    python3 knowledge/tools/adb_ble_bridge.py send r1 00971953f964016401000000080d003f0101
    python3 knowledge/tools/adb_ble_bridge.py logs --limit 50

Only uses the Python standard library. See knowledge/docs/protocols/adb-ble-bridge.md.
"""
import argparse
import json
import queue
import socket
import subprocess
import sys
import threading
import time


class BridgeError(RuntimeError):
    pass


class Bridge:
    def __init__(self, host, port):
        self.sock = socket.create_connection((host, port), timeout=4)
        self.sock.settimeout(None)
        self.rfile = self.sock.makefile("r", encoding="utf-8", newline="\n")
        self.wfile = self.sock.makefile("w", encoding="utf-8", newline="\n")
        self.write_lock = threading.Lock()
        self.pending_lock = threading.Lock()
        self.pending = {}
        self.events = queue.Queue()
        self.closed = False
        self.next_id = 1
        threading.Thread(target=self._read_loop, daemon=True).start()

    def _read_loop(self):
        try:
            for line in self.rfile:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if msg.get("id") is not None:
                    with self.pending_lock:
                        waiter = self.pending.pop(msg["id"], None)
                    if waiter is not None:
                        waiter["response"] = msg
                        waiter["event"].set()
                        continue
                self.events.put(msg)
        except Exception:
            pass
        finally:
            self.closed = True
            with self.pending_lock:
                for waiter in self.pending.values():
                    waiter["event"].set()
                self.pending.clear()

    def request(self, cmd, timeout=20.0, **args):
        with self.write_lock:
            req_id = self.next_id
            self.next_id += 1
            waiter = {"event": threading.Event(), "response": None}
            with self.pending_lock:
                self.pending[req_id] = waiter
            payload = {"id": req_id, "cmd": cmd}
            payload.update(args)
            self.wfile.write(json.dumps(payload, ensure_ascii=False) + "\n")
            self.wfile.flush()
        if not waiter["event"].wait(timeout):
            with self.pending_lock:
                self.pending.pop(req_id, None)
            raise BridgeError(f"timeout waiting for response to {cmd}")
        msg = waiter["response"]
        if msg is None:
            raise BridgeError("bridge closed the connection (check that the bridge is running)")
        if not msg.get("ok"):
            code = msg.get("code", "error")
            raise BridgeError(f"{code}: {msg.get('error', '')}")
        return msg.get("result")

    def next_event(self, timeout=None):
        try:
            return self.events.get(timeout=timeout)
        except queue.Empty:
            return None

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


def dump(value):
    print(json.dumps(value, ensure_ascii=False, indent=2))


ROLE_ALIASES = {
    "g2": "g2", "g2_r": "g2", "g2r": "g2", "right": "g2",
    "g2_left": "g2_left", "g2_l": "g2_left", "g2l": "g2_left", "left": "g2_left",
    "r1": "r1", "ring": "r1",
}


def canonical_role(role):
    return ROLE_ALIASES.get((role or "").strip().lower(), (role or "").strip().lower())


def fmt_ts(ms):
    seconds = ms / 1000.0
    local = time.localtime(seconds)
    millis = int(ms) % 1000
    return f"{time.strftime('%H:%M:%S', local)}.{millis:03d}"


def print_event(ev):
    kind = ev.get("event")
    if kind == "traffic":
        direction = (ev.get("direction") or "?").upper()
        role = ev.get("role") or "?"
        summary = ev.get("summary") or ""
        print(f"[{fmt_ts(ev.get('ts', time.time() * 1000))}] {direction} {role} "
              f"{ev.get('len', len(ev.get('data', '')) // 2)}B  {summary}", flush=True)
        if ev.get("data"):
            print(f"    {ev['data']}", flush=True)
    elif kind in ("connected", "disconnected", "error"):
        info = {k: v for k, v in ev.items() if k != "event"}
        print(f"[{kind}] {json.dumps(info, ensure_ascii=False)}", flush=True)
    else:
        print(json.dumps(ev, ensure_ascii=False), flush=True)


def require_adb(*args):
    try:
        subprocess.run(["adb", *args], check=True)
    except FileNotFoundError:
        raise SystemExit("adb not found. Add adb to PATH.")
    except subprocess.CalledProcessError as e:
        raise SystemExit(f"adb command failed: {' '.join(args)} (exit {e.returncode})")


def cmd_monitor(args, bridge):
    deadline = time.time() + args.duration if args.duration > 0 else None
    role_filter = canonical_role(args.role) if args.role else None
    direction_filter = args.direction.lower() if args.direction else None
    try:
        while True:
            wait = None
            if deadline is not None:
                wait = deadline - time.time()
                if wait <= 0:
                    break
            ev = bridge.next_event(timeout=wait)
            if ev is None:
                break
            if ev.get("event") == "traffic":
                if role_filter and canonical_role(ev.get("role")) != role_filter:
                    continue
                if direction_filter and (ev.get("direction") or "").lower() != direction_filter:
                    continue
            print_event(ev)
    except KeyboardInterrupt:
        pass


def cmd_logs(args, bridge):
    result = bridge.request("logs", limit=args.limit)
    if args.json:
        dump(result)
        return
    for entry in result.get("logs", []):
        print(f"[{entry.get('time', '')}] {entry.get('dir', '')}/{entry.get('tag', '')}  "
              f"{entry.get('summary', '')}")
        if entry.get("hex"):
            print(f"    {entry['hex']}")


def build_parser():
    p = argparse.ArgumentParser(description="Odd Realities example adb BLE bridge host CLI (shared app connections)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    sub = p.add_subparsers(dest="command", required=True)

    def add(name, help_text):
        sp = sub.add_parser(name, help=help_text)
        sp.add_argument("--host", default=argparse.SUPPRESS)
        sp.add_argument("--port", type=int, default=argparse.SUPPRESS)
        return sp

    add("forward", "run adb forward tcp:<port> tcp:<port>")
    add("start", "start the bridge via adb broadcast and set up adb forward")
    add("stop", "stop the bridge via adb broadcast")
    add("ping", "check connectivity")
    add("status", "show adapter, permission, app state and shared connections")
    add("connections", "list shared app G2 L/R and R1 connections")
    sp = add("send", "write raw bytes through an app connection (g2, g2_left, r1)")
    sp.add_argument("role", help="g2 | g2_left | r1 (aliases: g2_r, g2_l, ring)")
    sp.add_argument("data", nargs="+", help="raw hex bytes (spaces/colons allowed)")
    sp = add("logs", "show recent app protocol log entries")
    sp.add_argument("--limit", type=int, default=50)
    sp.add_argument("--json", action="store_true")
    sp = add("monitor", "stream shared TX/RX traffic events")
    sp.add_argument("--role", default=None, help="filter by role: g2, g2_left, r1")
    sp.add_argument("--direction", choices=["tx", "rx"], default=None)
    sp.add_argument("--duration", type=float, default=0, help="seconds; 0 = until Ctrl-C")
    return p


def main():
    args = build_parser().parse_args()
    if args.command == "forward":
        require_adb("forward", f"tcp:{args.port}", f"tcp:{args.port}")
        print(f"adb forward tcp:{args.port} tcp:{args.port} ok")
        return
    if args.command == "start":
        port = args.port
        require_adb(
            "shell", "am", "broadcast",
            "-n", "com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver",
            "-a", "com.oddrealities.example.DEBUG_BLE_BRIDGE_START",
            "--ei", "port", str(port),
        )
        require_adb("forward", f"tcp:{port}", f"tcp:{port}")
        print(f"bridge start requested on port {port}; adb forward ready")
        return
    if args.command == "stop":
        require_adb(
            "shell", "am", "broadcast",
            "-n", "com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver",
            "-a", "com.oddrealities.example.DEBUG_BLE_BRIDGE_STOP",
        )
        return

    bridge = Bridge(args.host, args.port)
    try:
        if args.command == "ping":
            print(bridge.request("ping"))
        elif args.command == "status":
            dump(bridge.request("status"))
        elif args.command == "connections":
            dump(bridge.request("connections"))
        elif args.command == "send":
            data = "".join(args.data)
            dump(bridge.request("send", role=args.role, data=data))
        elif args.command == "logs":
            cmd_logs(args, bridge)
        elif args.command == "monitor":
            cmd_monitor(args, bridge)
    except BridgeError as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(1)
    except ConnectionRefusedError:
        print(f"error: cannot connect to bridge at {args.host}:{args.port}. "
              "Is the app bridge enabled and `adb forward` set up?", file=sys.stderr)
        sys.exit(1)
    finally:
        bridge.close()


if __name__ == "__main__":
    main()
