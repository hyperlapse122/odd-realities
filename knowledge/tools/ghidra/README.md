# Ghidra scripts

Use them with `analyzeHeadless ... -scriptPath knowledge/tools/ghidra -postScript <Script>.java ...`.

| Script | Target | Description |
|---|---|---|
| `ExportDecompiled.java` | Common | Decompile functions matching a name regex to a file (`args: regex outPath max`) |
| `ListExports.java` | Common | Save symbols for global/external entry functions (`args: outPath`) |
| `DecompileAddr.java` | R1/Cortex | Decompile the function containing an address (`args: hexAddr`) |
| `FindGoMore.java` | R1 | Search for GoMore strings and decompile direct xref functions |
| `FindGoMore2.java` | R1 | Scan string/scalar operands (check Thumb ADR reference ranges) |
| `GoMoreDump.java` | R1 | Decompile all functions in `0x72000..0x73400` and call references |
| `RefsTo.java` | R1 | Decompile references/functions for specified addresses (`72dd0 7325c ...`) |
| `BranchTo.java` | R1 | Scan branch instructions to specified functions |

## R1 `application.bin` import example

Download the R1 image into the external cache with `python3 knowledge/tools/update/fetch_firmware.py ensure --device r1`.

```bash
analyzeHeadless /tmp/ghidra/r1proj r1 \
  -import $HOME/.cache/odd-realities/firmware/r1/2.5.0.0005/application.bin \
  -processor ARM:LE:32:Cortex \
  -loader BinaryLoader -loader-baseAddr 0x27000 \
  -scriptPath knowledge/tools/ghidra \
  -postScript GoMoreDump.java
```

R1 computes string addresses directly via Thumb `ADR`, so Ghidra's default string xrefs may not catch them. For procedures and function/string addresses, see [r1-firmware.md](../../docs/analysis/r1-firmware.md).

## libeven example

```bash
analyzeHeadless /tmp/ghidra/even-proj evenlib \
  -import apk/arm64/lib/arm64-v8a/libeven.so \
  -scriptPath knowledge/tools/ghidra \
  -postScript ExportDecompiled.java 'bert_load_model|speech_processor|EvenProcess|ProdScore' /tmp/libeven.txt 200
```

Keep full logs and decompilation results outside the repository.
