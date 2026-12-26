#!/usr/bin/env python3
"""Android driver of scripts/action-matrix.mjs.

Launches the installed Release app, then pulls one UI command at a time from the host
(GET /next) and answers each on POST /result until the host sends `done`. The host owns the
bridge and every assertion; this driver only taps, types and reads through UIAutomator dumps.
"""

import argparse
import json
import re
import sys
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from xml.etree import ElementTree as ET

from smoke import (
    ACTIVITY,
    DESTINATIONS,
    HANG_SECONDS,
    PACKAGE,
    AdbDevice,
    center,
    dump_ui,
    find_by_id,
    leave_task,
    lies_below,
    navigate_tab,
    parse_bounds,
    resolve_adb,
    screen_size,
    scrolled,
    swipe_content,
    tab_bar_top,
    visible_center,
    wait_for_screen,
)

MAX_SWIPES_PER_DIRECTION = 12


class DriverError(Exception):
    pass


def node_text(node: ET.Element) -> str:
    """What a screen reader gets for the node and its descendants, in tree order: each node's
    content description (an accessibilityLabel), else its text."""
    parts: list[str] = []
    for candidate in node.iter("node"):
        value = candidate.attrib.get("content-desc") or candidate.attrib.get("text", "")
        if value:
            parts.append(value)
    return " ".join(parts)


def contained_text(root: ET.Element, node: ET.Element) -> list[str]:
    """The text of the nodes inside the node's bounds. Card nodes (apps-section-*) dump with no
    descendants, their rows appearing elsewhere in the tree, so tree order alone misses them."""
    left, top, right, bottom = parse_bounds(node)
    parts: list[str] = []
    for candidate in root.iter("node"):
        c_left, c_top, c_right, c_bottom = parse_bounds(candidate)
        inside = left <= c_left and top <= c_top and c_right <= right and c_bottom <= bottom
        value = candidate.attrib.get("content-desc") or candidate.attrib.get("text", "")
        if inside and candidate is not node and value:
            parts.append(value)
    return parts


def scroll_bounds(root: ET.Element) -> tuple[int, int]:
    """Top and bottom of the visible content: the scroll view, and the tab bar below it."""
    top = 0
    for node in root.iter("node"):
        if node.attrib.get("class", "").endswith("ScrollView"):
            top = max(top, parse_bounds(node)[1])
    bar_top = tab_bar_top(root)
    return top, bar_top if bar_top is not None else screen_size(root)[1]


def card_text(device: AdbDevice, dump: Path, root: ET.Element, identifier: str) -> str:
    """A UI dump holds only on-screen nodes, so a card cut off by the scroll edges is read in
    pieces: up to its top, then down to its bottom."""
    parts: list[str] = []

    def collect(current: ET.Element) -> ET.Element | None:
        node = find_by_id(current, identifier)
        if node is not None:
            parts.extend(value for value in contained_text(current, node) if value not in parts)
        return node

    node = collect(root)
    for reveal_lower in (False, True):
        for _ in range(MAX_SWIPES_PER_DIRECTION * 2):
            if node is None:
                break
            _, top, _, bottom = parse_bounds(node)
            content_top, content_bottom = scroll_bounds(root)
            clipped = bottom >= content_bottom - 2 if reveal_lower else top <= content_top + 2
            if not clipped:
                break
            previous = root
            swipe_content(device, root, reveal_lower=reveal_lower)
            root = dump_ui(device, dump)
            node = collect(root)
            if not scrolled(previous, root):
                break
    return " ".join(parts)


def reveal(device: AdbDevice, dump: Path, identifier: str) -> tuple[ET.Element, ET.Element]:
    """Scrolls toward the element until it is fully visible above the tab bar. While the element is
    off screen, search both ways. The AI exit button is above the streaming mic controls."""
    reveal_lower = identifier != "action-ai-g2-even-ai-exit"
    turns = 0
    root = dump_ui(device, dump)
    for _ in range(MAX_SWIPES_PER_DIRECTION * 6):
        node = find_by_id(root, identifier)
        if node is not None and visible_center(root, node) is not None:
            return root, node
        previous = root
        direction = lies_below(root, node) if node is not None else reveal_lower
        swipe_content(device, root, reveal_lower=direction)
        root = dump_ui(device, dump)
        if node is None and not scrolled(previous, root):
            turns += 1
            if turns > 1:
                break
            reveal_lower = not reveal_lower
    raise DriverError(f"{identifier} never became visible")


