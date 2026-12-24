#!/usr/bin/env python3
"""Drive the installed Expo Release app with adb and Python stdlib only. UI dumps go to
UiDumpServer.java, which the first dump compiles with the JDK and the Android SDK."""

import argparse
import atexit
import json
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

PACKAGE = "com.oddrealities.example"
ACTIVITY = f"{PACKAGE}/.MainActivity"
FIRMWARE_PHRASE = "Firmware is not bundled in this app."
PINNED_PHRASE = "official pinned URLs"
TABS = (
    ("devices", "Devices", "Devices tab"),
    ("status", "Status", "Status tab"),
    ("ai", "Even AI", "Talk tab"),
    ("apps", "Library", "Library tab"),
    ("tools", "Tools", "Tools tab"),
    ("settings", "Settings", "Settings tab"),
    ("console", "Console", "Console tab"),
    ("info", "Info", "Info tab"),
)
MORE_ROUTES = {"devices", "status", "tools", "settings", "console", "info"}
DESTINATIONS = {tab_id: (title, label) for tab_id, title, label in TABS}
DESTINATIONS["home"] = ("Even Companion", "Home tab")
DESTINATIONS["more"] = ("Gear", "Gear tab")
PRIMARY_TAB_IDS = {f"tab-{tab_id}" for tab_id in DESTINATIONS if tab_id not in MORE_ROUTES}
PRIMARY_TAB_LABELS = {DESTINATIONS[tab_id.removeprefix("tab-")][1] for tab_id in PRIMARY_TAB_IDS}

FLOW_STEPS = (
    "scan",
    "g2-auth",
    "g2-left",
    "r1-paired",
    "g2-time",
    "g2-settings",
    "r1-sync",
)
BOUNDS_RE = re.compile(r"^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$")


def resolve_adb() -> str:
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if sdk:
        candidate = Path(sdk) / "platform-tools" / "adb"
        if candidate.exists():
            return str(candidate)
    return shutil.which("adb") or "adb"


def resolve_sdk(adb: str) -> Path:
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if sdk:
        return Path(sdk)
    found = shutil.which(adb)
    if not found:
        raise RuntimeError("cannot find the Android SDK: set ANDROID_HOME")
    # adb lives in <sdk>/platform-tools.
    return Path(found).resolve().parent.parent


def newest(directory: Path) -> Path:
    """The final release with the highest version name, such as build-tools/37.0.0 or
    android-37.0. A release candidate (37.0.0-rc1) wins only when no final is installed."""
    def version(path: Path) -> tuple[bool, tuple[int, ...], tuple[int, ...]]:
        release, _, candidate = path.name.partition("-rc")
        return (
            not candidate,
            tuple(map(int, re.findall(r"\d+", release))),
            tuple(map(int, re.findall(r"\d+", candidate))),
        )
    if not directory.is_dir():
        raise RuntimeError(f"{directory} does not exist: set ANDROID_HOME to the Android SDK")
    entries = [path for path in directory.iterdir() if re.search(r"\d", path.name)]
    if not entries:
        raise RuntimeError(f"nothing installed in {directory}")
    return max(entries, key=version)


# Only a hang takes this long: no wait may fail because the host or the emulator is busy.
HANG_SECONDS = 300
DUMP_TIMEOUT_SECONDS = 60
DUMP_SERVER_SOURCE = Path(__file__).with_name("UiDumpServer.java")


def run_id() -> str:
    """The id of this run: MATRIX_RUN_ID when the host fixed it, else 8 random hex digits."""
    return os.environ.get("MATRIX_RUN_ID") or uuid.uuid4().hex[:8]


class DumpError(RuntimeError):
    pass


def build_dump_server(adb: str, jar: Path) -> None:
    """Compiles UiDumpServer.java into a dex jar with the newest platform and build-tools of the SDK
    that holds adb."""
    sdk = resolve_sdk(adb)
    android_jar = newest(sdk / "platforms") / "android.jar"
    d8 = newest(sdk / "build-tools") / "d8"
    java_home = os.environ.get("JAVA_HOME")
    javac = Path(java_home) / "bin" / "javac" if java_home else shutil.which("javac")
    if javac is None or not Path(javac).is_file():
        where = f"JAVA_HOME={java_home} has no bin/javac" if java_home else "no javac on PATH"
        raise RuntimeError(f"building the UI dump server needs a JDK: {where}")
    with tempfile.TemporaryDirectory() as work:
        classes, dex = Path(work) / "classes", Path(work) / "dex"
        dex.mkdir()
        for command in (
            [str(javac), "--release", "11", "-nowarn", "-cp", str(android_jar), "-d", str(classes), str(DUMP_SERVER_SOURCE)],
            [str(d8), "--min-api", "30", "--lib", str(android_jar), "--output", str(dex), str(classes / "UiDumpServer.class")],
        ):
            try:
                result = subprocess.run(command, capture_output=True, text=True)
            except FileNotFoundError:
                raise RuntimeError(f"{command[0]} not found: install a JDK and the Android build-tools") from None
            if result.returncode != 0:
                raise RuntimeError(f"{' '.join(command)} failed: {result.stdout}{result.stderr}")
        with zipfile.ZipFile(jar, "w") as archive:
            archive.write(dex / "classes.dex", "classes.dex")


