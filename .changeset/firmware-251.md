---
"@hyperlapse122/odd-realities-protocol": minor
---

Pin G2 OTA validation to 2.5.1.12 and R1 DFU to 2.5.1.0007. Pass `'2.5.0.14'` to `EvenOta.assertPinned` for archived G2 captures and use `R1DfuProto.PREVIOUS` for R1 2.5.0.0005. Dual-lens OTA capture validation accepts either pinned G2 release.

Expose R1 init packet validation. Read the signature algorithm separately from boot validation and check the application digest.
