---
"@hyperlapse122/odd-realities-react-native": patch
---

Prevent overlapping scans from replacing the active BLE listener. Restarting after cancellation waits for cleanup, and disposal stops the scan once.