class AdbDevice:
    def __init__(self, adb: str, serial: str, run: str | None = None) -> None:
        self.adb = adb
        self.serial = serial
        run = run or run_id()
        # Named by run, so two runs on one device never read, overwrite or kill each other's dump.
        self.dump_path = f"/sdcard/odd-realities-{run}-window.xml"
        self.dump_server_path = f"/data/local/tmp/odd-realities-{run}-uidump.jar"
        self.dump_server: subprocess.Popen[bytes] | None = None
        self.dump_server_pid: str | None = None
        self.dump_server_pushed = False
        self.dump_output = b""

    def close(self) -> None:
        self.stop_dump_server()
        self.run("shell", "rm", "-f", self.dump_path, self.dump_server_path, check=False)

    def close_at_exit(self) -> None:
        """Closes the device when the process exits, also on SIGTERM, which the matrix host sends
        its driver when the host exits. Without this a terminated run leaves its jar and dump on
        the device."""
        atexit.register(self.close)
        signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(128 + signum))

    def run(self, *args: str, check: bool = True) -> subprocess.CompletedProcess[bytes]:
        command = [self.adb, "-s", self.serial, *args]
        try:
            result = subprocess.run(command, capture_output=True, timeout=HANG_SECONDS)
            if result.returncode != 0 and re.search(rb"device ('.*' not found|offline)", result.stderr):
                # adb drops a busy emulator's connection now and then. The command never reached it.
                subprocess.run([*command[:3], "wait-for-device"], capture_output=True, timeout=HANG_SECONDS)
                result = subprocess.run(command, capture_output=True, timeout=HANG_SECONDS)
        except subprocess.TimeoutExpired as error:
            result = subprocess.CompletedProcess(command, 124, error.stdout or b"", b"adb command timed out")
        if check and result.returncode != 0:
            stderr = result.stderr.decode("utf-8", "replace")
            stdout = result.stdout.decode("utf-8", "replace")
            raise RuntimeError(f"{' '.join(command)} failed: {stdout}{stderr}")
        return result

    def text(self, *args: str, check: bool = True) -> str:
        return self.run(*args, check=check).stdout.decode("utf-8", "replace")

    def input(self, *args: str) -> None:
        """Runs `input <args>` on the device: a tap, key or text. Marks the dump server
        first, so the next dump shows what the input did."""
        if self.dump_server is not None:
            try:
                if self.request("mark", time.monotonic() + DUMP_TIMEOUT_SECONDS) != "ok":
                    self.stop_dump_server()
            except DumpError:
                # The server is stopped. The next dump starts a new one, which waits for quiet
                # from its own start, after this input.
                pass
        self.text("shell", "input", *args)

    def drag(self, x: int, start_y: int, end_y: int) -> None:
        """Scrolls without a fling: the page is where it stays when this returns."""
        deadline = time.monotonic() + DUMP_TIMEOUT_SECONDS
        if self.dump_server is None:
            self.start_dump_server(deadline)
        status = self.request(f"drag {x} {start_y} {end_y}", deadline)
        if status != "ok":
            raise DumpError(status)

    def request(self, line: str, deadline: float) -> str:
        """Sends one command line to the dump server and returns its status line."""
        assert self.dump_server is not None and self.dump_server.stdin is not None
        try:
            self.dump_server.stdin.write(f"{line}\n".encode())
            self.dump_server.stdin.flush()
        except OSError as error:
            self.stop_dump_server()
            raise DumpError(f"UI dump server is gone: {error}") from error
        return self.read_dump_output(deadline).decode("utf-8", "replace")

    def dump_window(self) -> bytes:
        """The active window's UI hierarchy XML, as `uiautomator dump` writes it."""
        deadline = time.monotonic() + DUMP_TIMEOUT_SECONDS
        if self.dump_server is None:
            self.run("wait-for-device")
            self.start_dump_server(deadline)
        status = self.request(f"dump {self.dump_path}", deadline)
        if not status.startswith("ok "):
            raise DumpError(status)
        return self.read_dump_output(deadline, int(status.split()[1]))

    def start_dump_server(self, deadline: float) -> None:
        # Built and pushed once per run; a restarted server reuses the jar.
        if not self.dump_server_pushed:
            with tempfile.TemporaryDirectory() as work:
                jar = Path(work) / "uidump.jar"
                build_dump_server(self.adb, jar)
                self.run("push", str(jar), self.dump_server_path)
            self.dump_server_pushed = True
        self.dump_output = b""
        self.dump_server = subprocess.Popen(
            [
                self.adb, "-s", self.serial, "shell",
                f"CLASSPATH={self.dump_server_path}:/system/framework/uiautomator.jar exec app_process /system/bin UiDumpServer",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        ready = self.read_dump_output(deadline).decode("utf-8", "replace")
        if not re.fullmatch(r"ready \d+", ready):
            self.stop_dump_server()
            raise DumpError(f"UI dump server did not start: {ready}")
        self.dump_server_pid = ready.split()[1]

    def stop_dump_server(self) -> None:
        server, self.dump_server = self.dump_server, None
        pid, self.dump_server_pid = self.dump_server_pid, None
        if server is None:
            return
        server.kill()
        server.wait()
        for stream in (server.stdin, server.stdout):
            try:
                stream.close()  # type: ignore[union-attr]
            except OSError:
                pass  # Input left in a pipe the server no longer reads.
        # A stuck server still holds UiAutomation on the device, which fails every next connection.
        # Only this run's server: another run's on the same device is not ours to stop.
        if pid is not None:
            self.run("shell", "kill", pid, check=False)

    def read_dump_output(self, deadline: float, size: int | None = None) -> bytes:
        """The server's next line without its newline, or its next `size` bytes. On a timeout or
        an exit, stops the server and raises DumpError."""
        assert self.dump_server is not None and self.dump_server.stdout is not None
        stream = self.dump_server.stdout.fileno()
        while (b"\n" not in self.dump_output) if size is None else (len(self.dump_output) < size):
            remaining = deadline - time.monotonic()
            chunk = os.read(stream, 1 << 16) if remaining > 0 and select.select([stream], [], [], remaining)[0] else None
            if not chunk:
                output = self.dump_output.decode("utf-8", "replace").strip()
                self.stop_dump_server()
                reason = "timed out" if chunk is None else "exited"
                raise DumpError(f"UI dump server {reason}: {output[-500:]}")
            self.dump_output += chunk
        if size is None:
            value, _, self.dump_output = self.dump_output.partition(b"\n")
            return value.rstrip(b"\r")
        value, self.dump_output = self.dump_output[:size], self.dump_output[size:]
        return value


def parse_bounds(node: ET.Element) -> tuple[int, int, int, int]:
    match = BOUNDS_RE.match(node.attrib.get("bounds", ""))
    if not match:
        raise AssertionError(f"invalid bounds on node: {node.attrib}")
    left, top, right, bottom = (int(value) for value in match.groups())
    return left, top, right, bottom


def center(node: ET.Element) -> tuple[int, int]:
    left, top, right, bottom = parse_bounds(node)
    return (left + right) // 2, (top + bottom) // 2


def screen_size(root: ET.Element) -> tuple[int, int]:
    for node in root.iter("node"):
        match = BOUNDS_RE.match(node.attrib.get("bounds", ""))
        if match:
            left, top, right, bottom = (int(value) for value in match.groups())
            if right > left and bottom > top:
                return right - left, bottom - top
    raise AssertionError("could not determine screen bounds from UI hierarchy")


def tab_bar_top(root: ET.Element) -> int | None:
    tops: list[int] = []
    for node in root.iter('node'):
        resource_id = node.attrib.get('resource-id', '')
        short_id = resource_id.split('/')[-1]
        if short_id in PRIMARY_TAB_IDS or node.attrib.get("content-desc") in PRIMARY_TAB_LABELS:
            _, top, _, _ = parse_bounds(node)
            tops.append(top)
    return min(tops) if tops else None


def lies_below(root: ET.Element, node: ET.Element) -> bool:
    """Whether a node that is not fully shown lies toward the bottom of the screen, so the page must
    move up to show it. A node cut off by the scroll view dumps with bounds clipped to it, which can
    put its top below its bottom (`[817,2637][1104,2613]` under a scroll view ending at 2613), so
    only the middle of the bounds says which side it is on."""
    _, top, _, bottom = parse_bounds(node)
    return top + bottom > screen_size(root)[1]


def visible_center(root: ET.Element, node: ET.Element) -> tuple[int, int] | None:
    left, top, right, bottom = parse_bounds(node)
    if right <= left or bottom <= top:
        return None
    width, height = screen_size(root)
    bar_top = tab_bar_top(root)
    content_bottom = bar_top if bar_top is not None else height
    for screen in root.iter("node"):
        if screen.get("scrollable") == "true" and screen.get("resource-id", "").startswith("screen-"):
            if any(child is node for child in screen.iter("node")):
                _, viewport_top, _, viewport_bottom = parse_bounds(screen)
                if top < viewport_top or bottom > viewport_bottom:
                    return None
    if left < 0 or right > width or top < 0 or bottom > content_bottom:
        return None
    return center(node)


def root_text(root: ET.Element) -> str:
    parts: list[str] = []
    for node in root.iter("node"):
        text = node.attrib.get("text", "")
        desc = node.attrib.get("content-desc", "")
        if text:
            parts.append(text)
        if desc and desc != text:
            parts.append(desc)
    return " ".join(parts)


def resource_id_matches(node: ET.Element, identifier: str) -> bool:
    resource_id = node.attrib.get("resource-id", "")
    if not resource_id:
        return False
    return (
        resource_id == identifier
        or resource_id.endswith(f":id/{identifier}")
        or resource_id.endswith(f"/{identifier}")
    )


def find_by_id(root: ET.Element, identifier: str) -> ET.Element | None:
    for node in root.iter("node"):
        if resource_id_matches(node, identifier):
            return node
    for node in root.iter("node"):
        if node.attrib.get("content-desc") == identifier:
            return node
    return None


def find_tab(root: ET.Element, tab_id: str, label: str) -> ET.Element:
    node = lookup_tab(root, tab_id, label)
    if node is None:
        raise AssertionError(f"tab {tab_id} ({label}) not found")
    return node


def lookup_tab(root: ET.Element, tab_id: str, label: str) -> ET.Element | None:
    node = find_by_id(root, f"tab-{tab_id}")
    if node is not None:
        return node
    return next((node for node in root.iter("node") if node.attrib.get("content-desc") == label), None)


def has_screen_title(root: ET.Element, tab_id: str, title: str) -> bool:
    if tab_id == "more":
        return find_by_id(root, "screen-title-more") is not None
    node = find_by_id(root, f"screen-title-{tab_id}")
    return node is not None and title in (node.attrib.get("text"), node.attrib.get("content-desc"))


def dump_ui(device: AdbDevice, path: Path) -> ET.Element:
    """The window's UI hierarchy. `uiautomator dump` fails while the app redraws live data (the mic
    card while packets stream); the dump server dumps a busy window too."""
    last_error = ""
    for _ in range(4):
        try:
            xml_bytes = device.dump_window()
            if b"<hierarchy" in xml_bytes:
                path.write_bytes(xml_bytes)
                return ET.fromstring(xml_bytes)
            last_error = f"no <hierarchy> in {xml_bytes[:200]!r}"
        except DumpError as error:
            last_error = str(error)
        print(f"UI dump retry: {last_error}", file=sys.stderr, flush=True)
        time.sleep(0.4)
    raise RuntimeError(f"UI dump failed: {last_error}")


def swipe_content(device: AdbDevice, root: ET.Element, reveal_lower: bool) -> None:
    width, height = screen_size(root)
    x = width // 2
    if reveal_lower:
        start_y, end_y = int(height * 0.72), int(height * 0.32)
    else:
        start_y, end_y = int(height * 0.32), int(height * 0.72)
    device.drag(x, start_y, end_y)


def wait_for_screen(
    device: AdbDevice,
    path: Path,
    condition,
    description: str,
) -> ET.Element:
    deadline = time.monotonic() + HANG_SECONDS
    last = None
    while time.monotonic() < deadline:
        last = dump_ui(device, path)
        if condition(last):
            return last
        time.sleep(0.35)
    raise AssertionError(f"timed out waiting for {description}")


def wait_for_text(
    device: AdbDevice,
    path: Path,
    substring: str,
    description: str,
    allow_scroll: bool = True,
) -> ET.Element:
    deadline = time.monotonic() + HANG_SECONDS
    scroll_stage = 0
    last_scroll = 0.0
    last: ET.Element | None = None
    while time.monotonic() < deadline:
        last = dump_ui(device, path)
        if substring in root_text(last):
            return last
        if allow_scroll and scroll_stage < 12 and time.monotonic() - last_scroll > 0.9:
            # Search below the viewport first, then above it: the text can sit on either side.
            swipe_content(device, last, reveal_lower=scroll_stage < 4)
            scroll_stage += 1
            last_scroll = time.monotonic()
        time.sleep(0.25)
    raise AssertionError(f"timed out waiting for {description}: {substring!r}")


def tap_id(
    device: AdbDevice,
    path: Path,
    identifier: str,
    allow_scroll: bool = True,
) -> ET.Element:
    deadline = time.monotonic() + HANG_SECONDS
    last_scroll = 0.0
    swiped = 0
    while time.monotonic() < deadline:
        last = dump_ui(device, path)
        node = find_by_id(last, identifier)
        if node is not None:
            position = visible_center(last, node)
            if position is not None:
                device.input("tap", str(position[0]), str(position[1]))
                time.sleep(0.25)
                return node
            if allow_scroll and time.monotonic() - last_scroll > 0.7:
                swipe_content(device, last, reveal_lower=lies_below(last, node))
                swiped += 1
                last_scroll = time.monotonic()
                continue
        elif allow_scroll and time.monotonic() - last_scroll > 0.7:
            # Alternate directions so an element above or below the viewport is reached.
            reveal_lower = swiped < 4
            swipe_content(device, last, reveal_lower=reveal_lower)
            swiped += 1
            last_scroll = time.monotonic()
            continue
        time.sleep(0.25)
    raise AssertionError(f"timed out waiting for tappable element {identifier}")


def page_nodes(root: ET.Element) -> dict[str, tuple[int, int]]:
    """Top and bottom of each identified node inside the scrolling page."""
    nodes: dict[str, tuple[int, int]] = {}
    for page in root.iter("node"):
        if page.attrib.get("scrollable") != "true":
            continue
        for node in page.iter("node"):
            identifier = node.attrib.get("resource-id", "")
            if not identifier and node.attrib.get("text"):
                identifier = "text:" + node.attrib["text"]
            if node is not page and identifier:
                _, top, _, bottom = parse_bounds(node)
                nodes[identifier] = (top, bottom)
    return nodes


def scrolled(before: ET.Element, after: ET.Element) -> bool:
    """Whether a swipe moved the page. A swipe moves it about 40% of the screen, while the mic
    card's live text reflows its neighbours by a line or so, so the page moved only when the
    typical shared node shifted by more than 5% of the screen."""
    old, new = page_nodes(before), page_nodes(after)
    shared = old.keys() & new.keys()
    if not shared:
        # A page with no identified nodes, or one replaced by the swipe.
        return ET.tostring(before) != ET.tostring(after)
    shifts = sorted(
        max(abs(old[key][0] - new[key][0]), abs(old[key][1] - new[key][1])) for key in shared
    )
    return shifts[len(shifts) // 2] > screen_size(after)[1] * 0.05


def scroll_id_into_view(
    device: AdbDevice,
    path: Path,
    identifier: str,
) -> ET.Element:
    """Searches down to the end of the page, then back up, until the element is visible."""
    deadline = time.monotonic() + HANG_SECONDS
    last_scroll = 0.0
    reveal_lower = True
    while time.monotonic() < deadline:
        root = dump_ui(device, path)
        node = find_by_id(root, identifier)
        if node is not None and visible_center(root, node) is not None:
            return node
        if time.monotonic() - last_scroll > 0.7:
            swipe_content(device, root, reveal_lower=reveal_lower)
            if not scrolled(root, dump_ui(device, path)):
                reveal_lower = not reveal_lower
            last_scroll = time.monotonic()
        time.sleep(0.2)
    raise AssertionError(f"timed out scrolling element into view: {identifier}")


def capture_step(device: AdbDevice, out_dir: Path, step_id: str, flow_lines: list[str]) -> None:
    root = dump_ui(device, out_dir / f"step-{step_id}.xml")
    assert root_text(root), f"step {step_id} UI tree is empty"
    screenshot = device.run("exec-out", "screencap", "-p").stdout
    if not screenshot.startswith(b"\x89PNG\r\n\x1a\n"):
        raise AssertionError(f"screenshot for step {step_id} is not a PNG")
    (out_dir / f"step-{step_id}.png").write_bytes(screenshot)
    flow_lines.append(f"[flow] step-{step_id}")
    print(f"[flow] step-{step_id}")


def tap_tab(device: AdbDevice, out_dir: Path, tab_id: str) -> None:
    navigate_tab(device, out_dir / f"{tab_id}.xml", tab_id)
    time.sleep(0.3)


def leave_task(device: AdbDevice, dump: Path, root: ET.Element) -> ET.Element:
    if find_by_id(root, "task-back") is None:
        return root
    tap_id(device, dump, "task-back", allow_scroll=False)
    return wait_for_screen(
        device, dump, lambda current: find_by_id(current, "task-back") is None,
        "task menu after Back",
    )


def navigate_tab(device: AdbDevice, dump: Path, tab_id: str) -> None:
    title, label = DESTINATIONS[tab_id]
    root = wait_for_screen(
        device, dump,
        lambda current: _has_tab(current, "more", "Gear tab"),
        "native tab bar",
    )
    root = leave_task(device, dump, root)
    def arrived(current: ET.Element) -> bool:
        if tab_id == "apps":
            return has_screen_title(current, tab_id, title) or any(
                node.attrib.get("resource-id", "").startswith("apps-section-tab-")
                for node in current.iter("node")
            )
        if has_screen_title(current, tab_id, title):
            return True
        target = lookup_tab(current, tab_id, label)
        return (
            tab_id != "more" and tab_id not in MORE_ROUTES
            and target is not None and target.attrib.get("selected") == "true"
        )

    if arrived(root):
        return

    if tab_id == "apps":
        apps = find_tab(root, "apps", "Library tab")
        if apps.attrib.get("selected") == "true":
            device.input("keyevent", "KEYCODE_BACK")
            wait_for_screen(device, dump, arrived, "Apps index after Back")
            return

    # Pop the More stack before changing destinations so reopening More starts at its menu.
    more = find_tab(root, "more", "Gear tab")
    more_menu = has_screen_title(root, "more", "Gear")
    on_detail = not more_menu and (
        more.attrib.get("selected") == "true"
        or any(find_by_id(root, f"screen-title-{route}") is not None for route in MORE_ROUTES)
    )
    if on_detail:
        device.input("keyevent", "KEYCODE_BACK")
        root = wait_for_screen(
            device, dump, lambda current: has_screen_title(current, "more", "Gear"),
            "More menu after Back",
        )
    if tab_id in MORE_ROUTES and not has_screen_title(root, "more", "Gear"):
        navigate_tab(device, dump, "more")
    elif tab_id == "more" and has_screen_title(root, "more", "Gear"):
        return

    if tab_id in MORE_ROUTES:
        scroll_id_into_view(device, dump, f"tab-{tab_id}")

    root = wait_for_screen(
        device, dump, lambda current: _has_tab(current, tab_id, label),
        f"navigation item {tab_id}",
    )
    node = find_tab(root, tab_id, label)
    left, top, right, bottom = parse_bounds(node)
    width, height = screen_size(root)
    assert 0 <= left < right <= width and 0 <= top < bottom <= height, f"Invalid bounds for {label}"
    assert node.attrib.get("enabled") != "false", f"{label} is disabled"
    x, y = center(node)
    device.input("tap", str(x), str(y))
    if tab_id == "apps":
        root = wait_for_screen(
            device, dump,
            lambda current: arrived(current) or find_tab(current, "apps", "Library tab").attrib.get("selected") == "true",
            "Library tab",
        )
        if not arrived(root):
            device.input("keyevent", "KEYCODE_BACK")
    wait_for_screen(
        device, dump, arrived,
        f"{title} screen",
    )


def run_vertical_flow(device: AdbDevice, out_dir: Path, flow_lines: list[str]) -> None:
    wait_for_screen(
        device,
        out_dir / "flow-devices.xml",
        lambda candidate: has_screen_title(candidate, "devices", "Devices"),
        "Devices screen",
    )
    tap_id(device, out_dir / "flow-tap.xml", "backend-card-toggle")
    devices_root = wait_for_text(device, out_dir / "flow-devices.xml", "Backend: renode", "Renode backend")
    devices_text = root_text(devices_root)
    assert "Backend: renode" in devices_text, "Devices screen must show Backend: renode"
    assert "Executes firmware: true" in devices_text, "Devices screen must show Executes firmware: true"

    tap_id(device, out_dir / "flow-tap.xml", "action-devices-start-scan")
    wait_for_text(device, out_dir / "flow-scan.xml", "Scan: scanning", "scanning state")
    wait_for_screen(
        device,
        out_dir / "flow-scan-device.xml",
        lambda candidate: find_by_id(candidate, "action-devices-connect-g2") is not None,
        "G2 right connect button after scan",
    )
    scan_root = dump_ui(device, out_dir / "flow-scan-device.xml")
    assert "device-card-g2_r" in root_text(scan_root) or find_by_id(scan_root, "device-card-g2_r") is not None
    assert find_by_id(scan_root, "device-card-g2_r") is not None, "G2 right device card missing"
    capture_step(device, out_dir, "scan", flow_lines)

    tap_id(device, out_dir / "flow-tap.xml", "action-devices-connect-g2")
    wait_for_text(device, out_dir / "flow-g2-auth.xml", "G2 right: ready", "G2 right ready")
    tap_tab(device, out_dir, "status")
    tap_id(device, out_dir / "flow-tap.xml", "g2-status-details-toggle")
    wait_for_text(device, out_dir / "flow-g2-auth-status.xml", "G2 auth: authenticated", "G2 auth authenticated")
    wait_for_text(device, out_dir / "flow-g2-auth-time.xml", "G2 time sync: synced", "G2 time sync synced")
    wait_for_text(device, out_dir / "flow-g2-auth-settings.xml", "Brightness: 50", "G2 initial brightness report")
    capture_step(device, out_dir, "g2-auth", flow_lines)

    tap_tab(device, out_dir, "devices")
    tap_id(device, out_dir / "flow-tap.xml", "action-devices-connect-g2-left")
    wait_for_text(device, out_dir / "flow-g2-left.xml", "G2 left: ready", "G2 left ready")
    tap_tab(device, out_dir, "status")
    wait_for_text(device, out_dir / "flow-g2-left-status.xml", "G2 left: ready", "G2 left status")
    capture_step(device, out_dir, "g2-left", flow_lines)

    tap_tab(device, out_dir, "devices")
    tap_id(device, out_dir / "flow-tap.xml", "action-devices-connect-ring")
    wait_for_text(device, out_dir / "flow-r1.xml", "Ring R1: ready", "Ring R1 ready")
    tap_tab(device, out_dir, "status")
    tap_id(device, out_dir / "flow-tap.xml", "g2-status-details-toggle")
    tap_id(device, out_dir / "flow-tap.xml", "r1-status-details-toggle")
    tap_id(device, out_dir / "flow-tap.xml", "log-card-toggle")
    wait_for_text(device, out_dir / "flow-r1-pair.xml", "R1 pair: paired", "R1 pair paired")
    wait_for_text(device, out_dir / "flow-r1-time.xml", "R1 time sync: synced", "R1 time sync synced")
    wait_for_text(device, out_dir / "flow-r1-bond.xml", "R1 OS bond:", "R1 OS bond state")
    wait_for_text(device, out_dir / "flow-r1-binding.xml", "R1 to G2 binding: available", "R1 modeled binding available")
    scroll_id_into_view(device, out_dir / "flow-r1-scroll.xml", "state-r1-pair")
    capture_step(device, out_dir, "r1-paired", flow_lines)

    tap_id(device, out_dir / "flow-tap.xml", "action-dashboard-g2-send-time-sync")
    wait_for_text(device, out_dir / "flow-g2-time.xml", "G2_TIME_SYNC_RX", "G2 time sync log")
    wait_for_text(device, out_dir / "flow-g2-time-state.xml", "G2 time sync: synced", "G2 time sync state")
    scroll_id_into_view(device, out_dir / "flow-g2-time-scroll.xml", "state-g2-settings")
    capture_step(device, out_dir, "g2-time", flow_lines)

    tap_id(device, out_dir / "flow-tap.xml", "g2-brightness")
    wait_for_text(device, out_dir / "flow-g2-brightness.xml", "Brightness: 80", "G2 brightness 80")
    tap_id(device, out_dir / "flow-tap.xml", "g2-silent")
    wait_for_text(device, out_dir / "flow-g2-silent.xml", "Silent: on", "G2 silent on")
    tap_id(device, out_dir / "flow-tap.xml", "g2-wear")
    # A freshly booted lens reports no wear switch, so the first tap turns it on.
    wait_for_text(device, out_dir / "flow-g2-wear-on.xml", "Wear: on", "G2 wear on")
    tap_id(device, out_dir / "flow-tap.xml", "g2-wear")
    wait_for_text(device, out_dir / "flow-g2-wear.xml", "Wear: off", "G2 wear off")
    wait_for_text(device, out_dir / "flow-g2-ack.xml", "G2_SETTING_INFO_RX", "G2 setting echo log")
    scroll_id_into_view(device, out_dir / "flow-g2-settings-scroll.xml", "state-g2-settings")
    capture_step(device, out_dir, "g2-settings", flow_lines)

    tap_id(device, out_dir / "flow-tap.xml", "r1-time-sync")
    wait_for_text(device, out_dir / "flow-r1-sync-state.xml", "R1 time sync: synced", "R1 time sync state")
    wait_for_text(device, out_dir / "flow-r1-sync-log.xml", "Last log: R1_", "R1 time sync log")
    scroll_id_into_view(device, out_dir / "flow-r1-sync-scroll.xml", "state-r1-time")
    capture_step(device, out_dir, "r1-sync", flow_lines)

    wait_for_text(device, out_dir / "flow-error.xml", "Error state: none", "no error state")


def main() -> int:
    app_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apk",
        default=os.environ.get("APK_PATH", str(app_root / "android/app/build/outputs/apk/release/app-release.apk")),
    )
    parser.add_argument(
        "--evidence-dir",
        default=os.environ.get("EVIDENCE_DIR", str(app_root / "artifacts/android/device")),
    )
    parser.add_argument("--serial", default=os.environ.get("ANDROID_SERIAL", "emulator-5554"))
    args = parser.parse_args()

    apk_path = Path(args.apk).resolve()
    out_dir = Path(args.evidence_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    if not apk_path.is_file():
        raise SystemExit(f"APK not found: {apk_path}")

    plant_failure = os.environ.get("PLANT_FAILURE") == "1"
    device = AdbDevice(resolve_adb(), args.serial)
    device.close_at_exit()

    install = device.text("install", "-r", str(apk_path))
    if "Success" not in install:
        raise SystemExit(f"adb install did not report Success: {install}")
    print(f"installed {apk_path.name} on {args.serial}")

    device.text("shell", "am", "force-stop", PACKAGE)
    launch = device.text("shell", "am", "start", "-W", "-n", ACTIVITY)
    if "Error" in launch:
        raise SystemExit(f"launch failed: {launch}")
    print(f"launched {ACTIVITY}")

    flow_lines: list[str] = []
    tap_tab(device, out_dir, "devices")
    run_vertical_flow(device, out_dir, flow_lines)

    tap_tab(device, out_dir, "more")
    more_screenshot = device.run("exec-out", "screencap", "-p").stdout
    assert more_screenshot.startswith(b"\x89PNG\r\n\x1a\n"), "More screenshot is not a PNG"
    (out_dir / "more.png").write_bytes(more_screenshot)

    visited: list[dict[str, str]] = []
    for tab_id, title, label in TABS:
        tap_tab(device, out_dir, tab_id)
        screen = dump_ui(device, out_dir / f"{tab_id}.xml")
        if not has_screen_title(screen, tab_id, title):
            scroll_id_into_view(device, out_dir / f"{tab_id}.xml", f"screen-title-{tab_id}")
            screen = dump_ui(device, out_dir / f"{tab_id}.xml")
        assert has_screen_title(screen, tab_id, title), f"{title} screen title missing after settle"
        task = {"tools": "tools-notifications-card", "settings": "settings-brightness"}.get(tab_id)
        if task:
            dump = out_dir / f"{tab_id}-task.xml"
            tap_id(device, dump, f"{task}-toggle")
            task_screen = wait_for_screen(
                device, dump, lambda current: find_by_id(current, task) is not None, f"{task} task page",
            )
            leave_task(device, dump, task_screen)
            wait_for_screen(
                device, dump, lambda current: has_screen_title(current, tab_id, title), f"{title} menu after Back",
            )
        if tab_id not in MORE_ROUTES:
            find_tab(screen, tab_id, label)
        screenshot = device.run("exec-out", "screencap", "-p").stdout
        if not screenshot.startswith(b"\x89PNG\r\n\x1a\n"):
            raise AssertionError(f"screenshot for {tab_id} is not a PNG")
        (out_dir / f"{tab_id}.png").write_bytes(screenshot)
        visited.append({"id": tab_id, "title": title, "label": label})
        print(f"visited {tab_id} ({title})")

    info_root = dump_ui(device, out_dir / "info.xml")
    combined_text = root_text(info_root)
    assert FIRMWARE_PHRASE in combined_text, "Info screen must say firmware is not bundled"
    assert PINNED_PHRASE in combined_text, "Info screen must mention official pinned URLs"

    pid = device.text("shell", "pidof", PACKAGE, check=False).strip().split()
    log_args = ["logcat", "-d", "-t", "1200", "-v", "threadtime"]
    if pid:
        log_args.append(f"--pid={pid[0]}")
    device_log = device.run(*log_args, check=False).stdout
    (out_dir / "device.log").write_bytes(device_log)

    (out_dir / "flow.log").write_text("\n".join(flow_lines) + "\n", encoding="utf-8")
    summary = {
        "package": PACKAGE,
        "serial": args.serial,
        "apk": str(apk_path),
        "tabs": visited,
        "firmwareNoteFound": True,
        "steps": [{"id": step} for step in FLOW_STEPS],
        "assertions": {
            "backend": "renode",
            "executesFirmware": True,
            "g2Auth": "authenticated",
            "g2Left": "ready",
            "r1Pair": "paired",
            "r1TimeSync": "synced",
            "g2Settings": {"brightness": 80, "silentMode": True, "wearDetection": False},
            "errorState": "none",
        },
        "plantFailure": plant_failure,
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if plant_failure:
        assert "planted-failure-sentinel" in combined_text, (
            "PLANT_FAILURE control: expected planted sentinel absent from the live UI"
        )

    print(f"PASS: visited {len(visited)} tabs on {args.serial}")
    return 0


def _has_tab(root: ET.Element, tab_id: str, label: str) -> bool:
    return lookup_tab(root, tab_id, label) is not None


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as error:
        print(f"FAIL: {error}", file=sys.stderr)
        sys.exit(1)
