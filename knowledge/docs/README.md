# Documentation map

This documentation records protocol research and implementation evidence for the unofficial React Native SDK for Even Realities G2 and R1. Observations are version-specific and should not be treated as a manufacturer specification.

| Directory | Contents | Starting point |
|---|---|---|
| `protocols/` | G2/R1 wire protocol, R1 health layout, GoMore, firmware/OTA, ADB bridge | [protocols/communication.md](protocols/communication.md), [protocols/r1-health.md](protocols/r1-health.md) |
| `firmware/` | Execution structure, boot, memory, peripherals, handlers, and verification checkpoints of the original G2/R1 firmware | [firmware/README.md](firmware/README.md) |
| `implementation/` | Structure, flows, state, and UI for rebuilding the app without the example | [implementation/rebuild-guide.md](implementation/rebuild-guide.md) |
| `analysis/` | Tool usage, schema extraction, R1 firmware decompilation, G2 Hey Even invocation and accuracy research, evidence/confidence | [analysis/methodology.md](analysis/methodology.md), [analysis/hey-even-wake-word.md](analysis/hey-even-wake-word.md) |
| `operations/` | Next-version update procedure, testing and hardware validation | [operations/next-version-playbook.md](operations/next-version-playbook.md) |
| `reference/` | Open questions, cloud API catalog/OpenAPI, external repositories, field notes | [reference/cloud-api.md](reference/cloud-api.md), ../specs/app/cloud-api.openapi.json (external research input), [reference/open-questions.md](reference/open-questions.md) |
| `history/` | Early analysis notes and G1 legacy knowledge (historical record) | [history/protocol-notes-2026-12-15.md](history/protocol-notes-2026-12-15.md) |

Documentation priorities:

1. `protocols/` and `knowledge/specs/` are the baseline for the wire protocol. `firmware/` is the baseline for firmware internal addresses, handlers, and storage. When a discrepancy with the app documentation is confirmed, record both sides.
2. `implementation/` explains how to carry that knowledge into the app.
3. The early notes in `history/` are records from their time, and points that differ from the current baseline are marked with a banner. The current implementation baseline is `protocols/communication.md`, `protocols/gomore.md`, and `protocols/firmware-ota.md`.
4. `apps/example-react-native/` is a reference implementation. When the documentation and the app differ, fix the documentation first and then match the app to it.