def settled(device: AdbDevice, dump: Path, identifier: str) -> tuple[ET.Element, ET.Element]:
    """Reveals the element and waits until two dumps agree on its bounds. While the app streams
    (the mic card redraws as packets arrive) a dump does not wait for a scroll fling to stop, so a
    tap on the first dump's coordinates can land on a neighbouring button."""
    root, node = reveal(device, dump, identifier)
    for _ in range(MAX_SWIPES_PER_DIRECTION):
        time.sleep(0.3)
        again = dump_ui(device, dump)
        moved = find_by_id(again, identifier)
        if moved is not None and moved.attrib.get("bounds") == node.attrib.get("bounds"):
            return again, moved
        if moved is None or visible_center(again, moved) is None:
            root, node = reveal(device, dump, identifier)
        else:
            root, node = again, moved
    raise DriverError(f"{identifier} kept moving")


def tap(device: AdbDevice, dump: Path, identifier: str) -> None:
    root, node = settled(device, dump, identifier)
    if node.attrib.get("enabled") == "false":
        raise DriverError(f"{identifier} is disabled")
    x, y = visible_center(root, node)  # type: ignore[misc]
    device.input("tap", str(x), str(y))


def keyboard_shows(device: AdbDevice) -> bool:
    """Whether Android shows its soft keyboard for a focused input: always, unless a hardware
    keyboard replaces it."""
    if "-qwerty-" not in device.text("shell", "am", "get-config"):
        return True
    state = device.text("shell", "dumpsys", "input_method")
    return re.search(r"mShowImeWithHardKeyboard=(1|true)", state) is not None


def wait_for_keyboard(device: AdbDevice, shown: bool) -> None:
    deadline = time.monotonic() + HANG_SECONDS
    while True:
        # Android can print the state once per display; the keyboard is up if any line says so.
        values = set(re.findall(r"mInputShown=(true|false)", device.text("shell", "dumpsys", "input_method")))
        if values and ("true" in values) == shown:
            return
        if time.monotonic() > deadline:
            raise DriverError(f"the keyboard never {'opened' if shown else 'closed'}")
        time.sleep(0.1)


def input_text(root: ET.Element, identifier: str) -> str | None:
    node = find_by_id(root, identifier)
    if node is None:
        return None
    for candidate in node.iter("node"):
        if candidate.attrib.get("class") == "android.widget.EditText":
            return candidate.attrib.get("text", "")
    return node.attrib.get("text", "")


def type_text(device: AdbDevice, dump: Path, identifier: str, text: str) -> None:
    keyboard = keyboard_shows(device)
    tap(device, dump, identifier)
    if keyboard:
        wait_for_keyboard(device, True)
    root = dump_ui(device, dump)
    current = input_text(root, identifier)
    if current:
        device.input("keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A")
        device.input("keyevent", "KEYCODE_DEL")
        wait_for_screen(
            device, dump,
            lambda screen: input_text(screen, identifier) == "",
            f"{identifier} to clear",
        )
    if not all(char.isalnum() or char in " -_.,:" for char in text):
        raise DriverError(f"type {identifier}: input text cannot carry {text!r} through the shell")
    device.input("text", text.replace(" ", "%s"))
    # A keyboard left open takes the next taps on the tab bar. With none shown, BACK would leave
    # the page instead.
    windows = device.text("shell", "dumpsys", "window", "displays")
    if re.search(r"\b(?:mType|type)=ime\b[^\n]*\b(?:mVisible|visible)=true\b", windows):
        device.input("keyevent", "KEYCODE_BACK")
        wait_for_keyboard(device, False)
    wait_for_screen(
        device, dump,
        lambda screen: input_text(screen, identifier) == text,
        f"{identifier} to show typed text",
    )


def find_on_page(
    device: AdbDevice, dump: Path, root: ET.Element, identifier: str
) -> tuple[ET.Element, ET.Element | None]:
    """A dump omits off-screen nodes, so an element is absent only when no part of the page holds
    it: scroll to each end of the page, stopping where a swipe no longer moves the page."""
    for reveal_lower in (False, True):
        for _ in range(MAX_SWIPES_PER_DIRECTION * 2):
            before = root
            swipe_content(device, root, reveal_lower=reveal_lower)
            root = dump_ui(device, dump)
            node = find_by_id(root, identifier)
            if node is not None:
                return root, node
            if not scrolled(before, root):
                break
    return root, None


