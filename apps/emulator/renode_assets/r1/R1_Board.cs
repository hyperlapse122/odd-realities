// Even R1 board models for Renode (nRF52840-class Cortex-M4F).
//
// Original model code written for the Even R1 2.5.0.0005 bring-up. The
// firmware binary is loaded unmodified at 0x27000; this file supplies the
// board pieces the official image expects from the MBR/SoftDevice/bootloader
// and the external chips.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

using Antmicro.Migrant;
using Antmicro.Migrant.Hooks;
using Antmicro.Renode.Core;
using Antmicro.Renode.Core.Structure;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.CPU;
using Antmicro.Renode.Peripherals.GPIOPort;
using Antmicro.Renode.Peripherals.I2C;
using Antmicro.Renode.Peripherals.IRQControllers;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.CPU
{
    /// <summary>
    /// Runs on after an address hook. CortexM ends the CPU's time slice at each one, which hands
    /// time to the time source's thread and back. The firmware passes a hook every few
    /// microseconds while it drives a bit-banged bus, so on a host whose cores are all busy, 50 ms
    /// of ring time took longer than three minutes.
    /// </summary>
    public class R1_Cpu : CortexM
    {
        public R1_Cpu(string cpuType, IMachine machine, NVIC nvic) : base(cpuType, machine, nvic)
        {
        }

        protected override bool ExecutionFinished(ExecutionResult result)
        {
            return base.ExecutionFinished(result) && result != ExecutionResult.StoppedAtBreakpoint;
        }
    }
}

namespace Antmicro.Renode.Peripherals.Miscellaneous
{
    public static class R1_Trace
    {
        private static readonly List<string> lines = new List<string>();
        public static void Add(string line)
        {
            lock(lines) { if(lines.Count < 4000) lines.Add(line); }
        }
        public static void Clear() { lock(lines) lines.Clear(); }
        public static string Drain()
        {
            lock(lines)
            {
                if(lines.Count == 0) return "";
                var s = string.Join("\n", lines);
                lines.Clear();
                return s;
            }
        }
    }

    // ---------------------------------------------------------------------
    // FICR / UICR
    // ---------------------------------------------------------------------
    public class R1_Ficr : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        private readonly byte[] data = new byte[0x1000];

        public R1_Ficr(IMachine machine)
        {
            // nRF52840 FICR subset used by startup/board code.
            Put(0x010, 0x00001000);     // CODEPAGESIZE
            Put(0x014, 0x00000100);     // CODESIZE (256 pages -> 1 MiB)
            Put(0x0A0, 0x00000001);     // DEVICEADDRTYPE: random
            Put(0x0A4, 0x5BEB85E7);     // DEVICEADDR[0] (low 32)
            Put(0x0A8, 0x0000F265);     // DEVICEADDR[1] (high 16)
            Put(0x10C, 0x00040000);     // RAM size hint
            for(var off = 0x130; off < 0x140; off += 4) Put(off, 0); // revision 0: skip errata
        }

        private void Put(int off, uint v)
        {
            data[off] = (byte)v;
            data[off + 1] = (byte)(v >> 8);
            data[off + 2] = (byte)(v >> 16);
            data[off + 3] = (byte)(v >> 24);
        }

        private uint Get(int off)
        {
            return (uint)(data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | (data[off + 3] << 24));
        }

