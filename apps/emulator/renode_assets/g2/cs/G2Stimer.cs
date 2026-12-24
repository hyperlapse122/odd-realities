//
// Even G2 Apollo510B -- STIMER (0x40008800) behavioural model for firmware 2.5.0.14.
// The firmware's FreeRTOS port uses STIMER compare A (SCMPR0, IRQ32) as the tick source: it writes
// STCFG=0x103 (XT 32768 Hz), SCMPR0 = now + ~32 ticks, enables STMINTEN bit0 and NVIC IRQ32.
// This model implements:
//   STCFG 0x000, STTMR 0x004, SCMPR0..7 0x020..0x03c,
//   STMINTEN 0x100, STMINTSTAT 0x104, STMINTCLR 0x108, STMINTSET 0x10C.
// STTMR is a function of virtual time at the STCFG clock.
// As on Apollo silicon, a write to SCMPRn is a delta that the hardware adds to STTMR, and a read
// returns the resulting absolute count. Compare n matches when the counter reaches that count
// while STCFG COMPAREn_EN (bit 8 + n) is set, and raises NVIC IRQs 32..39 through numbered GPIO
// connections (8 is overflow). A one-shot timer fires at the earliest match, so the CPU sleeps
// until then. The firmware's tickless idle relies on this: am_hal_stimer_compare_delta_set
// (0x4A44D8) writes the number of counts to sleep, and after waking the idle routine steps the
// FreeRTOS tick count by at most the ticks it asked to sleep, so a late match loses ticks.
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
    public class G2Stimer : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, INumberedGPIOOutput
    {
        public G2Stimer(IMachine machine, long size = 0x800)
        {
            this.machine = machine;
            this.size = size;
            var conns = new Dictionary<int, IGPIO>();
            for(var i = 0; i < 9; i++) conns[i] = new GPIO();
            Connections = new ReadOnlyDictionary<int, IGPIO>(conns);
            machine.ClockSource.AddClockEntry(new ClockEntry(1, MatchTimerHz, OnMatch, this, "g2stimer",
                enabled: false, workMode: WorkMode.OneShot));
            Reset();
        }

        public IReadOnlyDictionary<int, IGPIO> Connections { get; }
        public long Size => size;

        public void Reset()
        {
            mem = new Dictionary<long, ulong>();
            cmp = new uint[8];
            baseCount = 0.0;
            baseTime = TimeInterval.Empty;
            checkedCount = 0;
            cfg = 0; inten = 0; istat = 0;
            Disarm();
            UpdateIrqs();
        }

        public byte ReadByte(long offset) { return (byte)(Read32(offset & ~3L) >> (8 * (int)(offset & 3))); }
        public ushort ReadWord(long offset) { return (ushort)(Read32(offset & ~3L) >> (8 * (int)(offset & 3))); }
        public uint ReadDoubleWord(long offset) { return Read32(offset); }
        public ulong ReadQuadWord(long offset) { return ((ulong)Read32(offset)) | (((ulong)Read32(offset + 4)) << 32); }
        public void WriteByte(long offset, byte value) { WriteMerged(offset & ~3L, (int)(offset & 3), 1, value); }
        public void WriteWord(long offset, ushort value) { WriteMerged(offset & ~3L, (int)(offset & 2), 2, value); }
        public void WriteDoubleWord(long offset, uint value) { Write(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write(offset, (uint)value); Write(offset + 4, (uint)(value >> 32)); }

        private void WriteMerged(long baseOff, int shift, int width, uint value)
        {
            var old = Read32(baseOff);
            var mask = (width == 1 ? 0xFFu : 0xFFFFu) << (8 * shift);
            var nv = (old & ~mask) | ((value << (8 * shift)) & mask);
            Write(baseOff, nv);
        }

        private double Freq()
        {
            switch(cfg & 0xFu)
            {
            case 1: return 1024.0;      // HFRC/64? nominal
            case 2: return 900.0;       // LFRC nominal
            case 3: return 32768.0;     // XT
            default: return 0.0;
            }
        }

        private uint Read32(long off)
        {
            switch(off)
            {
            case 0x000: return cfg;
            case 0x004: return Count(Now());
            case 0x100: return inten;
            case 0x104: return istat;
            case 0x108: return istat;
            case 0x10C: return istat;
            default:
                if(off >= 0x020 && off < 0x040)
                {
                    var i = (int)((off - 0x020) / 4);
                    if(i >= 0 && i < 8) return cmp[i];
                }
                return (uint)Get(off);
            }
        }

        private ulong Get(long off) { return mem.TryGetValue(off, out var v) ? v : 0UL; }

        private void Write(long off, uint value)
        {
            mem[off] = value;
            switch(off)
            {
            case 0x000:
            {
                var now = Now();
                CheckMatches(now);
                baseCount = CountAt(now);   // keep the count so far when the clock changes
                baseTime = now;
                cfg = value;
                ArmMatch(now);
                UpdateIrqs();
                break;
            }
            case 0x004:
            {
                var now = Now();
                baseCount = value;
                baseTime = now;
                checkedCount = value;
                ArmMatch(now);
                break;
            }
            case 0x100:
                inten = value & 0x1FFFu;
                ArmMatch(Now());
                UpdateIrqs();
                break;
            case 0x104:
                break;
            case 0x108:
                istat &= ~(value & 0x1FFFu);
                UpdateIrqs();
                break;
            case 0x10C:
                istat |= (value & 0x1FFFu);
                UpdateIrqs();
                break;
            default:
                if(off >= 0x020 && off < 0x040)
                {
                    var i = (int)((off - 0x020) / 4);
                    if(i >= 0 && i < 8)
                    {
                        var now = Now();
                        CheckMatches(now);
                        cmp[i] = Count(now) + value;
                        ArmMatch(now);
                        UpdateIrqs();
                    }
                }
                break;
            }
        }

        private TimeInterval Now()
        {
            if(machine.SystemBus.TryGetCurrentCPU(out var cpu)) cpu.SyncTime();
            return machine.LocalTimeSource.ElapsedVirtualTime;
        }

        // The counter as a real number of ticks since the last rebase, modulo 2^32.
        private double CountAt(TimeInterval now)
        {
            var c = baseCount + Freq() * (now - baseTime).TotalSeconds;
            return c % 4294967296.0;
        }

        private uint Count(TimeInterval now) { return (uint)(ulong)CountAt(now); }

        private void OnMatch()
        {
            armed = false;
            // Timer callbacks run at the match time already; SyncTime here stalls the CPU.
            var now = machine.LocalTimeSource.ElapsedVirtualTime;
            CheckMatches(now);
            ArmMatch(now);
            UpdateIrqs();
        }

        // Sets the status bit of every enabled compare, and of overflow, whose count the
        // counter passed since the last check.
        private void CheckMatches(TimeInterval now)
        {
            var count = Count(now);
            var span = count - checkedCount;
            if(span == 0) return;
            if(count < checkedCount) istat |= (1u << 8);
            for(var i = 0; i < 8; i++)
            {
                if(Enabled(i) && cmp[i] - checkedCount - 1 < span) istat |= (1u << i);
            }
            checkedCount = count;
        }

        private bool Enabled(int i) { return (cfg & (1u << (8 + i))) != 0; }

        // Schedules the one-shot timer for the next enabled compare or overflow. Leaves the
        // timer alone when the match time has not moved.
        private void ArmMatch(TimeInterval now)
        {
            var f = Freq();
            var ticks = double.PositiveInfinity;
            var count = 0.0;
            var whole = 0u;
            if(f > 0)
            {
                count = CountAt(now);
                whole = (uint)(ulong)count;
                ticks = 4294967296.0 - whole;
                for(var i = 0; i < 8; i++)
                {
                    if(!Enabled(i)) continue;
                    var d = cmp[i] - whole;
                    ticks = Math.Min(ticks, d == 0 ? 4294967296.0 : d);
                }
            }
            if(double.IsPositiveInfinity(ticks))
            {
                Disarm();
                return;
            }
            var micros = (ulong)Math.Max(1.0, Math.Ceiling((whole + ticks - count) / f * MatchTimerHz));
            var at = (ulong)Math.Round(now.TotalSeconds * MatchTimerHz) + micros;
            if(armed && at == armedAt) return;
            // One entry exchange instead of LimitTimer's several, each of which updates every
            // clock entry and makes the CPU return.
            var clock = machine.ClockSource;
            var limits = clock as BaseClockSource;
            var nearest = limits?.NearestLimitIn ?? TimeInterval.Maximal;
            clock.ExchangeClockEntryWith(OnMatch, e => e.With(period: micros, value: 0, enabled: true), null);
            armed = true;
            armedAt = at;
            // The CPU runs to the nearest limit it saw; stop it only when the match is sooner.
            if((limits == null || limits.NearestLimitIn < nearest) && machine.SystemBus.TryGetCurrentCPU(out var cpu))
            {
                (cpu as Antmicro.Renode.Peripherals.CPU.IControllableCPU)?.RequestReturn();
            }
        }

        private void Disarm()
        {
            if(!armed) return;
            machine.ClockSource.ExchangeClockEntryWith(OnMatch, e => e.With(enabled: false), null);
            armed = false;
        }

        private void UpdateIrqs()
        {
            for(var i = 0; i < 9; i++)
            {
                var pending = (inten & istat & (1u << i)) != 0;
                if(Connections[i].IsSet != pending) Connections[i].Set(pending);
            }
        }

        private const long MatchTimerHz = 1000000;

        private readonly IMachine machine;
        private readonly long size;
        private Dictionary<long, ulong> mem;
        private uint[] cmp;
        private double baseCount;
        private TimeInterval baseTime;
        private uint checkedCount;
        private uint cfg, inten, istat;
        private bool armed;
        private ulong armedAt;
    }
}