def read(device: AdbDevice, dump: Path, identifier: str) -> dict:
    root = dump_ui(device, dump)
    node = find_by_id(root, identifier)
    if node is None and identifier == "apps-dashboard-op":
        node = find_by_id(root, "apps-dashboard-op-detail")
    if node is None:
        root, node = find_on_page(device, dump, root, identifier)
        if node is None:
            return {"text": None}
    enabled = node.attrib.get("enabled") != "false"
    text = node_text(node)
    if text:
        return {"text": text, "enabled": enabled}
    return {"text": card_text(device, dump, root, identifier), "enabled": enabled}


PHOTO_PICKER_PACKAGE = "com.google.android.photopicker"


def picker_node(root: ET.Element, matches) -> ET.Element | None:
    for node in root.iter("node"):
        if node.attrib.get("package") == PHOTO_PICKER_PACKAGE and matches(node):
            return node
    return None


def is_photo(node: ET.Element) -> bool:
    # Not "Photo": the picker's "Photos" tab starts with it too.
    return node.attrib.get("content-desc", "").startswith("Photo taken")


def pick_photo(device: AdbDevice, dump: Path) -> None:
    """Picks the newest photo in the system photo picker, then confirms it, and returns once the
    picker closes. The grid lists the newest photo first; its labels are English on the test
    emulator. The picker slides up as a sheet, so the photo is tapped only once two dumps agree on
    where it is, and not again while the picker shows the first tap's selection."""
    deadline = time.monotonic() + HANG_SECONDS
    opened = False
    last_bounds = None
    tapped_at = float("-inf")
    while time.monotonic() < deadline:
        root = dump_ui(device, dump)
        if picker_node(root, lambda node: True) is None:
            if opened:
                return
            time.sleep(0.5)
            continue
        opened = True
        # Recent pickers keep a single pick selected until Done; older ones return at once.
        done = picker_node(
            root,
            lambda node: node.attrib.get("text") == "Done" and node.attrib.get("enabled") == "true",
        )
        photo = picker_node(root, is_photo)
        bounds = None if photo is None else photo.attrib.get("bounds")
        if done is not None:
            device.input("tap", *map(str, center(done)))
        elif photo is not None and bounds == last_bounds and time.monotonic() - tapped_at > 15.0:
            device.input("tap", *map(str, center(photo)))
            tapped_at = time.monotonic()
        last_bounds = bounds
        time.sleep(0.5)
    if opened:
        # Close the picker so the next entry starts on the app.
        device.input("keyevent", "KEYCODE_BACK")
    raise DriverError("the photo picker did not return a photo")


