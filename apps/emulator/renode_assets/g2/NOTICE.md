# Attribution

The Apollo510 platform description and the following C# peripheral models are adapted from
g2emu (MIT License, see `apps/emulator/renode_assets/licenses/g2emu-MIT.txt`):

- `cs/G2ClkgenRtc.cs`, `cs/G2Pwrctrl.cs`, `cs/G2AdcBoardDetect.cs`, `cs/G2Iom.cs`,
  `cs/G2Uart1Shell.cs`, `cs/G2NemaStream.cs`, `cs/G2Pacer.cs`, `cs/G2Mspi.cs` (extended for
  firmware 2.5.0.14: TXFIFO-after-START page program/erase, chip offsets, stats),
  `cs/G2Timer.cs` (reimplemented from the g2emu read-counter stub: CTIMER16 + Timer14
  calibration counter + Timer0 compare IRQs), `cs/G2Stimer.cs` (new: STIMER XT counter + compare
  A FreeRTOS tick), `cs/G2Gpio.cs` (new: GPIO PAD/output/input + emulator override),
  `cs/G2Uart.cs` (new: generic Ambiq UART), `cs/G2Trace.cs` (new: emulator scratch).
- `platform/apollo510-g2.repl` starts from g2emu's `apollo510-m1-fast.repl`.

Renode's MIT-licensed Ambiq Apollo4 timer model informed the CTIMER/STIMER register layout and
IRQ numbers (IRQ 67..82 for TIMER0..15; IRQ 32..40 for STIMER A..H + overflow). The firmware
image is not included; it is loaded from the external firmware cache or a user-supplied path.
