//
// G2 emulator -- real-time pacer (host-side only; NOT a model of any Apollo510 hardware and never
// touched by the firmware).
//
// Renode runs guest time as fast as the host can execute it. When the host is faster than the
// emulated CPU, the dashboard clock and every animation run fast. This peripheral caps the ratio
// virtual time / wall time: a LimitTimer on the machine clock fires every `periodMs` of virtual
// time; if virtual time is ahead of (wall time since the pacer was armed x ratio), the emulation
// thread sleeps the difference. When the host is slower than real time it never sleeps.
//
// Attached by boot-fast.resc in a free part of the address space (no platform/.repl change):
//     machine LoadPlatformDescriptionFromString "pacer: G2emu.G2Pacer @ sysbus 0x5F000000"
// Monitor control (32-bit registers):
//   0x0 RATIO_PCT   target speed in percent of real time (100 = 1.0x; 0 = unpaced). Default 100,
//                   or the constructor's `ratioPct`. Writing re-arms the reference point.
//   0x4 SLEPT_MS    total milliseconds slept so far (read-only)
//   0x8 LAG_MS      wall-minus-virtual at the last tick, clamped at 0 (read-only; >0 = behind)
//
using System;
using System.Diagnostics;
using System.Threading;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.Timers;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Pacer : IDoubleWordPeripheral, IKnownSize
    {
        public G2Pacer(IMachine machine, uint ratioPct = 100, uint periodMs = 10)
        {
            this.machine = machine;
            this.ratioPct = ratioPct;
            timer = new LimitTimer(machine.ClockSource, 1000, this, "pacer", limit: Math.Max(1u, periodMs),
                                   direction: Direction.Ascending, enabled: ratioPct != 0, workMode: WorkMode.Periodic,
                                   eventEnabled: true, autoUpdate: true);
            timer.LimitReached += Tick;
            Arm();
        }

        public long Size => 0x10;

        public void Reset()
        {
            Arm();
        }

        public uint ReadDoubleWord(long offset)
        {
            switch(offset)
            {
            case 0x0: return ratioPct;
            case 0x4: return (uint)Math.Min(sleptMs, uint.MaxValue);
            case 0x8: return (uint)Math.Max(0, Math.Min(lagMs, uint.MaxValue));
            default: return 0;
            }
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            if(offset == 0x0)
            {
                ratioPct = value;
                Arm();
            }
        }

        private void Arm()
        {
            timer.Enabled = ratioPct != 0;
            wall = Stopwatch.StartNew();
            virt0 = machine.LocalTimeSource.ElapsedVirtualTime.TotalMilliseconds;
        }

        private void Tick()
        {
            if(ratioPct == 0)
            {
                return;
            }
            var virt = machine.LocalTimeSource.ElapsedVirtualTime.TotalMilliseconds - virt0;
            var target = wall.Elapsed.TotalMilliseconds * ratioPct / 100.0;   // virtual ms allowed by now
            var ahead = virt - target;
            if(ahead >= 1.0)
            {
                var ms = (int)Math.Min(ahead * 100.0 / ratioPct, 1000);
                Thread.Sleep(ms);
                sleptMs += ms;
                lagMs = 0;
            }
            else
            {
                lagMs = (long)(-ahead);
                if(-ahead > 250)
                {
                    Arm();                    // behind (host too slow / paused): re-arm, never race to catch up
                }
            }
        }

        private readonly IMachine machine;
        private readonly LimitTimer timer;
        private Stopwatch wall;
        private double virt0;
        private uint ratioPct;
        private long sleptMs;
        private long lagMs;
    }
}
