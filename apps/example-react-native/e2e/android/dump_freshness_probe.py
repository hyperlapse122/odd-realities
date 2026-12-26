#!/usr/bin/env python3
"""Checks that a UI dump taken right after a tap shows what the tap did.

Launches the installed app and taps between two tabs. Each tap follows more than a second of
quiet, and the dump is requested as soon as `input tap` returns, which is when a dump that only
waits for a second of quiet since the last accessibility event can return the screen from before
the tap. Exits 1 when any dump shows the old screen.

Usage: python3 dump_freshness_probe.py --serial <adb serial> [--trials 20]
"""

import argparse
import sys
import tempfile
import time
from pathlib import Path

from smoke import ACTIVITY, DESTINATIONS, AdbDevice, center, dump_ui, find_tab, lookup_tab, has_screen_title, resolve_adb, wait_for_screen


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--trials", type=int, default=20)
    args = parser.parse_args()
    device = AdbDevice(resolve_adb(), args.serial)
    device.close_at_exit()
    device.text("shell", "am", "start", "-W", "-n", ACTIVITY)
    dump = Path(tempfile.mkdtemp()) / "window.xml"
    stale = 0
    for trial in range(args.trials):
        tab_id = ("ai", "devices")[trial % 2]
        title, label = DESTINATIONS[tab_id]
        root = wait_for_screen(device, dump, lambda root: lookup_tab(root, tab_id, label) is not None, f"tab {tab_id}")
        x, y = center(find_tab(root, tab_id, label))
        time.sleep(1.5)
        device.input("tap", str(x), str(y))
        if not has_screen_title(dump_ui(device, dump), tab_id, title):
            stale += 1
            print(f"trial {trial}: the dump after the tap on {tab_id} shows the screen from before it")
        wait_for_screen(device, dump, lambda root: has_screen_title(root, tab_id, title), f"{title} screen")
    print(f"{stale} stale dumps of {args.trials}")
    return 1 if stale else 0


if __name__ == "__main__":
    sys.exit(main())