DETAIL_SECTIONS = {
    "action-dashboard-disconnect-g2": "g2-status-details",
    "action-dashboard-g2-retry-auth": "g2-status-details",
    "action-dashboard-g2-send-time-sync": "g2-status-details",
    "state-g2-auth": "g2-status-details",
    "state-g2-time": "g2-status-details",
    "action-dashboard-disconnect-ring": "r1-status-details",
    "action-devices-cancel-offline-pairing": "offline-pairing-card",
    "action-devices-start-offline-pairing": "offline-pairing-card",
    "offline-pairing-status": "offline-pairing-card",
    "action-settings-g2-set-auto-brightness": "settings-brightness",
    "action-settings-g2-set-brightness": "settings-brightness",
    "settings-brightness-input": "settings-brightness",
    "action-settings-g2-set-silent-mode": "settings-wear",
    "action-settings-g2-set-wear-detection": "settings-wear",
    "action-settings-g2-set-head-up": "settings-head",
    "action-settings-g2-set-head-up-calibration": "settings-head",
    "action-settings-g2-set-app-page": "settings-display",
    "action-settings-g2-set-x-coordinate": "settings-display",
    "action-settings-g2-set-y-coordinate": "settings-display",
    "settings-app-page-input": "settings-display",
    "settings-x-input": "settings-display",
    "settings-y-input": "settings-display",
    "action-settings-g2-set-dominant-hand": "settings-button",
    "action-settings-g2-set-shortcut-glasses": "settings-button",
    "action-settings-g2-set-shortcut-ring": "settings-button",
    "action-settings-g2-set-universe": "settings-units",
    "settings-unit-field": "settings-units",
    "action-settings-g2-quick-restart": "settings-advanced",
    "action-settings-g2-restore-factory": "settings-advanced",
    "action-settings-g2-send-ring-info": "settings-advanced",
    "action-settings-g2-unpair-glasses": "settings-advanced",
    "action-settings-ring-unpair": "settings-advanced",
    "action-tools-send-sample-notification": "tools-notifications-card",
    "tools-notif-app": "tools-notifications-card",
    "tools-notif-title": "tools-notifications-card",
    "tools-notif-message": "tools-notifications-card",
    "tools-quick-notif-delivery": "tools-notifications-card",
    "tools-quick-notif-kakao": "tools-notifications-card",
    "tools-quick-notif-calendar": "tools-notifications-card",
    "tools-quick-notif-weather": "tools-notifications-card",
    "action-tools-is-notification-listener-enabled": "tools-notification-settings-card",
    "action-tools-update-notification-prefs": "tools-notification-settings-card",
    "action-tools-g2-reset-whitelist-apps": "tools-whitelist-card",
    "action-tools-g2-whitelist-apps": "tools-whitelist-card",
    "action-tools-clear-recent-notifications": "tools-recent-notifications-card",
    "action-tools-dismiss-notification": "tools-recent-notifications-card",
    "tools-recent-notifications-card": "tools-recent-notifications-card",
    "action-tools-mock-translate": "tools-translate-card",
    "tools-translation-result": "tools-translate-card",
    "action-tools-mock-add-note": "tools-notes-card",
    "action-tools-mock-delete-note": "tools-notes-card",
    "action-tools-mock-show-note": "tools-notes-card",
    "tools-note-body": "tools-notes-card",
    "action-tools-mock-add-quick-item": "tools-quicklist-card",
    "action-tools-mock-show-quicklist": "tools-quicklist-card",
    "action-tools-mock-toggle-quick-item": "tools-quicklist-card",
    "tools-quick-input": "tools-quicklist-card",
    "action-tools-mock-refresh-briefing": "tools-briefing-card",
    "action-tools-mock-show-briefing": "tools-briefing-card",
    "tools-weather-summary": "tools-briefing-card",
    "action-tools-send-text-to-glasses": "tools-send-text-card",
    "action-tools-start-ble-bridge": "tools-bridge-card",
    "action-tools-stop-ble-bridge": "tools-bridge-card",
    "tools-bridge-state": "tools-bridge-card",
    "action-tools-g2-unpair-ring": "tools-pairing-card",
    "ai-session-card": "ai-session-settings",
    "action-ai-g2-even-ai-send-event": "ai-session-settings",
    "action-ai-g2-even-ai-set-voice-wake": "ai-session-settings",
    "action-ai-g2-even-ai-home": "ai-agents-card",
    "action-ai-g2-even-ai-select-agent": "ai-agents-card",
    "action-ai-g2-even-ai-send-agent-menu": "ai-agents-card",
    "ai-current-agent": "ai-agents-card",
    "action-ai-g2-even-ai-send-demo-skill": "ai-skill-card",
    "action-ai-g2-even-ai-confirm-skill": "ai-skill-card",
    "action-ai-g2-even-ai-cancel-skill": "ai-skill-card",
    "action-ai-g2-even-ai-skill-timeout": "ai-skill-card",
    "action-ai-g2-even-ai-suggestion-confirm": "ai-skill-card",
    "ai-skill-card": "ai-skill-card",
    "ai-skill-selected": "ai-skill-card",
    "action-ai-g2-even-ai-request-history": "ai-history-card",
    "action-ai-g2-even-ai-serve-local-history": "ai-history-card",
    "ai-history-status": "ai-history-card",
    "action-ai-g2-audio-start": "ai-mic-card",
    "action-ai-g2-audio-stop": "ai-mic-card",
    "action-ai-g2-reset-mic-pcm": "ai-mic-card",
    "ai-mic-card": "ai-mic-card",
    "ai-mic-disabled-reason": "ai-mic-card",
}


@dataclass
class TaskNavigation:
    section: str | None = None


