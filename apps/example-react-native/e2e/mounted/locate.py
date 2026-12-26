"""Read the Android accessibility bounds of a rendered React Native action."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android"))
from matrix_driver import AdbDevice, resolve_adb, settled, visible_center

device = AdbDevice(resolve_adb(), sys.argv[1])
device.close_at_exit()
root, node = settled(device, Path(sys.argv[2]), sys.argv[3])
point = visible_center(root, node)
if point is None or node.get("enabled") == "false":
    raise RuntimeError("Control unavailable for touch")
print(json.dumps(point))
