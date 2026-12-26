"""Choose the seeded image from the Android photo or document picker."""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android"))
from matrix_driver import AdbDevice, center, dump_ui, pick_photo, picker_node, resolve_adb


def select(device, dump):
    deadline = time.monotonic() + 45
    previous = None
    selected = False
    while time.monotonic() < deadline:
        root = dump_ui(device, dump)
        if picker_node(root, lambda _: True) is not None:
            return pick_photo(device, dump)
        docs = [n for n in root.iter("node") if n.get("package", "").endswith("documentsui")]
        if selected and not docs:
            return
        for node in docs:
            text = node.get("text") or node.get("content-desc", "")
            if not selected and "gallery-pick" in text:
                bounds = node.get("bounds")
                if bounds and previous == bounds:
                    device.input("tap", *map(str, center(node)))
                    selected = True
                previous = bounds
                break
        time.sleep(0.2)
    raise RuntimeError("Could not select the gallery fixture")


device = AdbDevice(resolve_adb(), sys.argv[1])
device.close_at_exit()
select(device, Path(sys.argv[2]) / "picker.xml")