        public void Reset() { }
        public long Size => 0x1000;
        public uint ReadDoubleWord(long offset) => Get((int)offset);
        public ushort ReadWord(long offset) => (ushort)Get((int)offset);
        public byte ReadByte(long offset) => data[offset];
        public void WriteDoubleWord(long offset, uint value) { /* read-only */ }
        public void WriteWord(long offset, ushort value) { }
        public void WriteByte(long offset, byte value) { }
    }

    public class R1_Uicr : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        private readonly IMachine machine;
        private readonly byte[] data = new byte[0x1000];

        public R1_Uicr(IMachine machine)
        {
            this.machine = machine;
            for(var i = 0; i < data.Length; i++) data[i] = 0xFF;
            Put(0x014, 0x000F8000);     // BL_ADDR hypothesis: top 32 KiB
            Put(0x208, 0xFFFFFFFF);
            Put(0x20C, 0xFFFFFFFE);     // NFCPINS: bit0 clear -> FPU enabled, no reset loop
        }

        private void Put(int off, uint v)
        {
            data[off] = (byte)v; data[off + 1] = (byte)(v >> 8);
            data[off + 2] = (byte)(v >> 16); data[off + 3] = (byte)(v >> 24);
        }

        private uint Get(int off)
        {
            return (uint)(data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | (data[off + 3] << 24));
        }

        public void Reset() { }
        public long Size => 0x1000;
        public uint ReadDoubleWord(long offset) => Get((int)offset);
        public ushort ReadWord(long offset) => (ushort)Get((int)offset);
        public byte ReadByte(long offset) => data[offset];
        public void WriteDoubleWord(long offset, uint value)
        {
            Put((int)offset, value);
            this.Log(LogLevel.Debug, "UICR write 0x{0:X4} = 0x{1:X8}", offset, value);
        }
        public void WriteWord(long offset, ushort value) { WriteDoubleWord(offset, value); }
        public void WriteByte(long offset, byte value)
        {
            data[offset] = value;
        }
    }

    // ---------------------------------------------------------------------
    // Internal flash (persistent file) + NVMC
    // ---------------------------------------------------------------------
    public class R1_Flash : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        // Storage region mapped at 0xD1000..0x100000 (FDS 0xD1000..0xD4000,
        // FAL device_flash 0xD4000..0xF8000, bootloader/settings above).
        public const long StorageBase = 0xD1000;
        public const long StorageSize = 0x2F000;
        private readonly IMachine machine;
        private readonly byte[] data = new byte[StorageSize];
        // An open file cannot go into a Renode snapshot.
        [Transient]
        private FileStream backing;
        private string backingPath;
        public static R1_Flash Shared;

        public R1_Flash(IMachine machine)
        {
            this.machine = machine;
            backingPath = Environment.GetEnvironmentVariable("R1_FLASH_FILE");
            Attach();
        }

        // Fills the flash from its backing file and keeps the file open for writes. A snapshot
        // Load rebuilds this peripheral with the flash as it was at the snapshot; flash is
        // non-volatile, so it reads the file again, as a new process would.
        [PostDeserialization]
        private void Attach()
        {
            if(Shared != null && Shared != this && Shared.backing != null)
            {
                Shared.backing.Dispose();
                Shared.backing = null;
            }
            Shared = this;
            for(var i = 0; i < data.Length; i++) data[i] = 0xFF;
            if(string.IsNullOrEmpty(backingPath)) return;
            if(File.Exists(backingPath))
            {
                var bytes = File.ReadAllBytes(backingPath);
                Array.Copy(bytes, data, Math.Min(bytes.Length, data.Length));
            }
            backing = new FileStream(backingPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read);
            if(backing.Length < data.Length)
            {
                backing.Position = backing.Length;
                for(var i = (int)backing.Length; i < data.Length; i++) backing.WriteByte(0xFF);
                backing.Flush();
            }
        }

        public static void SetNvmcMode(int mode)
        {
            if(Shared != null) Shared.NvmcMode = mode;
        }

        public int NvmcMode = 0; // 0 read-only, 1 write, 2 erase

        public void Reset() { /* flash is non-volatile */ }
        public long Size => StorageSize;

        private byte ReadAt(long addr)
        {
            return (addr >= 0 && addr < StorageSize) ? data[addr] : (byte)0xFF;
        }

        private void WriteAt(long addr, byte value)
        {
            if(addr < 0 || addr >= StorageSize) return;
            if(NvmcMode == 2)
            {
                var page = addr & ~0xFFFL;
                var length = (int)Math.Min(0x1000, StorageSize - page);
                for(var i = 0; i < length; i++) data[page + i] = 0xFF;
                Persist(page, length);
                this.Log(LogLevel.Info, "R1FLASH|erase|0x{0:X}", page);
            }
            else
            {
                data[addr] &= value;
                Persist(addr, 1);
            }
        }

        // Flash is non-volatile: whatever changed must be in the file a reset or new process reads.
        private void Persist(long start, int length)
        {
            if(backing == null) return;
            backing.Position = start;
            backing.Write(data, (int)start, length);
            backing.Flush();
        }

        public byte ReadByte(long offset) => ReadAt(offset);
        public ushort ReadWord(long offset) => (ushort)(ReadAt(offset) | (ReadAt(offset + 1) << 8));
        public uint ReadDoubleWord(long offset) => (uint)(ReadAt(offset) | (ReadAt(offset + 1) << 8) | (ReadAt(offset + 2) << 16) | (ReadAt(offset + 3) << 24));

        public void WriteByte(long offset, byte value) => WriteAt(offset, value);
        public void WriteWord(long offset, ushort value)
        {
            WriteAt(offset, (byte)value);
            WriteAt(offset + 1, (byte)(value >> 8));
        }
        public void WriteDoubleWord(long offset, uint value)
        {
            for(var i = 0; i < 4; i++) WriteAt(offset + i, (byte)(value >> (8 * i)));
        }

        public void EraseAll()
        {
            for(var i = 0; i < data.Length; i++) data[i] = 0xFF;
            Persist(0, data.Length);
            this.Log(LogLevel.Info, "R1FLASH|eraseall");
        }

        public void LoadFile(string path)
        {
            var bytes = File.ReadAllBytes(path);
            Array.Copy(bytes, data, Math.Min(bytes.Length, data.Length));
        }

        public bool ProgramBytes(long absoluteAddr, byte[] bytes)
        {
            var rel = absoluteAddr - StorageBase;
            if(rel < 0 || rel + bytes.Length > StorageSize)
            {
                this.Log(LogLevel.Warning, "R1FLASH|program_out_of_range|0x{0:X}|len={1}", absoluteAddr, bytes.Length);
                return false;
            }
            var saved = NvmcMode;
            NvmcMode = 1;
            for(var i = 0; i < bytes.Length; i++) WriteAt(rel + i, bytes[i]);
            NvmcMode = saved;
            this.Log(LogLevel.Info, "R1FLASH|program|0x{0:X}|len={1}", absoluteAddr, bytes.Length);
            return true;
        }

        public bool ErasePage(long absoluteAddr)
        {
            var page = absoluteAddr & ~0xFFFL;
            var rel = page - StorageBase;
            if(rel < 0 || rel >= StorageSize) return false;
            var saved = NvmcMode;
            NvmcMode = 2;
            WriteAt(rel, 0xFF);
            NvmcMode = saved;
            this.Log(LogLevel.Info, "R1FLASH|erase_page|0x{0:X}", page);
            return true;
        }
    }

    public class R1_Nvmc : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        private readonly IMachine machine;
        private int mode;
        public R1_Nvmc(IMachine machine)
        {
            this.machine = machine;
        }

        public void Reset()
        {
            mode = 0;
            if(R1_Flash.Shared != null) R1_Flash.Shared.NvmcMode = 0;
        }
        public long Size => 0x1000;
        public uint ReadDoubleWord(long offset)
        {
            switch(offset)
            {
                case 0x400: return 1; // READY
                case 0x408: return 1; // READYNEXT
                case 0x504: return (uint)mode;
                default: return 0;
            }
        }
        public ushort ReadWord(long offset) => (ushort)ReadDoubleWord(offset);
        public byte ReadByte(long offset) => (byte)ReadDoubleWord(offset);
        public void WriteDoubleWord(long offset, uint value)
        {
            switch(offset)
            {
                case 0x504:
                    mode = (int)(value & 7);
                    if(R1_Flash.Shared != null) R1_Flash.Shared.NvmcMode = mode;
                    break;
                case 0x50C:
                    if((value & 1) != 0 && R1_Flash.Shared != null) R1_Flash.Shared.EraseAll();
                    break;
                default:
                    break;
            }
        }
        public void WriteWord(long offset, ushort value) => WriteDoubleWord(offset, value);
        public void WriteByte(long offset, byte value) => WriteDoubleWord(offset, value);
    }

    // ---------------------------------------------------------------------
    // POWER + CLOCK (0x40000000)
    // ---------------------------------------------------------------------
    public class R1_PowerClock : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        private readonly IMachine machine;
        private readonly Dictionary<long, uint> regs = new Dictionary<long, uint>();
        private uint intenset;
        private uint eventsHfclkStarted;
        private uint eventsLfclkStarted;
        private uint eventsDone;
        private uint resetreas = 0;
        public GPIO IRQ { get; } = new GPIO();

        public R1_PowerClock(IMachine machine)
        {
            this.machine = machine;
            Reset();
            regs.Clear();
            resetreas = 0;
        }

        // Renode resets the machine on the firmware's SYSRESETREQ. A soft reset keeps GPREGRET
        // and GPREGRET2 and adds SREQ to RESETREAS; the constructor clears them for power-on.
        public void Reset()
        {
            var gpregret = GetReg(Gpregret);
            var gpregret2 = GetReg(Gpregret2);
            regs.Clear();
            regs[Gpregret] = gpregret;
            regs[Gpregret2] = gpregret2;
            intenset = 0;
            eventsHfclkStarted = 0;
            eventsLfclkStarted = 0;
            eventsDone = 0;
            resetreas |= ResetreasSreq;
            IRQ.Set(false);
        }

        public long Size => 0x1000;

        private const long Gpregret = 0x51C;
        private const long Gpregret2 = 0x520;
        private const uint ResetreasSreq = 1u << 2;
        private const ulong RamBase = 0x20000000;
        private const int RamSize = 0x40000;
        // What a soft reset keeps, held across a snapshot Load: statics belong to the Renode
        // process, not to the emulation that Load replaces.
        private static uint[] heldRegisters;
        private static byte[] heldRam;

        // Called before the adapter loads the boot snapshot for a firmware SYSRESETREQ, after
        // Renode's machine reset, so the registers already read as a soft reset left them.
        public void HoldForSoftReset()
        {
            heldRegisters = new[] { resetreas, GetReg(Gpregret), GetReg(Gpregret2) };
            heldRam = machine.GetSystemBus(this).ReadBytes(RamBase, RamSize);
        }

        // Called after the Load: RAM, GPREGRET and GPREGRET2 as they were, and RESETREAS with
        // SREQ added, as an nRF52840 has them after a soft reset.
        public void ApplySoftReset()
        {
            if(heldRegisters == null) return;
            resetreas = heldRegisters[0];
            regs[Gpregret] = heldRegisters[1];
            regs[Gpregret2] = heldRegisters[2];
            machine.GetSystemBus(this).WriteBytes(heldRam, RamBase);
            heldRegisters = null;
            heldRam = null;
        }

        private uint GetReg(long o)
        {
            uint v;
            return regs.TryGetValue(o, out v) ? v : 0;
        }

        private void TriggerEvent(long eventOffset, ref uint ev, int bit)
        {
            ev = 1;
            if((intenset & (1u << bit)) != 0) IRQ.Set(true);
        }

        public uint ReadDoubleWord(long offset)
        {
            switch(offset)
            {
                case 0x100: return eventsHfclkStarted;
                case 0x104: return eventsLfclkStarted;
                case 0x10C: return eventsDone;
                case 0x304: return 0; // INTENCLR reads zero
                case 0x308: return intenset;
                case 0x400: return resetreas;
                case 0x408: return eventsHfclkStarted; // HFCLKRUN
                case 0x40C: return 0x00010001; // HFCLKSTAT: STATE=Running, SRC=Xtal
                case 0x414: return eventsLfclkStarted; // LFCLKRUN
                case 0x418: return 0x00010001; // LFCLKSTAT: STATE=Running, SRC=LFXO
                case 0x41C: return GetReg(0x424); // LFCLKSRCCOPY
                case 0x578: return GetReg(0x578); // DCDCEN
                default: return GetReg(offset);
            }
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            switch(offset)
            {
                case 0x000: // TASKS_HFCLKSTART
                    if((value & 1) != 0)
                    {
                        TriggerEvent(0x100, ref eventsHfclkStarted, 0);
                        this.Log(LogLevel.Debug, "HCLOCK HFCLK start");
                    }
                    break;
                case 0x004:
                    eventsHfclkStarted = 0;
                    break;
                case 0x008: // TASKS_LFCLKSTART
                    if((value & 1) != 0)
                    {
                        TriggerEvent(0x104, ref eventsLfclkStarted, 1);
                        this.Log(LogLevel.Debug, "HCLOCK LFCLK start");
                    }
                    break;
                case 0x00C:
                    eventsLfclkStarted = 0;
                    break;
                case 0x100:
                    eventsHfclkStarted = value & 1;
                    if(eventsHfclkStarted == 0 && eventsLfclkStarted == 0) IRQ.Set(false);
                    break;
                case 0x104:
                    eventsLfclkStarted = value & 1;
                    if(eventsHfclkStarted == 0 && eventsLfclkStarted == 0) IRQ.Set(false);
                    break;
                case 0x10C:
                    eventsDone = value & 1;
                    break;
                case 0x304:
                    intenset &= ~value;
                    IRQ.Set(false);
                    break;
                case 0x308:
                    intenset |= value;
                    if(((intenset & 1) != 0 && eventsHfclkStarted != 0) || ((intenset & 2) != 0 && eventsLfclkStarted != 0)) IRQ.Set(true);
                    break;
                case 0x400: // RESETREAS write-one-to-clear
                    resetreas &= ~value;
                    break;
                default:
                    regs[offset] = value;
                    break;
            }
        }

        public ushort ReadWord(long offset) => (ushort)ReadDoubleWord(offset);
        public byte ReadByte(long offset) => (byte)ReadDoubleWord(offset);
        public void WriteWord(long offset, ushort value) => WriteDoubleWord(offset, value);
        public void WriteByte(long offset, byte value) => WriteDoubleWord(offset, value);
    }

    // ---------------------------------------------------------------------
    // Simple MMIO register stubs with event/IRQ behavior
    // ---------------------------------------------------------------------
    public class R1_SimplePeripheral : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        protected readonly IMachine machine;
        protected readonly string name;
        protected readonly long size;
        protected readonly Dictionary<long, uint> regs = new Dictionary<long, uint>();
        private readonly Dictionary<long, int> eventBits = new Dictionary<long, int>();
        protected uint intenset;
        public GPIO IRQ { get; } = new GPIO();

        public R1_SimplePeripheral(IMachine machine, string name = "p", long size = 0x1000)
        {
            this.machine = machine;
            this.name = name;
            this.size = size;
        }

        public virtual void Reset()
        {
            regs.Clear();
            intenset = 0;
            IRQ.Set(false);
        }
        public long Size => size;

        protected void MapEvent(long taskOffset, long eventOffset, int bit)
        {
            eventBits[taskOffset] = bit;
            if(!regs.ContainsKey(eventOffset)) regs[eventOffset] = 0;
        }

        protected uint GetReg(long offset)
        {
            uint v;
            return regs.TryGetValue(offset, out v) ? v : 0;
        }

        protected void SetEvent(long eventOffset, int bit, bool state)
        {
            regs[eventOffset] = state ? 1u : 0u;
            UpdateIrq();
        }

        protected void UpdateIrq()
        {
            foreach(var kv in eventBits)
            {
                // Event registers are stored at eventOffset; task->event mapping done by convention below.
            }
        }

        public virtual uint ReadDoubleWord(long offset)
        {
            return GetReg(offset);
        }

        public virtual void WriteDoubleWord(long offset, uint value)
        {
            // Default register-file semantics; subclasses override special registers.
            regs[offset] = value;
        }

        public ushort ReadWord(long offset) => (ushort)ReadDoubleWord(offset);
        public byte ReadByte(long offset) => (byte)ReadDoubleWord(offset);
        public void WriteWord(long offset, ushort value) => WriteDoubleWord(offset, value);
        public void WriteByte(long offset, byte value) => WriteDoubleWord(offset, value);
    }

    // YHM2710 PMIC behind the firmware's device_stacmd single-wire transport.
    // The firmware command layer uses command bytes as small register indices:
    //   0..3 = configuration writes, 1 = control/status read-modify-write,
    //   6 = charger/status, 8 = chip ID (0xA0).
    public class R1_Yhm2710
    {
        private readonly byte[] regs = new byte[256];
        public long Reads { get; private set; }
        public long Writes { get; private set; }
        public byte LastReadCommand { get; private set; }
        public byte LastWriteCommand { get; private set; }

        public R1_Yhm2710()
        {
            Reset();
        }

        public void Reset()
        {
            for(var i = 0; i < regs.Length; i++) regs[i] = 0;
            regs[8] = 0xA0; // YHM2710 chip ID expected by YHM2710_init
            regs[6] = NOT_CHARGING;
        }

        public void SetCharging(bool value)
        {
            regs[6] = value ? CHARGING : NOT_CHARGING;
        }

        public byte[] ReadCommand(byte cmd, int len)
        {
            Reads++;
            LastReadCommand = cmd;
            if(len < 0) len = 0;
            var data = new byte[len];
            for(var i = 0; i < len; i++) data[i] = regs[(byte)(cmd + i)];
            return data;
        }

        public void WriteCommand(byte cmd, byte[] data)
        {
            Writes++;
            LastWriteCommand = cmd;
            for(var i = 0; i < data.Length; i++) regs[(byte)(cmd + i)] = data[i];
        }

        public void SetRegister(byte cmd, byte value) { regs[cmd] = value; }
        public byte GetRegister(byte cmd) { return regs[cmd]; }

        private const byte NOT_CHARGING = 0x00, CHARGING = 0xC0; // charger state, register 6 bits 7:6
    }

    public class R1_Temp : R1_SimplePeripheral
    {
        public R1_Temp(IMachine machine) : base(machine, "TEMP", 0x1000) { }
        public override uint ReadDoubleWord(long offset)
        {
            if(offset == 0x508) return 146; // 36.5 C in 0.25 C units
            return base.ReadDoubleWord(offset);
        }
        public override void WriteDoubleWord(long offset, uint value)
        {
            if(offset == 0x000 && (value & 1) != 0)
            {
                regs[0x100] = 1; // EVENTS_DATARDY
                IRQ.Set(((intenset & 1) != 0));
                this.Log(LogLevel.Debug, "R1TEMP|start");
                return;
            }
            if(offset == 0x100) { regs[0x100] = 0; IRQ.Set(false); return; }
            if(offset == 0x304) { intenset |= value; return; }
            if(offset == 0x308) { intenset &= ~value; return; }
            base.WriteDoubleWord(offset, value);
        }
    }

    public class R1_Saadc : R1_SimplePeripheral
    {
        // Event registers in INTEN bit order: STARTED, END, DONE, RESULTDONE, CALIBRATEDONE, STOPPED.
        private static readonly long[] Events = { 0x100, 0x104, 0x108, 0x10C, 0x110, 0x114 };

        public R1_Saadc(IMachine machine) : base(machine, "SAADC", 0x1000) { }

        // Conversion result for the battery on AIN5. The firmware reads 872788/499000 mV per code, so
        // 2350 is a 4.11 V cell. Below 3350 mV it powers the ring off after ten readings.
        public ushort BatteryCode { get; set; } = 2350;

        public override uint ReadDoubleWord(long offset)
        {
            switch(offset)
            {
                case 0x400: return 0; // STATUS: Ready, no conversion in progress
                default: return base.ReadDoubleWord(offset);
            }
        }
        public override void WriteDoubleWord(long offset, uint value)
        {
            switch(offset)
            {
                case 0x000: // TASKS_START: take RESULT.PTR and RESULT.MAXCNT for a new buffer
                    regs[0x634] = 0;
                    Raise(0x100);
                    return;
                case 0x004: // TASKS_SAMPLE
                    Sample();
                    return;
                case 0x008: // TASKS_STOP: ends any conversion and writes nothing to RAM
                    Raise(0x114);
                    return;
                case 0x300: intenset = value; UpdateIrq(); return;
                case 0x304: intenset |= value; UpdateIrq(); return;
                case 0x308: intenset &= ~value; UpdateIrq(); return;
            }
            if(Array.IndexOf(Events, offset) >= 0)
            {
                regs[offset] = value & 1;
                UpdateIrq();
                return;
            }
            base.WriteDoubleWord(offset, value);
        }

        // One conversion of the one enabled channel, stored at the next RESULT.PTR slot.
        private void Sample()
        {
            var ptr = (ulong)GetReg(0x62C);
            var maxcnt = GetReg(0x630);
            var amount = GetReg(0x634);
            if(ptr != 0 && amount < maxcnt)
            {
                var raw = BatteryCode;              // the firmware samples only the battery (CH0, 12 bit)
                machine.GetSystemBus(this).WriteBytes(new[] { (byte)raw, (byte)(raw >> 8) }, ptr + amount * 2);
                regs[0x634] = ++amount;
                this.Log(LogLevel.Debug, "R1SAADC|sample|ptr=0x{0:X}|amount={1}|maxcnt={2}", ptr, amount, maxcnt);
            }
            regs[0x108] = 1; // EVENTS_DONE
            regs[0x10C] = 1; // EVENTS_RESULTDONE
            if(amount >= maxcnt) regs[0x104] = 1; // EVENTS_END: the buffer is full
            UpdateIrq();
        }

        private void Raise(long eventOffset)
        {
            regs[eventOffset] = 1;
            UpdateIrq();
        }

        private void UpdateIrq()
        {
            var pending = false;
            for(var bit = 0; bit < Events.Length; bit++)
            {
                pending |= GetReg(Events[bit]) != 0 && (intenset & (1u << bit)) != 0;
            }
            IRQ.Set(pending);
        }
    }

    public class R1_Nfct : R1_SimplePeripheral
    {
        public R1_Nfct(IMachine machine) : base(machine, "NFCT", 0x1000) { }
    }

    public class R1_Ccm : R1_SimplePeripheral
    {
        public R1_Ccm(IMachine machine) : base(machine, "CCM", 0x1000) { }
    }

    public class R1_Pwm : R1_SimplePeripheral
    {
        public R1_Pwm(IMachine machine) : base(machine, "PWM", 0x1000) { }
    }

    // The FreeRTOS tick handler compares COUNTER with its own tick count and steps the difference
    // modulo 2^24. Stock NRF52840_RTC times TICK, COUNTER and each COMPARE separately, so TICK can
    // outrun COUNTER and the handler then steps 16 million ticks. Here every event is an
    // increment of the one counter.
    public class R1_Rtc : IDoubleWordPeripheral, IKnownSize, INRFEventProvider
    {
        private const uint CounterMask = 0xFFFFFF;
        private const uint OverflowTrigger = 0xFFFFF0;
        private const ulong LowFrequencyClock = 32768;
        private const int EventsBase = 0x100;
        private const int TickEvent = 0;
        private const int OverflowEvent = 1;
        private const int FirstCompareEvent = 16;

        private readonly IClockSource clockSource;
        private readonly uint[] compare;
        private readonly uint eventMask;
        private uint counterAtAlarm;
        private uint prescaler;
        private uint pending;
        private uint interruptEnable;
        private uint eventEnable;

        public R1_Rtc(IMachine machine, int numberOfEvents)
        {
            IRQ = new GPIO();
            clockSource = machine.ClockSource;
            compare = new uint[numberOfEvents];
            eventMask = 1u << TickEvent | 1u << OverflowEvent | ((1u << numberOfEvents) - 1) << FirstCompareEvent;
            clockSource.AddClockEntry(new ClockEntry(CounterMask + 1ul, LowFrequencyClock, OnAlarm, this, "counter", enabled: false));
        }

        public GPIO IRQ { get; }
        public long Size => 0x1000;
        public event Action<uint> EventTriggered;

        public void Reset()
        {
            Array.Clear(compare, 0, compare.Length);
            counterAtAlarm = 0;
            prescaler = 0;
            pending = 0;
            interruptEnable = 0;
            eventEnable = 0;
            clockSource.ExchangeClockEntryWith(OnAlarm, entry => entry.With(period: CounterMask + 1ul, frequency: LowFrequencyClock, value: 0, enabled: false));
            IRQ.Unset();
        }

        public uint ReadDoubleWord(long offset)
        {
            if(TryGetEvent(offset, out var id)) return pending >> id & 1;
            if(TryGetCompare(offset, out var channel)) return compare[channel];
            switch(offset)
            {
                case 0x304: case 0x308: return interruptEnable;
                case 0x340: case 0x344: case 0x348: return eventEnable;
                case 0x504: return Counter;
                case 0x508: return prescaler;
                default: return 0;
            }
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            if(TryGetEvent(offset, out var id))
            {
                pending = value == 0 ? pending & ~(1u << id) : pending | 1u << id;
                UpdateInterrupt();
                return;
            }
            if(TryGetCompare(offset, out var channel))
            {
                Reprogram(() => compare[channel] = value & CounterMask);
                return;
            }
            switch(offset)
            {
                case 0x000: if(value != 0) SetRunning(true); break;
                case 0x004: if(value != 0) SetRunning(false); break;
                case 0x008: if(value != 0) Reprogram(() => counterAtAlarm = 0); break;
                case 0x00C: if(value != 0) Reprogram(() => counterAtAlarm = OverflowTrigger); break;
                case 0x304: Reprogram(() => interruptEnable |= value & eventMask); break;
                case 0x308: Reprogram(() => interruptEnable &= ~value); break;
                case 0x340: Reprogram(() => eventEnable = value & eventMask); break;
                case 0x344: Reprogram(() => eventEnable |= value & eventMask); break;
                case 0x348: Reprogram(() => eventEnable &= ~value); break;
                case 0x508:
                    prescaler = value & 0xFFF;
                    clockSource.ExchangeClockEntryWith(OnAlarm, entry => entry.With(frequency: LowFrequencyClock / (prescaler + 1)));
                    break;
            }
            UpdateInterrupt();
        }

        private uint Counter
        {
            get
            {
                var value = 0u;
                clockSource.GetClockEntryInLockContext(OnAlarm, entry => value = CounterAt(entry));
                return value;
            }
        }

        private uint CounterAt(ClockEntry entry) => (uint)(counterAtAlarm + entry.Value) & CounterMask;

        private void SetRunning(bool running)
        {
            clockSource.ExchangeClockEntryWith(OnAlarm, entry => entry.With(enabled: running));
        }

        // Carries the elapsed count over, applies the change, and sleeps until the next increment
        // that raises an enabled event.
        private void Reprogram(Action change)
        {
            clockSource.ExchangeClockEntryWith(OnAlarm, entry =>
            {
                counterAtAlarm = CounterAt(entry);
                change();
                return entry.With(period: IncrementsToNextEvent(), value: 0);
            });
            if(EmulationManager.Instance.CurrentEmulation.TryGetExecutionContext(out _, out var cpu))
            {
                (cpu as IControllableCPU)?.RequestReturn();
            }
        }

        private ulong IncrementsToNextEvent()
        {
            var enabled = interruptEnable | eventEnable;
            if((enabled & 1u << TickEvent) != 0) return 1;
            var next = CounterMask + 1ul - counterAtAlarm;
            for(var i = 0; i < compare.Length; i++)
            {
                if((enabled & 1u << (FirstCompareEvent + i)) == 0) continue;
                var distance = (compare[i] - counterAtAlarm) & CounterMask;
                if(distance != 0) next = Math.Min(next, distance);
            }
            return next;
        }

        private void OnAlarm()
        {
            clockSource.ExchangeClockEntryWith(OnAlarm, entry =>
            {
                counterAtAlarm = (uint)(counterAtAlarm + entry.Period) & CounterMask;
                return entry.With(period: IncrementsToNextEvent(), value: 0);
            });
            Raise(TickEvent);
            if(counterAtAlarm == 0) Raise(OverflowEvent);
            for(var i = 0; i < compare.Length; i++)
            {
                if(compare[i] == counterAtAlarm) Raise(FirstCompareEvent + i);
            }
            UpdateInterrupt();
        }

        private void Raise(int id)
        {
            var bit = 1u << id;
            if(((interruptEnable | eventEnable) & bit) == 0) return;
            pending |= bit;
            if((eventEnable & bit) != 0) EventTriggered?.Invoke((uint)(EventsBase + id * 4));
        }

        private void UpdateInterrupt() => IRQ.Set((pending & interruptEnable) != 0);

        private bool TryGetEvent(long offset, out int id)
        {
            id = (int)(offset - EventsBase) / 4;
            return offset >= EventsBase && id < 32 && (eventMask >> id & 1) != 0;
        }

        private bool TryGetCompare(long offset, out int channel)
        {
            channel = (int)(offset - 0x540) / 4;
            return offset >= 0x540 && channel < compare.Length;
        }
    }

    // The touch driver uses GPIO SENSE_LOW and nrfx_gpiote's port-event path.
    // Stock Renode raises DETECT but leaves LATCH hardwired to zero, which hides
    // the pin that requested the interrupt from the shipped firmware.
    // idleHighPin is the active-low input of the port that has a pull-up: the touch controller's
    // ready line P0.17, and the PMIC's charging line P1.01.
    public class R1_Gpio : NRF52840_GPIO, IDoubleWordPeripheral
    {
        private uint latch;
        private bool idleHighPinLevel = true;

        public R1_Gpio(IMachine machine, int idleHighPin) : base(machine)
        {
            IdleHighPin = idleHighPin;
            Pins[idleHighPin].DefaultValue = true;
            State[idleHighPin] = true;
        }

        public int IdleHighPin { get; }

        public override void Reset()
        {
            base.Reset();
            latch = 0;
            Pins[IdleHighPin].DefaultValue = true;
            State[IdleHighPin] = true;
        }

        public override void OnGPIO(int number, bool value)
        {
            base.OnGPIO(number, value);
            if(number == IdleHighPin) idleHighPinLevel = value;
            if(CheckPinNumber(number) && Pins[number].IsSensing)
            {
                latch |= 1u << number;
            }
        }

        public void SetPinLevel(int pin, bool value)
        {
            OnGPIO(pin, value);
        }

        public new uint ReadDoubleWord(long offset)
        {
            if(offset == 0x20) return latch;
            var value = base.ReadDoubleWord(offset);
            // Stock GPIO forgets the outside level of a pin the firmware configures again.
            if(offset == 0x10 && (base.ReadDoubleWord(0x14) & (1u << IdleHighPin)) == 0)
            {
                value = value & ~(1u << IdleHighPin) | (idleHighPinLevel ? 1u << IdleHighPin : 0);
            }
            return value;
        }

        public new void WriteDoubleWord(long offset, uint value)
        {
            if(offset == 0x20)
            {
                latch &= ~value;
                return;
            }
            base.WriteDoubleWord(offset, value);
        }
    }

    // ---------------------------------------------------------------------
    // nRF52840 TWIM (I2C master, EasyDMA) with register-compatible shim
    // ---------------------------------------------------------------------
    public class R1_Twim : SimpleContainer<II2CPeripheral>, IDoubleWordPeripheral, IKnownSize
    {
        private static int nextInstanceId = 1;
        private readonly int instanceId = nextInstanceId++;
        private int traceWrites;
        private readonly IMachine machine;
        private readonly GPIO irq = new GPIO();
        private readonly Dictionary<long, int> loggedOffsets = new Dictionary<long, int>();
        private bool enabled;
        private uint pselScl, pselSda, frequency;
        private uint address;
        private uint rxdPtr, rxdMaxCnt, rxdAmount;
        private uint txdPtr, txdMaxCnt, txdAmount;
        private uint shorts;
        private uint inten;
        private uint errorSrc;
        private readonly Dictionary<long, uint> eventRegs = new Dictionary<long, uint>();
        private static readonly long[] EventOffsets = { 0x104, 0x108, 0x148, 0x14C, 0x150, 0x15C, 0x160, 0x124, 0x138, 0x13C };
        private static readonly int[] EventBits = { 0, 1, 2, 3, 4, 5, 6, 4, 5, 6 };

        public R1_Twim(IMachine machine) : base(machine)
        {
            this.machine = machine;
            foreach(var o in EventOffsets) eventRegs[o] = 0;
        }

        public GPIO IRQ => irq;
        public long Size => 0x1000;

        public override void Reset()
        {
            enabled = false; pselScl = pselSda = frequency = address = 0;
            rxdPtr = rxdMaxCnt = rxdAmount = txdPtr = txdMaxCnt = txdAmount = 0;
            shorts = inten = errorSrc = 0;
            foreach(var o in EventOffsets) eventRegs[o] = 0;
            irq.Unset();
        }

        private ulong CurrentPc()
        {
            try
            {
                foreach(var c in machine.SystemBus.GetCPUs())
                {
                    var g = c as Antmicro.Renode.Peripherals.CPU.ICpuSupportingGdb;
                    if(g != null) return g.PC.RawValue;
                }
            }
            catch { }
            return 0;
        }

        private void LogOnce(long offset, uint value, string kind)
        {
            int n;
            var key = offset & 0x7FFFFFFF;
            loggedOffsets.TryGetValue(key, out n);
            if(n < 12)
            {
                loggedOffsets[key] = n + 1;
                this.Log(LogLevel.Info, "R1TWIM|reg|{0}|0x{1:X3}|val=0x{2:X}|pc=0x{3:X}", kind, offset & 0x7FFFFFFF, value, CurrentPc());
            }
        }

        private void SetEvent(long offset)
        {
            if(eventRegs.ContainsKey(offset)) eventRegs[offset] = 1;
            UpdateIrq();
        }

        private void UpdateIrq()
        {
            var anyEvent = false;
            foreach(var kv in eventRegs) if(kv.Value != 0) { anyEvent = true; break; }
            var pending = anyEvent && (inten & 0x19C0202u) != 0;
            if(pending) irq.Set(); else irq.Unset();
        }

        private bool FindPeripheral(uint addr, out II2CPeripheral peripheral)
        {
            peripheral = null;
            foreach(var child in Children)
            {
                var a = (uint)child.RegistrationPoint.Address;
                if(a == addr)
                {
                    peripheral = child.Peripheral;
                    return true;
                }
            }
            var shifted = addr >> 1;
            if(shifted != addr)
            {
                foreach(var child in Children)
                {
                    var a = (uint)child.RegistrationPoint.Address;
                    if(a == shifted)
                    {
                        peripheral = child.Peripheral;
                        return true;
                    }
                }
            }
            return false;
        }

        private static readonly bool TraceTwim = Environment.GetEnvironmentVariable("R1_TRACE_TWIM") == "1";

        private void StartTx()
        {
            var bytes = new byte[txdMaxCnt];
            if(bytes.Length > 0 && txdPtr >= 0x20000000 && txdPtr < 0x20080000)
            {
                try { bytes = machine.GetSystemBus(this).ReadBytes(txdPtr, bytes.Length); }
                catch { this.Log(LogLevel.Warning, "R1TWIM|tx_read_failed|0x{0:X}", txdPtr); }
            }
            II2CPeripheral dev;
            var found = FindPeripheral(address, out dev);
            this.Log(LogLevel.Info, "R1TWIM|tx|addr=0x{0:X2}|len={1}|data={2}|found={3}", address, bytes.Length, BitConverter.ToString(bytes).Replace("-", ""), found);
            if(TraceTwim) R1_Trace.Add(string.Format("R1LOGS|DBG|twim{0}|tx|addr=0x{1:X2}|data={2}|found={3}", instanceId, address, BitConverter.ToString(bytes).Replace("-", ""), found));
            if(found)
            {
                dev.Write(bytes);
                txdAmount = (uint)bytes.Length;
                SetEvent(0x150); SetEvent(0x124); // TXSTARTED
                if(shorts != 0) { /* shortcuts not required for basic transactions */ }
                SetEvent(0x160); SetEvent(0x13C); // LASTTX
                dev.FinishTransmission();
                SetEvent(0x104); // STOPPED
            }
            else
            {
                errorSrc |= 1; // address NACK
                if(TraceTwim) R1_Trace.Add(string.Format("R1LOGS|DBG|twim{0}|tx_nack|addr=0x{1:X2}|len={2}", instanceId, address, bytes.Length));
                SetEvent(0x108); // ERROR
                SetEvent(0x100);
            }
        }

        private void StartRx()
        {
            II2CPeripheral dev;
            var found = FindPeripheral(address, out dev);
            if(found)
            {
                var count = rxdMaxCnt == 0 ? 1u : rxdMaxCnt;
                var data = dev.Read((int)count);
                rxdAmount = (uint)data.Length;
                if(rxdPtr >= 0x20000000 && rxdPtr < 0x20080000)
                {
                    try { machine.GetSystemBus(this).WriteBytes(data, rxdPtr); }
                    catch { this.Log(LogLevel.Warning, "R1TWIM|rx_write_failed|0x{0:X}", rxdPtr); }
                }
                dev.FinishTransmission();
                this.Log(LogLevel.Info, "R1TWIM|rx|addr=0x{0:X2}|len={1}|data={2}", address, data.Length, BitConverter.ToString(data).Replace("-", ""));
                if(TraceTwim) R1_Trace.Add(string.Format("R1LOGS|DBG|twim{0}|rx|addr=0x{1:X2}|data={2}", instanceId, address, BitConverter.ToString(data).Replace("-", "")));
                SetEvent(0x14C); // RXSTARTED
                SetEvent(0x15C); SetEvent(0x138); // LASTRX
                SetEvent(0x104); // STOPPED
            }
            else
            {
                errorSrc |= 1;
                this.Log(LogLevel.Info, "R1TWIM|rx_nack|addr=0x{0:X2}|len={1}", address, rxdMaxCnt);
                if(TraceTwim) R1_Trace.Add(string.Format("R1LOGS|DBG|twim{0}|rx_nack|addr=0x{1:X2}|len={2}", instanceId, address, rxdMaxCnt));
                SetEvent(0x104);
                SetEvent(0x100);
            }
        }

        public uint ReadDoubleWord(long offset)
        {
            if(eventRegs.ContainsKey(offset))
            {
                LogOnce(offset | 0x800000, eventRegs[offset], "event_read");
                return eventRegs[offset];
            }
            switch(offset)
            {
                case 0x200: return shorts;
                case 0x300: return inten;
                case 0x304: return inten;
                case 0x308: return inten;
                case 0x4C4: return errorSrc;
                case 0x500: return enabled ? 6u : 0u;
                case 0x508: return pselScl;
                case 0x50C: return pselSda;
                case 0x524: case 0x510: return frequency;
                case 0x534: return rxdPtr;
                case 0x538: return rxdMaxCnt;
                case 0x53C: return rxdAmount;
                case 0x544: return txdPtr;
                case 0x548: return txdMaxCnt;
                case 0x54C: return txdAmount;
                case 0x588: case 0x550: return address;
                default:
                    LogOnce(offset, 0, "read_unhandled");
                    return 0;
            }
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            if(traceWrites < 120)
            {
                traceWrites++;
            }
            if(eventRegs.ContainsKey(offset))
            {
                if(value == 0) eventRegs[offset] = 0; // nRF event clear: write 0
                UpdateIrq();
                return;
            }
            switch(offset)
            {
                case 0x000: // TASKS_STARTRX
                    if(value != 0) LogOnce(offset, value, "task_startrx");
                    if(value != 0 && enabled) StartRx();
                    break;
                case 0x008: // TASKS_STARTTX
                    if(value != 0) LogOnce(offset, value, "task_starttx");
                    if(value != 0 && enabled) StartTx();
                    break;
                case 0x014: // TASKS_STOP
                    if(value != 0) { SetEvent(0x104); }
                    break;
                case 0x01C: // TASKS_SUSPEND
                    if(value != 0) SetEvent(0x148);
                    break;
                case 0x020: // TASKS_RESUME
                    break;
                case 0x004: // some nRF maps alias TASKS_STARTTX here
                    if(value != 0 && enabled) StartTx();
                    break;
                case 0x200: shorts = value; LogOnce(offset, value, "shorts"); break;
                case 0x300: inten = value; LogOnce(offset, value, "inten"); UpdateIrq(); break;
                case 0x304: inten |= value; LogOnce(offset, value, "intenset"); UpdateIrq(); break;
                case 0x308: inten &= ~value; LogOnce(offset, value, "intenclr"); UpdateIrq(); break;
                case 0x4C4: errorSrc &= ~value; break;
                case 0x500:
                    enabled = (value == 6 || value == 1 || value == 3);
                    LogOnce(offset, value, "enable");
                    break;
                case 0x508: pselScl = value; LogOnce(offset, value, "psel_scl"); break;
                case 0x50C: pselSda = value; LogOnce(offset, value, "psel_sda"); break;
                case 0x510: case 0x524: frequency = value; LogOnce(offset, value, "freq"); break;
                case 0x534: rxdPtr = value; LogOnce(offset, value, "rxd_ptr"); break;
                case 0x538: rxdMaxCnt = value; LogOnce(offset, value, "rxd_max"); break;
                case 0x53C: rxdAmount = value; break;
                case 0x544: txdPtr = value; LogOnce(offset, value, "txd_ptr"); break;
                case 0x548: txdMaxCnt = value; LogOnce(offset, value, "txd_max"); break;
                case 0x54C: txdAmount = value; break;
                case 0x588: address = value & 0x7F; LogOnce(offset, value, "address"); break;
                default:
                    LogOnce(offset, value, "unhandled");
                    break;
            }
        }
    }

}