def execute(device: AdbDevice, out_dir: Path, command: dict, task: TaskNavigation) -> dict:
    op = command["op"]
    target = command.get("target") or ""
    dump = out_dir / "window.xml"
    if op == "tap" and target.startswith("picker-option:"):
        label = target.removeprefix("picker-option:")

        def option(screen: ET.Element) -> ET.Element | None:
            for node in screen.iter("node"):
                if node.attrib.get("text") == label:
                    left, top, right, bottom = parse_bounds(node)
                    if right > left and bottom > top:
                        return node
            return None

        root = wait_for_screen(
            device, dump, lambda screen: tab_bar_top(screen) is None and (
                option(screen) is not None or any(n.get("scrollable") == "true" for n in screen.iter("node"))
            ), f"picker for {label}",
        )
        item = option(root)
        for _ in range(MAX_SWIPES_PER_DIRECTION):
            if item is not None:
                break
            menu = next((n for n in root.iter("node") if n.get("scrollable") == "true"), None)
            if menu is None:
                break
            left, top, right, bottom = parse_bounds(menu)
            x = (left + right) // 2
            inset = (bottom - top) // 4
            device.drag(x, bottom - inset, top + inset)
            after = dump_ui(device, dump)
            item = option(after)
            if not scrolled(root, after):
                break
            root = after
        if item is None:
            device.input("keyevent", "KEYCODE_BACK")
            raise DriverError(f"missing picker option {label}")
        x, y = center(item)
        device.input("tap", str(x), str(y))
        return {}
    if op == "tap" and target.startswith("apps-section-tab-"):
        navigate_tab(device, dump, "apps")
        task.section = None
    if op in ("tap", "type", "read") and target in DETAIL_SECTIONS:
        section = DETAIL_SECTIONS[target]
        toggle = f"{section}-toggle"
        if section.startswith(("tools-", "settings-")):
            root = dump_ui(device, dump)
            if task.section != section or find_by_id(root, "task-back") is None:
                leave_task(device, dump, root)
                task.section = None
                tap(device, dump, toggle)
                wait_for_screen(
                    device, dump, lambda current: find_by_id(current, "task-back") is not None,
                    f"{section} task page",
                )
                task.section = section
        else:
            root, node = settled(device, dump, toggle)
            text = " ".join([node_text(node), *contained_text(root, node)])
            if "Show" in text.split() or text.startswith("Expand "):
                x, y = visible_center(root, node)  # type: ignore[misc]
                device.input("tap", str(x), str(y))
    if op == "tap":
        tab = target.removeprefix("tab-")
        if tab != target and tab in DESTINATIONS:
            if task.section and task.section.startswith(f"{tab}-"):
                root = dump_ui(device, dump)
                if find_by_id(root, "task-back") is not None:
                    return {}
            navigate_tab(device, dump, tab)
            task.section = None
            return {}
        tap(device, dump, target)
        return {}
    if op == "type":
        type_text(device, dump, target, command.get("text") or "")
        return {}
    if op == "read":
        return read(device, dump, target)
    if op == "pickPhoto":
        pick_photo(device, dump)
        return {}
    if op == "screenshot":
        png = device.run("exec-out", "screencap", "-p").stdout
        (out_dir / f"{target}.png").write_bytes(png)
        root = dump_ui(device, out_dir / f"{target}.xml")
        # Another app or a system dialog on top would pass as a picture of this app.
        if not any(node.attrib.get("package") == PACKAGE for node in root.iter()):
            raise DriverError("the app is not on screen")
        return {}
    raise DriverError(f"unknown op {op}")


def http(url: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method="GET" if body is None else "POST")
    # The host answers when it has a command, however long an action takes on a busy computer.
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--driver-url", required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--evidence-dir", required=True)
    args = parser.parse_args()
    out_dir = Path(args.evidence_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    device = AdbDevice(resolve_adb(), args.serial)
    device.close_at_exit()

    device.text("shell", "am", "start", "-W", "-n", ACTIVITY)
    navigate_tab(device, out_dir / "launch.xml", "devices")
    task = TaskNavigation()
    while True:
        command = http(f"{args.driver_url}/next")
        if command["op"] == "done":
            http(f"{args.driver_url}/result", {"seq": command["seq"], "ok": True})
            return 0
        try:
            answer = {"seq": command["seq"], "ok": True, **execute(device, out_dir, command, task)}
        except (DriverError, AssertionError, RuntimeError) as error:
            answer = {"seq": command["seq"], "ok": False, "error": str(error)}
        http(f"{args.driver_url}/result", answer)


if __name__ == "__main__":
    sys.exit(main())
