//
// Even G2 Apollo510B -- CTIMER (TIMER block @0x40008000) behavioural model for firmware 2.5.0.14.
// Replaces the earlier read-counter stub: Timer14 keeps a free-running counter for the firmware's
// clock-calibration loop (reads at 0x400083c4 must advance), while Timer0 (and other timers) can
// raise compare interrupts on NVIC IRQs 67..82.  Register layout follows the public Apollo5
// CTIMER map (CTRL/COUNTER/CMP0/CMP1/MODE at 0x200 + 0x20*i; GLOBEN 0x10; INTEN/STAT/CLR/SET
// at 0x60..0x6c).
//
// Timer clock frequencies are nominal (HFRC 96 MHz / divider; XT 32768 Hz; LFRC 900 Hz).
// The 1 ms virtual-time service tick drives compare logic; Timer14 counter reads also force a
// read-progress so the calibration spin terminates under any virtual-time granularity.
//
using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.Timers;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Timer : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, INumberedGPIOOutput
    {
        public G2Timer(IMachine machine, long size = 0x800)
        {
            this.machine = machine;
            this.size = size;
            var conns = new Dictionary<int, IGPIO>();
            for(var i = 0; i < 16; i++) conns[i] = new GPIO();
            Connections = new ReadOnlyDictionary<int, IGPIO>(conns);
            service = new LimitTimer(machine.ClockSource, 1000, this, "g2ctimer", limit: 1,
                direction: Direction.Ascending, enabled: true, workMode: WorkMode.Periodic,
                eventEnabled: true, autoUpdate: true);
            service.LimitReached += ServiceTick;
            Reset();
        }

        public IReadOnlyDictionary<int, IGPIO> Connections { get; }
        public long Size => size;

        public void Reset()
        {
            mem = new Dictionary<long, ulong>();
            ctrl = new uint[16]; cmp0 = new uint[16]; cmp1 = new uint[16];
            counter = new double[16]; lastRead = new uint[16];
            fired0 = new bool[16]; fired1 = new bool[16];
            istat = 0; inten = 0; globen = 0;
            UpdateAllIrqs();
        }

        public byte ReadByte(long offset) { return (byte)Read(offset & ~3L, (int)(offset & 3)); }
        public ushort ReadWord(long offset) { return (ushort)Read(offset & ~3L, (int)(offset & 2)); }
        public uint ReadDoubleWord(long offset) { return (uint)Read(offset, 0); }
        public ulong ReadQuadWord(long offset) { return ((ulong)Read(offset, 0)) | (((ulong)Read(offset + 4, 0)) << 32); }
        public void WriteByte(long offset, byte value) { WriteMerged(offset & ~3L, (int)(offset & 3), 1, value); }
        public void WriteWord(long offset, ushort value) { WriteMerged(offset & ~3L, (int)(offset & 2), 2, value); }
        public void WriteDoubleWord(long offset, uint value) { Write(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write(offset, (uint)value); Write(offset + 4, (uint)(value >> 32)); }

        private void WriteMerged(long baseOff, int shift, int width, uint value)
        {
            var old = (uint)Read(baseOff, 0);
            var mask = (width == 1 ? 0xFFu : 0xFFFFu) << (8 * shift);
            var nv = (old & ~mask) | ((value << (8 * shift)) & mask);
            Write(baseOff, nv);
        }

        private uint Read(long offset, int shift)
        {
            var v = Read32(offset);
            return shift == 0 ? v : (v >> (8 * shift));
        }

        private uint Read32(long off)
        {
            if(off == 0x004) // STATUS
            {
                uint active = 0;
                for(var i = 0; i < 16; i++) if((ctrl[i] & 1) != 0) active++;
                return active | (16u << 16);
            }
            if(off == 0x010) return globen;
            if(off == 0x060) return inten;
            if(off == 0x064) return istat;
            if(off >= 0x200 && off < 0x400)
            {
                var rel = off - 0x200;
                var i = (int)(rel / 0x20);
                var r = (int)(rel % 0x20);
                switch(r)
                {
                case 0x00: return ctrl[i] & ~2u;
                case 0x04:
                    {
                        var val = (uint)counter[i];
                        if((ctrl[i] & 1) != 0)
                        {
                            if(val <= lastRead[i]) { counter[i] += 1.0; val = (uint)counter[i]; }
                            lastRead[i] = val;
                        }
                        return val;
                    }
                case 0x08: return cmp0[i];
                case 0x0C: return cmp1[i];
                case 0x10: return (uint)Get(off);
                default: return (uint)Get(off);
                }
            }
            return (uint)Get(off);
        }

        private ulong Get(long off) { return mem.TryGetValue(off, out var v) ? v : 0UL; }

        private void Write(long off, uint value)
        {
            mem[off] = value;
            if(off == 0x000)
            {
                if((value & 0x80000000u) != 0) { Reset(); }
                return;
            }
            if(off == 0x010) { globen = value & 0xFFFFu; return; }
            if(off == 0x060) { inten = value; UpdateAllIrqs(); return; }
            if(off == 0x064) { return; }
            if(off == 0x068) { istat &= ~value; SyncEventsFromStatus(); UpdateAllIrqs(); return; }
            if(off == 0x06C) { istat |= value; SyncEventsFromStatus(); UpdateAllIrqs(); return; }
            if(off >= 0x200 && off < 0x400)
            {
                var rel = off - 0x200;
                var i = (int)(rel / 0x20);
                var r = (int)(rel % 0x20);
                switch(r)
                {
                case 0x00:
                    ctrl[i] = value & ~2u;
                    if((value & 2u) != 0) { counter[i] = 0; lastRead[i] = 0; fired0[i] = false; fired1[i] = false; }
                    break;
                case 0x04:
                    counter[i] = value;
                    lastRead[i] = (uint)value;
                    break;
                case 0x08:
                    cmp0[i] = value; fired0[i] = false;
                    break;
                case 0x0C:
                    cmp1[i] = value; fired1[i] = false;
                    break;
                case 0x10:
                    break;
                }
            }
        }

        private static double Freq(uint clockSel)
        {
            switch(clockSel)
            {
            case 1: return 6000000.0;   // HFRC 96 MHz / 16
            case 2: return 1500000.0;   // /64
            case 3: return 375000.0;    // /256
            case 4: return 93750.0;     // /1024
            case 5: return 23437.5;     // /4096
            case 6: return 900.0;       // LFRC nominal
            case 7: return 450.0;
            case 8: return 28.125;
            case 9: return 0.879;
            case 0x0A: return 32768.0;  // XT
            case 0x0B: return 16384.0;
            case 0x0C: return 8192.0;
            case 0x0D: return 4096.0;
            case 0x0E: return 2048.0;
            case 0x0F: return 1024.0;
            case 0x10: return 256.0;
            case 0x11: return 100.0;
            default: return 0.0;
            }
        }

        private void SyncEventsFromStatus()
        {
            for(var i = 0; i < 16; i++)
            {
                fired0[i] = (istat & (1u << (2 * i))) != 0;
                fired1[i] = (istat & (1u << (2 * i + 1))) != 0;
            }
        }

        private void ServiceTick()
        {
            // 1 ms of virtual time elapsed (LimitTimer at 1 kHz).
            for(var i = 0; i < 16; i++)
            {
                if((ctrl[i] & 1u) == 0) continue;
                var clk = (ctrl[i] >> 8) & 0xFF;
                var f = Freq(clk);
                if(f <= 0) continue;
                counter[i] += f * 0.001;
                if(counter[i] >= 4294967296.0) counter[i] -= 4294967296.0;
                var fn = (ctrl[i] >> 4) & 0xF;
                var c = (uint)counter[i];
                // compare 0
                if(cmp0[i] != 0 && cmp0[i] != 0xFFFFFFFFu)
                {
                    if(fn == 2) // UPCOUNT: compare triggers and counter restarts
                    {
                        if(counter[i] >= cmp0[i])
                        {
                            istat |= (1u << (2 * i));
                            counter[i] = counter[i] - cmp0[i];
                            if(counter[i] < 0) counter[i] = 0;
                            fired0[i] = true;
                        }
                    }
                    else if(!fired0[i] && (int)(c - cmp0[i]) >= 0)
                    {
                        istat |= (1u << (2 * i));
                        fired0[i] = true;
                    }
                }
                // compare 1
                if(cmp1[i] != 0 && cmp1[i] != 0xFFFFFFFFu)
                {
                    if(!fired1[i] && (int)(c - cmp1[i]) >= 0)
                    {
                        istat |= (1u << (2 * i + 1));
                        fired1[i] = true;
                    }
                }
            }
            UpdateAllIrqs();
        }

        private void UpdateAllIrqs()
        {
            for(var i = 0; i < 16; i++)
            {
                var pending = ((inten & istat & (1u << (2 * i))) != 0) || ((inten & istat & (1u << (2 * i + 1))) != 0);
                if(Connections[i].IsSet != pending) Connections[i].Set(pending);
            }
        }

        private readonly IMachine machine;
        private readonly long size;
        private readonly LimitTimer service;
        private Dictionary<long, ulong> mem;
        private uint[] ctrl, cmp0, cmp1;
        private double[] counter;
        private uint[] lastRead;
        private bool[] fired0, fired1;
        private uint istat, inten, globen;
    }
}
