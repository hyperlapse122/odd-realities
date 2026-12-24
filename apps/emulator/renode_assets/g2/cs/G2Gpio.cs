//
// Even G2 Apollo510B -- GPIO block 0x40010000 behavioural stub.
// Stores PAD/PINCFG (0x000..0x3FC) and GPIO output words (WT/WTC/WTS 0x420..0x470) and returns
// deterministic external input samples for the firmware's boot handshakes:
//   - GPIO117 (0x40010410 bit21): EM9305 ready/status input -> HIGH (controller present/ready)
//   - GPIO156 (0x40010414 bit28): lens role strap -> LOW (firmware selects master role)
//   - GPIO27  (0x40010404 bit27): CY8C4046 touch controller active-low interrupt -> HIGH (idle)
//   - GPIO29  (0x40010404 bit29): GX8002 codec active-low wake interrupt -> HIGH (idle). The
//     firmware configures it like GPIO27 (PINCFG 0x53) and its handler 0x58C16C starts the
//     codec wake query.
// Other input bits read 0.  The Apollo510 GPIO interrupt controller registers (0x530..0x60C:
// enable/status/clear per 32-pin group) are modelled: a falling edge on an enabled input bit
// latches the group status bit and pends the matching NVIC IRQ (group 0 = IRQ56: GPIO27, GPIO29).
// Emulator-only injection: 0x800+4*bank writes override input bank words (also readable); e.g.
// 0x4001080C bit21 drives GPIO117, 0x40010810 bit28 drives GPIO156 (role strap).
//
using System;
using System.Collections.Generic;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.Timers;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Gpio : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize
    {
        public G2Gpio(IMachine machine, long size = 0x1000, G2Uart codec = null)
        {
            this.machine = machine;
            this.size = size;
            this.codec = codec;
            outDir = ".";
            try
            {
                var o = Environment.GetEnvironmentVariable("G2_CAPTURE_OUT");
                if(!string.IsNullOrEmpty(o)) outDir = o.EndsWith("/") ? o : o + "/";
                logEnabled = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("G2_GPIO_LOG"));
            }
            catch(Exception) { }
            service = new LimitTimer(machine.ClockSource, 1000, this, "g2gpio", limit: 1,
                direction: Direction.Ascending, enabled: true, workMode: WorkMode.Periodic,
                eventEnabled: true, autoUpdate: true);
            service.LimitReached += Tick;
            Reset();
        }

        private void Tick()
        {
            if(reassertCountdown > 0)
            {
                reassertCountdown--;
                if(reassertCountdown == 0)
                {
                    inWords[3] |= 1UL << 21;   // EM9305 ready re-asserted
                }
            }
        }

        public long Size => size;

        public void Reset()
        {
            mem = new Dictionary<long, ulong>();
            outWords = new ulong[7];
            inWords = new ulong[7];
            inWords[0] = (1UL << 27) | (1UL << 29);   // touch and codec INT idle deasserted (pull-up)
            inWords[3] = 0;           // EM9305 reset: GPIO117 low until first poll, then ready
            intEn = new uint[14];
            intStat = new uint[14];
            padkey = 0;
            lowReads = 1;
            reassertCountdown = 0;
        }

        public byte ReadByte(long off) { return (byte)(Read32(off & ~3L) >> (8 * (int)(off & 3))); }
        public ushort ReadWord(long off) { return (ushort)(Read32(off & ~3L) >> (8 * (int)(off & 3))); }
        public uint ReadDoubleWord(long off) { return Read32(off); }
        public ulong ReadQuadWord(long off) { return ((ulong)Read32(off)) | (((ulong)Read32(off + 4)) << 32); }
        public void WriteByte(long off, byte v) { WriteMerged(off & ~3L, (int)(off & 3), 1, v); }
        public void WriteWord(long off, ushort v) { WriteMerged(off & ~3L, (int)(off & 2), 2, v); }
        public void WriteDoubleWord(long off, uint v) { Write32(off, v); }
        public void WriteQuadWord(long off, ulong v) { Write32(off, (uint)v); Write32(off + 4, (uint)(v >> 32)); }

        private void WriteMerged(long baseOff, int shift, int width, uint v)
        {
            var old = Read32(baseOff);
            var mask = (width == 1 ? 0xFFu : 0xFFFFu) << (8 * shift);
            Write32(baseOff, (old & ~mask) | ((v << (8 * shift)) & mask));
        }

        private void Log(string s)
        {
            if(!logEnabled || logCount > 50000) return;
            logCount++;
            try { System.IO.File.AppendAllText(outDir + "gpio.log", s + "\n"); }
            catch(Exception) { }
        }

        private uint Read32(long off)
        {
            var val = Read32Core(off);
            if((off & ~3L) == 0x410 || (off & ~3L) == 0x404 || (off & ~3L) == 0x408)
                Log(string.Format("R {0:x3} -> {1:x}", off & ~3L, val));
            return val;
        }

        private uint Read32Core(long off)
        {
            if(off >= 0x800 && off < 0x820)       // emulator-only input override registers
            {
                var b = (int)((off - 0x800) / 4);
                return b >= 0 && b < 7 ? (uint)inWords[b] : 0u;
            }
            if(off >= 0x404 && off <= 0x41C)
            {
                var bank = (int)((off - 0x404) / 4);
                if(bank == 3 && lowReads > 0)
                {
                    lowReads--;
                    var lv = (uint)(inWords[3] & ~(1UL << 21));
                    if(lowReads == 0) inWords[3] |= 1UL << 21;
                    return lv;
                }
                return bank >= 0 && bank < 7 ? (uint)inWords[bank] : 0u;
            }
            if(off >= 0x420 && off < 0x43C)   // WT direct
            {
                var bank = (int)((off - 0x420) / 4);
                return bank >= 0 && bank < 7 ? (uint)outWords[bank] : 0u;
            }
            if(off >= 0x43C && off < 0x458)   // WTC clear alias
            {
                var bank = (int)((off - 0x43C) / 4);
                return bank >= 0 && bank < 7 ? (uint)outWords[bank] : 0u;
            }
            if(off >= 0x458 && off < 0x474)   // WTS set alias
            {
                var bank = (int)((off - 0x458) / 4);
                return bank >= 0 && bank < 7 ? (uint)outWords[bank] : 0u;
            }
            if(off == 0x400) return padkey;
            if(off >= 0x530 && off < 0x610)
            {
                var idx = (int)((off - 0x530) / 0x10);
                var reg = (int)((off - 0x530) % 0x10);
                if(idx >= 0 && idx < 14)
                {
                    if(reg == 0) return intEn[idx];
                    if(reg == 4) return intStat[idx];
                    if(reg == 8 || reg == 0xC) return 0u;
                }
            }
            return mem.TryGetValue(off, out var v) ? (uint)v : 0u;
        }

        private void Write32(long off, uint v)
        {
            if(off >= 0x420 || (off >= 0x800 && off < 0x820) || (off >= 0x530 && off < 0x610))
                Log(string.Format("W {0:x3} {1:x}", off, v));
            Write32Core(off, v);
        }

        private void SetOutputBank(int bank, uint value)
        {
            // GX8002 power sequencing in G2 2.5.0.14 drives GPIO143 low on power-off.
            const uint codecEnable = 1u << (143 % 32);
            if(bank == 143 / 32 && ((uint)outWords[bank] & ~value & codecEnable) != 0)
                codec?.ResetCodec();
            outWords[bank] = value;
        }

        private readonly G2Uart codec;

        private void Write32Core(long off, uint v)
        {
            if(off >= 0x800 && off < 0x820)       // emulator-only input override registers
            {
                var b = (int)((off - 0x800) / 4);
                if(b >= 0 && b < 7)
                {
                    if(b == 3) lowReads = 0;
                    SetInputBank(b, v);
                }
                return;
            }
            if(off >= 0x530 && off < 0x610)       // GPIO interrupt controller
            {
                var idx = (int)((off - 0x530) / 0x10);
                var reg = (int)((off - 0x530) % 0x10);
                if(idx >= 0 && idx < 14)
                {
                    if(reg == 0) intEn[idx] = v;
                    else if(reg == 8) intStat[idx] &= ~v;
                    else if(reg == 0xC) intStat[idx] |= v;
                }
                return;
            }
            if(off >= 0x420 && off < 0x43C)   // WT direct
            {
                var bank = (int)((off - 0x420) / 4);
                SetOutputBank(bank, v);
                return;
            }
            if(off >= 0x43C && off < 0x458)   // WTC clear alias (base 0x43C)
            {
                var bank = (int)((off - 0x43C) / 4);
                SetOutputBank(bank, (uint)outWords[bank] & ~v);
                return;
            }
            if(off >= 0x458 && off < 0x474)   // WTS set alias (base 0x458)
            {
                var bank = (int)((off - 0x458) / 4);
                SetOutputBank(bank, (uint)outWords[bank] | v);
                if(bank == 4 && (v & (1u << 21)) != 0) inWords[3] |= 1UL << 21; // pin149 wakes EM9305 ready line
                return;
            }
            if(off == 0x400) { padkey = v; return; }
            if(off == 0x1d4 && (v & 0xE000u) != 0)   // GPIO117 pad config -> EM9305 ready low pulse, then ready
            {
                inWords[3] &= ~(1UL << 21);
                lowReads = 1;
                reassertCountdown = 0;
            }
            mem[off] = v;
        }

        private void SetInputBank(int bank, uint value)
        {
            var old = (uint)inWords[bank];
            inWords[bank] = value;
            // GPIO117 (bank 3 bit 21) is the EM9305 data-ready/IRQ line: edge-sensitive both ways.
            // Touch GPIO27 and codec GPIO29 (bank 0) are active-low, so falling edges only.
            var active = bank == 3 ? (old ^ value) : (old & ~value);
            if(bank >= 0 && bank < 14 && (active & intEn[bank]) != 0)
            {
                intStat[bank] |= active & intEn[bank];
                PendGpioIrq(bank);
            }
        }

        private void PendGpioIrq(int group)
        {
            var irq = group < 7 ? 56 + group : 125 + (group - 7);
            try
            {
                var bus = machine.GetSystemBus(this);
                bus.WriteDoubleWord(0xE000E200 + (ulong)((irq / 32) * 4), 1u << (irq % 32));
            }
            catch(Exception) { }
        }

        private readonly long size;
        private readonly IMachine machine;
        private readonly LimitTimer service;
        private int reassertCountdown;
        private int lowReads;
        private Dictionary<long, ulong> mem;
        private ulong[] outWords;
        private ulong[] inWords;
        private uint[] intEn;
        private uint[] intStat;
        private uint padkey;
        private readonly string outDir;
        private readonly bool logEnabled;
        private long logCount;
    }
}
