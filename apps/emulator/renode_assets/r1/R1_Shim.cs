// SoftDevice SVC shim, bootloader callable-table install, and log capture
// for running the unmodified Even R1 application image.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

using Antmicro.Migrant.Hooks;
using Antmicro.Renode.Core;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.CPU;
using Antmicro.Renode.Peripherals.I2C;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.Miscellaneous
{
    public class R1_Shim : IDoubleWordPeripheral, IWordPeripheral, IBytePeripheral, IKnownSize
    {
        private readonly IMachine machine;
        private readonly List<byte[]> bleEvents = new List<byte[]>();
        private readonly Queue<uint> socEvents = new Queue<uint>();
        private readonly List<string> notifications = new List<string>();
        private readonly List<string> firmwareLogs = new List<string>();
        private readonly Dictionary<uint, uint> bleValues = new Dictionary<uint, uint>();
        private readonly Dictionary<ushort, byte[]> gattValues = new Dictionary<ushort, byte[]>();
        private readonly Dictionary<ushort, ushort> gattCccdByValue = new Dictionary<ushort, ushort>();
        private readonly List<string> hvxEntries = new List<string>();
        private readonly StringBuilder deviceName = new StringBuilder();
        private readonly BitBangBus[] bitBangBuses = new BitBangBus[4];
        private readonly R1_Yhm2710 pmic = new R1_Yhm2710();
        private readonly R1_Gh3x2x gh3;
        private readonly R1_Gxt310x gxt0;
        private readonly R1_Gxt310x gxt2;
        private ulong hooksInstalled;
        private uint vectorBase;
        public const uint BlAddr = 0xF8000;
        // The FreeRTOS tickless idle (vPortSuppressTicksAndSleep) calls sd_app_evt_wait at
        // EvtWaitSvc. The real SoftDevice sleeps until an interrupt is pending, enabled or not.
        // The firmware's own no-SoftDevice branch at WfeUntilPending does exactly that
        // (WFE until NVIC ISPR0|ISPR1 != 0) and rejoins the same continuation, so the SVC
        // jumps there instead of returning at once and spinning the idle loop at full MIPS.
        // Firmware without a WFE at that address gets the plain return.
        private ulong EvtWaitSvc => (release251 ? 0x9BE46u : 0x9AC16u);
        private ulong WfeUntilPending => (release251 ? 0x9BE50u : 0x9AC20u);
        private const ushort Wfe = 0xBF20;
        private readonly int[] svcCounts = new int[256];
        private bool installed;
        private ushort nextGattServiceHandle = 0x0010;
        private ushort nextGattCharHandle = 0x0012;
        private byte nextUuidType = 1;

        public R1_Shim(IMachine machine)
        {
            this.machine = machine;
            bitBangBuses[0] = new BitBangBus(2, 0x20007698, machine);
            bitBangBuses[1] = new BitBangBus(3, 0x20007708, machine);
            bitBangBuses[2] = new BitBangBus(4, 0x20007778, machine);
            bitBangBuses[3] = new BitBangBus(5, 0x200077e8, machine);
            gxt0 = new R1_Gxt310x("gxt310x0");
            gxt2 = new R1_Gxt310x("gxt310x2");
            bitBangBuses[0].AddDevice(0x48, gxt0);
            bitBangBuses[0].AddDevice(0x4A, gxt2);
            gh3 = new R1_Gh3x2x("gh3x2x");
            bitBangBuses[2].AddDevice(0x14, gh3);
            var st25 = new R1_ConstRegDevice("st25dv", 0, true);
            st25.SetRegister(0x0017, 0x50);
            bitBangBuses[3].AddDevice(0x57, st25);
            vectorBase = 0x27000;
            this.Log(LogLevel.Info, "R1SHIM|created");
        }

        private const uint ResetStub = 0x8;
        private bool systemResetReported;

        private void ResetStubHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(systemResetReported) return;
            systemResetReported = true;
            firmwareLogs.Add("R1LOGS|system_reset");
            this.Log(LogLevel.Info, "R1SHIM|system_reset");
        }

        public long Size => 0x1000;
        public void Reset()
        {
            vectorBase = 0x27000;
        }

        // A snapshot Load rebuilds the peripherals from the boot snapshot, but static fields
        // belong to the process and keep what the run before the Load put there.
        [PostDeserialization]
        private void ClearProcessState()
        {
            R1_Trace.Clear();
            bbHookCalls = 0;
            bbEdges = 0;
            bbHookTicks = 0;
        }

        public uint ReadDoubleWord(long offset)
        {
            switch(offset)
            {
                case 0x00: return 0x52314354; // "R1CT"
                case 0x04: return (uint)(bleEvents.Count & 0xFFFF) | ((uint)(notifications.Count & 0xFFFF) << 16);
                case 0x08: return vectorBase;
                default: return 0;
            }
        }
        public ushort ReadWord(long offset) => (ushort)ReadDoubleWord(offset);
        public byte ReadByte(long offset) => (byte)ReadDoubleWord(offset);
        public void WriteDoubleWord(long offset, uint value) { }
        public void WriteWord(long offset, ushort value) { }
        public void WriteByte(long offset, byte value) { }

        // ---- monitor-callable API -------------------------------------
        public string Ping(string s) { return "R1SHIM:" + s; }

        private int injectedHr;
        private int injectedSpo2;
        private int injectedHrv;
        private bool hrvEventPending;
        private int injectedWear = -1;
        private int injectedTempMilliC = 36500;
        private int injectedSteps = -1;
        private readonly Queue<KeyValuePair<uint, uint>> firmwareActions = new Queue<KeyValuePair<uint, uint>>();
        private bool firmwareActionsRunning;
        private ulong firmwareActionReturnPc;
        private int firmwareActionsCompleted;
        private int touchFramesInjected;
        private int touchIrqCount;
        private int touchReportCount;
        private int touchCallbackCount;
        private R1_Gpio touchGpio;
        private R1_Gpio chargerGpio;
        private const int TouchReadyPin = 17;                  // P0.17
        private const int ChargerStatusPin = 1;                // P1.01, low while the charger runs
        private R1_Iqs7211e touchController;
        private TimeSourceBase masterTimeSource;

        public void SetCharging(bool value)
        {
            pmic.SetCharging(value);
            SetInput(chargerGpio, ChargerStatusPin, !value);
        }

        public void SetInjectedHr(int value) { injectedHr = value; }
        public void SetInjectedSpo2(int value) { injectedSpo2 = value; }
        public void SetInjectedHrv(int value) { injectedHrv = value; if(value > 0) hrvEventPending = true; }
        public void SetInjectedWear(int value)
        {
            injectedWear = value > 0 ? 1 : 0;
            gh3.SetWear(injectedWear);
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x58D55u : 0x57D05u), 0));
        }
        public void SetInjectedTemp(int milliC)
        {
            injectedTempMilliC = milliC;
            gxt0.SetTemperatureMilliC(milliC);
            gxt2.SetTemperatureMilliC(milliC);
            // Run the firmware's own AT^TEMP handler (FUN_00056c64), which samples the
            // modelled GXT310X parts and emits the firmware TEMP logs.
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x57CB5u : 0x56C65u), 0));
        }
        public void SetInjectedSteps(int value)
        {
            injectedSteps = Math.Max(0, value);
            // Run the firmware AT^ACTIVITY_READ handler (FUN_000565e8) against the injected
            // activity totals returned by the hooked FUN_00043ad8 accessor.
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x57639u : 0x565E9u), 0));
        }
        public void AddInjectedSteps(int delta)
        {
            var cur = injectedSteps < 0 ? 0 : injectedSteps;
            SetInjectedSteps(cur + delta);
        }
        public void InjectSleepStart()
        {
            // Firmware sleep live update (FUN_0004e520(1)) logs the sleep candidate.
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x4F3D9u : 0x4E521u), 1));
        }
        public void InjectSleepEnd()
        {
            // Firmware sleep live clear + settlement attempt (FUN_0004e520(0), FUN_0004e7bc).
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x4F3D9u : 0x4E521u), 0));
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x4F675u : 0x4E7BDu), 0));
        }
        public void InjectTouchInit(int enable)
        {
            // Re-run the real controller init, then use the firmware's own AT command
            // to open or close the service and configure P0.17 SENSE_LOW/IRQ6.
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x5F049u : 0x5DF59u), 0));
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x765C5u : 0x74C55u), 0));
            InjectAt("AT^TOUCH_INIT=" + (enable != 0 ? "1" : "0"));
            if(enable != 0 && touchGpio != null) touchGpio.SetPinLevel(TouchReadyPin, true);
            R1_Trace.Add(string.Format("R1LOGS|DBG|touch|init|enable={0}", enable != 0 ? 1 : 0));
        }

        public void InjectTouchFrame(int active, int coord, int signal)
        {
            if(touchController == null || touchGpio == null)
            {
                throw new InvalidOperationException("R1 touch controller or GPIO is unavailable");
            }
            touchController.SetTouchFrame(active != 0, coord, signal);
            touchFramesInjected++;
            SetTouchReady(false);
            R1_Trace.Add(string.Format("R1LOGS|DBG|touch|frame|active={0}|coord={1}|signal={2}", active != 0 ? 1 : 0, coord, signal));
        }

        private void SetTouchReady(bool high)
        {
            SetInput(touchGpio, TouchReadyPin, high);
        }

        private void SetInput(R1_Gpio port, int pin, bool high)
        {
            if(port == null) return;
            port.SetPinLevel(pin, high);
            // Stock GPIO updates DETECT only on an any-sensing transition. Other
            // board pins keep it active, so explicitly publish this pin's new
            // LATCH state as EVENTS_PORT; NVIC and the firmware path stay real.
            machine.GetSystemBus(this).WriteDoubleWord(0x4000617CUL, 1, this);
        }

        public void ReleaseTouchRdy()
        {
            SetTouchReady(true);
        }

        public int GetTouchCallbackCount()
        {
            return touchCallbackCount;
        }

        private void TouchIrqEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            touchIrqCount++;
        }

        private void TouchReportEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            touchReportCount++;
        }

        private void TouchCallbackEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            touchCallbackCount++;
            R1_Trace.Add(string.Format("R1LOGS|DBG|touch|callback|active={0}|coord={1}|mode={2}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 3)));
        }

        private readonly Queue<byte[]> atCommands = new Queue<byte[]>();
        public void InjectAt(string cmd)
        {
            var bytes = System.Text.Encoding.ASCII.GetBytes((cmd ?? "") + "\n");
            atCommands.Enqueue(bytes);
        }
        private void AtReadEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(ReadReg(cpu, 0) != 0 || atCommands.Count == 0) return;
            var maxLen = (int)ReadReg(cpu, 2);
            var buf = ReadReg(cpu, 1);
            if(buf == 0 || maxLen <= 1) return;
            var data = atCommands.Peek();
            if(data.Length > maxLen) return;
            WriteBytes(buf, data);
            atCommands.Dequeue();
            cpu.SetRegister(0, RegisterValue.Create((ulong)data.Length, 32));
            cpu.PC = cpu.GetRegister(14);
        }

        private void TempLogHook(ICpuSupportingGdb cpu, ulong address)
        {
            try
            {
                var fmt = ReadCString(ReadReg(cpu, 0));
                if(fmt.Length == 0) return;
                var r1 = ReadReg(cpu, 1);
                var r2 = ReadReg(cpu, 2);
                var r3 = ReadReg(cpu, 3);
                var sp = (ulong)cpu.GetRegister(13).RawValue;
                var text = FormatLogCore(fmt, (idx) =>
                {
                    if(idx == 0) return r1;
                    if(idx == 1) return r2;
                    if(idx == 2) return r3;
                    return Read32(sp + (ulong)((idx - 3) * 4));
                });
                firmwareLogs.Add(string.Format("R1LOGS|3|{0}", text));
            }
            catch { }
        }

        private void Gh3PumpEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(firmwareActions.Count == 0 || firmwareActionsRunning) return;
            firmwareActionsRunning = true;
            firmwareActionReturnPc = cpu.GetRegister(14).RawValue;
            StartNextFirmwareAction(cpu);
        }

        private void StartNextFirmwareAction(ICpuSupportingGdb cpu)
        {
            var a = firmwareActions.Dequeue();
            cpu.SetRegister(0, RegisterValue.Create((ulong)a.Value, 32));
            cpu.SetRegister(1, RegisterValue.Create(0UL, 32));
            cpu.SetRegister(2, RegisterValue.Create(0UL, 32));
            cpu.SetRegister(3, RegisterValue.Create(0UL, 32));
            cpu.SetRegister(14, RegisterValue.Create(0x2003D201UL, 32));
            cpu.PC = RegisterValue.Create((ulong)a.Key | 1UL, 32);
        }

        private void DeferredActionReturnHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareActionsCompleted++;
            if(firmwareActions.Count > 0)
            {
                StartNextFirmwareAction(cpu);
                return;
            }
            firmwareActionsRunning = false;
            cpu.PC = RegisterValue.Create(firmwareActionReturnPc, 32);
        }

        private void WearStateEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(injectedWear < 0) return;
            cpu.SetRegister(0, RegisterValue.Create((ulong)injectedWear, 32));
            cpu.PC = cpu.GetRegister(14);
        }

        private void WearWireEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(injectedWear < 0) return;
            var mapped = injectedWear == 1 ? 3UL : 1UL;
            cpu.SetRegister(0, RegisterValue.Create(mapped, 32));
            cpu.PC = cpu.GetRegister(14);
        }

        private void ActivityTotalsEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            if(injectedSteps < 0) return;
            var ptr = ReadReg(cpu, 0);
            if(ptr == 0) return;
            var steps = (uint)injectedSteps;
            var allKcal = (uint)(injectedSteps / 20 + 50);
            var b = new byte[8];
            Put32(b, 0, steps);
            Put32(b, 4, allKcal & 0xFFFF);
            WriteBytes(ptr, b);
            cpu.PC = cpu.GetRegister(14);
        }

        private void SensorReadEntryHook(ICpuSupportingGdb cpu, ulong address)
        {
            var type = (int)(ReadReg(cpu, 2) & 0xFF);
            var outPtr = ReadReg(cpu, 0);
            if(outPtr == 0) return;
            if(type == 1 && injectedHr > 0)
            {
                var v = Math.Max(0x29, Math.Min(0xDB, injectedHr));
                var b = new byte[8];
                b[0] = (byte)v;
                WriteBytes(outPtr, b);
                cpu.SetRegister(0, RegisterValue.Create(8UL, 32));
                cpu.PC = cpu.GetRegister(14);
            }
            else if(type == 2 && injectedSpo2 > 0)
            {
                var v = Math.Max(70, Math.Min(100, injectedSpo2));
                var b = new byte[6];
                b[0] = (byte)v;
                WriteBytes(outPtr, b);
                cpu.SetRegister(0, RegisterValue.Create(6UL, 32));
                cpu.PC = cpu.GetRegister(14);
            }
            else if(type == 4 && hrvEventPending && injectedHrv > 0)
            {
                // Emit the firmware's own Goodix HRV terminal event (FUN_00072680 event 0).
                var evt = new byte[0x48];
                Put32(evt, 0, 4); // terminal-result event
                Put32(evt, 0x3C, 0x2003D100);
                WriteBytes(0x2003D000UL, evt);
                var res = new byte[0x20];
                res[0] = 1;
                Put32(res, 4, 1); // success terminal
                Put32(res, 8, (uint)injectedHrv); // rmssd
                Put32(res, 0xC, 72); // hr/sdnn sanity
                Put32(res, 0x10, 0);
                Put32(res, 0x14, 0);
                Put32(res, 0x18, 0);
                WriteBytes(0x2003D100UL, res);
                cpu.SetRegister(0, RegisterValue.Create(0x2003D000UL, 32));
                cpu.PC = RegisterValue.Create(release251 ? 0x73FADUL : 0x72681UL, 32);
                hrvEventPending = false;
            }
            else if(type == 3 && injectedWear >= 0)
            {
                var b = new byte[2];
                b[0] = (byte)((injectedWear & 1) | (1 << 1));
                WriteBytes(outPtr, b);
                cpu.SetRegister(0, RegisterValue.Create(2UL, 32));
                cpu.PC = cpu.GetRegister(14);
            }
        }

        public void Gh3PushWords(string hex) { gh3.PushWords(ParseHex(hex)); }
        public void Gh3PushWord(string hex) { gh3.PushWord(ParseHex(hex)); }
        public void Gh3SetWear(int state) { gh3.SetWear(state); }
        public void Gh3SetStatusOverride(int value) { gh3.SetStatusOverride(value); }
        public string Gh3State()
        {
            return string.Format("{{\"queued\":{0},\"read\":{1},\"statusReads\":{2},\"statusWrites\":{3},\"bursts\":{4}}}",
                gh3.FifoWordsQueued, gh3.FifoWordsRead, gh3.StatusReads, gh3.StatusWrites, gh3.FifoBurstReads);
        }
        public void SetGxtTemperature(int milliC) { gxt0.SetTemperatureMilliC(milliC); gxt2.SetTemperatureMilliC(milliC); }
        public void SetGxt0Temperature(int milliC) { gxt0.SetTemperatureMilliC(milliC); }
        public void SetGxt2Temperature(int milliC) { gxt2.SetTemperatureMilliC(milliC); }

        // Selected by the host only for the pinned 2.5.1.0007 application digest.
        private bool release251;
        public void SelectRelease251()
        {
            if(installed || release251) return;
            release251 = true;
            foreach(var bus in bitBangBuses) bus.BaseAddr += 0x44;
        }

        public void Install()
        {
            if(installed) return;
            // Address hooks pause a CPU time slice. Keep the single-CPU phases
            // serial and report host activity so a hook stop cannot leave the
            // monitor waiting for a time-handle handshake that never arrives.
            masterTimeSource = EmulationManager.Instance.CurrentEmulation.MasterTimeSource;
            if(masterTimeSource != null)
            {
                masterTimeSource.ExecuteInSerial = true;
                // A snapshot Load replaces the emulation and its time source, so the thread
                // looks the time source up on every pass instead of keeping this one.
                var wakeThread = new System.Threading.Thread(() =>
                {
                    while(true)
                    {
                        System.Threading.Thread.Sleep(20);
                        try { EmulationManager.Instance.CurrentEmulation.MasterTimeSource.ReportHandleActive(); } catch { }
                    }
                });
                wakeThread.IsBackground = true;
                wakeThread.Name = "R1TimeWake";
                wakeThread.Start();
            }
            var ports = machine.GetPeripheralsOfType<R1_Gpio>().ToArray();
            touchGpio = ports.FirstOrDefault(port => port.IdleHighPin == TouchReadyPin);
            chargerGpio = ports.FirstOrDefault(port => port.IdleHighPin == ChargerStatusPin);
            touchController = machine.GetPeripheralsOfType<R1_Iqs7211e>().FirstOrDefault();
            if(touchGpio != null) touchGpio.SetPinLevel(TouchReadyPin, true);
            // Board bring-up: initialize the touch bus and run the firmware IQS7211E
            // init sequence once after startup so touch readiness is observable.
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x5F049u : 0x5DF59u), 0));
            firmwareActions.Enqueue(new KeyValuePair<uint, uint>((release251 ? 0x765C5u : 0x74C55u), 0));
            installed = true;
            TranslationCPU cpu = null;
            foreach(var c in machine.SystemBus.GetCPUs()) { cpu = c as TranslationCPU; if(cpu != null) break; }
            if(cpu == null) { this.Log(LogLevel.Error, "R1SHIM|no CPU"); return; }

            // An nRF52840 has its MBR at 0x0, and a SYSRESETREQ restarts through it. The emulated
            // ring has none, so a reset fetched 0xFFFFFFFF vectors and faulted on every
            // instruction. In its place a stub sleeps (WFI; B back to WFI) with the reset stack
            // pointer, and its hook tells the adapter, which boots the application again.
            var bus = machine.SystemBus;
            bus.WriteDoubleWord(0x0, (release251 ? 0x2003A7D0u : 0x2003B6C8u));
            bus.WriteDoubleWord(0x4, ResetStub | 1);
            bus.WriteWord(ResetStub, 0xBF30);
            bus.WriteWord(ResetStub + 2, 0xE7FD);
            cpu.AddHook(ResetStub, ResetStubHook);

            // Log capture: stub the firmware's internal log_emit.
            cpu.AddHook((release251 ? 0x97A08u : 0x96AD0u), LogHook);
            cpu.AddHook((release251 ? 0x98AF4u : 0x979F4u), LogRecordHook);
            cpu.AddHook((release251 ? 0x42364u : 0x418A0u), LogPrintfHook);
            // Firmware-owned touch path: GPIOTE callback, report reader, and
            // gesture callback. The adapter uses the final count for flow control.
            cpu.AddHook((release251 ? 0x9A458u : 0x992C8u), TouchIrqEntryHook);
            cpu.AddHook((release251 ? 0x2DF68u : 0x2DF58u), TouchReportEntryHook);
            cpu.AddHook((release251 ? 0x99D0Cu : 0x98BE0u), TouchCallbackEntryHook);
            // The firmware asserts SCB->CPUID == 0x410FC241 (Cortex-M4 r0p1).
            // Renode's CPU reports its own value; supply the expected word
            // after the firmware's load so the rest of clock init runs.
            cpu.AddHook((release251 ? 0x9D956u : 0x9C5D6u), CpuIdHook);
            // device_stacmd single-wire command transport (PMIC YHM2710).
            cpu.AddHook(0x288A4, StacmdReadHook);
            cpu.AddHook(0x28960, StacmdWriteHook);
            cpu.AddHook((release251 ? 0x85064u : 0x84D80u), SensorReadEntryHook);
            cpu.AddHook(0x2BBC8, Gh3PumpEntryHook);
            cpu.AddHook((release251 ? 0x5780Cu : 0x567BCu), TempLogHook);
            cpu.AddHook((release251 ? 0x2E2ECu : 0x2E2DCu), AtReadEntryHook);
            cpu.AddHook(0x2003D200UL, DeferredActionReturnHook);
            cpu.AddHook((release251 ? 0x52344u : 0x513A4u), WearStateEntryHook);
            cpu.AddHook((release251 ? 0x52328u : 0x51388u), WearWireEntryHook);
            cpu.AddHook((release251 ? 0x445A0u : 0x43AD8u), ActivityTotalsEntryHook);
            if(TraceSensors)
            {
                var sensorHooks = new ulong[,] {
                    { (release251 ? 0x86358u : 0x8606cu), (release251 ? 0x2EDF0u : 0x2edb8u) }, { (release251 ? 0x3E89Cu : 0x3ddf0u), (release251 ? 0x2FCFCu : 0x2fcc4u) },
                    { (release251 ? 0x85064u : 0x84d80u), (release251 ? 0x8E33Cu : 0x8cdc4u) }, { (release251 ? 0x8E500u : 0x8cf88u), (release251 ? 0x8E2C4u : 0x8cd4cu) },
                    { (release251 ? 0x5AA8Cu : 0x59a3cu), (release251 ? 0x5AA5Cu : 0x59a0cu) }, { (release251 ? 0x57CB0u : 0x56c60u), (release251 ? 0x57CB4u : 0x56c64u) }
                };
                for(var h = 0; h < sensorHooks.GetLength(0); h++)
                {
                    var name = string.Format("sensor_{0:x}_{1:x}", sensorHooks[h,0], sensorHooks[h,1]);
                    cpu.AddHook(sensorHooks[h,0], (c, a) => SensorTraceHook(c, name));
                    cpu.AddHook(sensorHooks[h,1], (c, a) => SensorTraceHook(c, name));
                }
            }
            // Software bit-banged I2C buses 2..5 (firmware GPIO wrappers).
            var bbWrappers = new ulong[,] {
                { (release251 ? 0x7C6C4u : 0x7c4e0u), (release251 ? 0x7C98Cu : 0x7c7a8u), (release251 ? 0x7C8E0u : 0x7c6fcu) },
                { (release251 ? 0x7C6D8u : 0x7c4f4u), (release251 ? 0x7C9A0u : 0x7c7bcu), (release251 ? 0x7C8F6u : 0x7c712u) },
                { (release251 ? 0x7C6ECu : 0x7c508u), (release251 ? 0x7C9B4u : 0x7c7d0u), (release251 ? 0x7C90Cu : 0x7c728u) },
                { (release251 ? 0x7C700u : 0x7c51cu), (release251 ? 0x7C9C8u : 0x7c7e4u), (release251 ? 0x7C922u : 0x7c73eu) }
            };
            for(var b = 0; b < 4; b++)
            {
                var idx = b;
                cpu.AddHook(bbWrappers[b, 0], (c, a) => BitBangPinHook(c, idx, 0));
                cpu.AddHook(bbWrappers[b, 1], (c, a) => BitBangPinHook(c, idx, 1));
                cpu.AddHook(bbWrappers[b, 2], (c, a) => BitBangPinHook(c, idx, 2));
            }
            // Intercept every SVC instruction site in the loaded application.
            var hookCount = 0;
            {
                const ulong scanStart = 0x27000;
                int scanLen = (release251 ? 0x988D4 : 0x972F4);
                var image = machine.GetSystemBus(this).ReadBytes(scanStart, scanLen);
                for(var i = 0; i + 1 < image.Length; i += 2)
                {
                    if(image[i + 1] == 0xDF)
                    {
                        AddSvcHook(cpu, scanStart + (ulong)i);
                        hookCount++;
                    }
                }
            }
            hooksInstalled = (ulong)hookCount;
            this.Log(LogLevel.Info, "R1SHIM|installed|svc_hooks={0}", hookCount);
        }

        private readonly Dictionary<ulong, int> traceCounts = new Dictionary<ulong, int>();
        private void TraceHit(ulong addr, ICpuSupportingGdb cpu)
        {
            int n;
            traceCounts.TryGetValue(addr, out n);
            var cap = (addr == 0x9CD14 || addr == 0x9BC3E || addr == 0x9BC42 || addr == 0x9BC38) ? 30 : ((addr == 0x8A134 || addr == 0x8A13E || addr == 0x9B6AE || addr == 0x9B6D0 || addr == 0x7BFD0 || addr == 0x410F0 || addr == 0x9BC56 || addr == 0x40064 || addr == 0x8AC76 || addr == 0x7C054 || addr == 0x61C60) ? 30 : 4);
            if(n >= cap) return;
            traceCounts[addr] = n + 1;
            var pc = cpu.PC.RawValue;
            var tr0 = (ulong)cpu.GetRegister(0).RawValue;
            var tr1 = (ulong)cpu.GetRegister(1).RawValue;
            var extra = "";
            if(addr == 0x9B6D0 && tr0 >= 0x20000000 && tr0 < 0x20040000)
            {
                try
                {
                    var v0 = Read32(tr0);
                    var v1 = v0 >= 0x20000000 && v0 < 0x20040000 ? Read32(v0) : 0u;
                    var v2 = v0 >= 0x20000000 && v0 < 0x20040000 ? Read32(v0 + 0x1c) : 0u;
                    var st = Read32((release251 ? 0x200329D4u : 0x200338ccu) + 8);
                    var stb = Read32((release251 ? 0x200329D4u : 0x200338ccu));
                    extra = string.Format("|m0=0x{0:X}|m1=0x{1:X}|m2=0x{2:X}|g0=0x{3:X}|g8=0x{4:X}", v0, v1, v2, stb, st);
                }
                catch { }
            }
            if(addr == 0x9CD14 && tr0 >= 0x20000000 && tr0 < 0x20040000)
            {
                try
                {
                    var cnt = Read32(tr0 + 0x38);
                    var len = Read32(tr0 + 0x3c);
                    var item = Read32(tr0 + 0x40);
                    extra = string.Format("|cnt={0}|len={1}|item={2}", cnt, len, item);
                }
                catch { }
            }
            var tr2 = (ulong)cpu.GetRegister(2).RawValue;
            var tr3 = (ulong)cpu.GetRegister(3).RawValue;
            var tr4 = (ulong)cpu.GetRegister(4).RawValue;
            var tr12 = (ulong)cpu.GetRegister(12).RawValue;
            this.Log(LogLevel.Info, "R1TRACE|0x{0:X}|hit={1}|lr=0x{2:X}|sp=0x{3:X}|r0=0x{4:X}|r1=0x{5:X}|r2=0x{6:X}|r3=0x{7:X}|r4=0x{8:X}|r12=0x{9:X}{10}", addr, n + 1, (ulong)cpu.GetRegister(14).RawValue, (ulong)cpu.GetRegister(13).RawValue, tr0, tr1, tr2, tr3, tr4, tr12, extra);
        }

        private void CpuIdHook(ICpuSupportingGdb cpu, ulong address)
        {
            cpu.SetRegister(0, RegisterValue.Create(0x410FC241UL, 32));
        }

        private void GattsWriteTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var ctx = ReadReg(cpu, 0);
            var evt = ReadReg(cpu, 1);
            firmwareLogs.Add(string.Format("R1LOGS|DBG|gatts_write|ctx=0x{0:X8}|evt=0x{1:X8}|h0a=0x{2:X4}|h0e=0x{3:X4}|h1a=0x{4:X4}|h1e=0x{5:X4}|cb=0x{6:X8}|evh=0x{7:X4}|evlen=0x{8:X4}|evtype=0x{9:X}", ctx, evt, Read16(ctx + 0xa), Read16(ctx + 0xe), Read16(ctx + 0x1a), Read16(ctx + 0x1e), Read32(ctx + 0x2c), Read16(evt + 6), Read16(evt + 16), Read32(evt + 8)));
        }

        private void GapConnectedTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var ctx = ReadReg(cpu, 0);
            var evt = ReadReg(cpu, 1);
            firmwareLogs.Add(string.Format("R1LOGS|DBG|gap_connected|ctx=0x{0:X8}|evt=0x{1:X8}|h0a=0x{2:X4}|h0e=0x{3:X4}|h1a=0x{4:X4}|h1e=0x{5:X4}|cb=0x{6:X8}|conn=0x{7:X4}", ctx, evt, Read16(ctx + 0xa), Read16(ctx + 0xe), Read16(ctx + 0x1a), Read16(ctx + 0x1e), Read32(ctx + 0x2c), Read16(evt + 4)));
        }

        private void FrameCrcMissHook(ICpuSupportingGdb cpu, ulong address)
        {
            var sp = (ulong)cpu.GetRegister(13).RawValue;
            firmwareLogs.Add(string.Format("R1LOGS|DBG|frame_crc_miss|sp=0x{0:X8}|sl=0x{1:X8}|r5=0x{2:X8}|r6=0x{3:X8}|arg0=0x{4:X8}|arg1=0x{5:X8}|cb=0x{6:X8}", sp, ReadReg(cpu, 10), ReadReg(cpu, 5), ReadReg(cpu, 6), Read32(sp + 4), Read32(sp + 8), Read32((release251 ? 0x20006AA0u : 0x20006a94u))));
        }

        private void FrameCrcOkHook(ICpuSupportingGdb cpu, ulong address)
        {
            var sp = (ulong)cpu.GetRegister(13).RawValue;
            firmwareLogs.Add(string.Format("R1LOGS|DBG|frame_crc_ok|sp=0x{0:X8}|r0=0x{1:X8}|r5=0x{2:X8}|r6=0x{3:X8}|arg0=0x{4:X8}|arg1=0x{5:X8}|cb0=0x{6:X8}|cb1=0x{7:X8}|cb2=0x{8:X8}|phone=0x{9:X4}|glasses=0x{10:X4}", sp, ReadReg(cpu, 0), ReadReg(cpu, 5), ReadReg(cpu, 6), Read32(sp + 4), Read32(sp + 8), Read32((release251 ? 0x20006A94u : 0x20006a88u) + 0xc), Read32((release251 ? 0x20006AA0u : 0x20006a94u) + 0xc), Read32((release251 ? 0x20006AACu : 0x20006aa0u)), Read16(0x200064f0), Read16(0x200064f2)));
        }

        private void BleMsgTxTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var r3 = ReadReg(cpu, 3);
            var hexs = "";
            if(r3 >= 4 && r3 < 300 && ReadReg(cpu, 1) != 0 && ReadReg(cpu, 2) != 0)
            {
                try { hexs = BitConverter.ToString(machine.GetSystemBus(this).ReadBytes(ReadReg(cpu, 3), (int)Math.Min(r3, 64u))).Replace("-", ""); } catch { }
            }
            firmwareLogs.Add(string.Format("R1LOGS|DBG|ble_msg_tx|r0=0x{0:X4}|r1=0x{1:X4}|r2=0x{2:X4}|r3=0x{3:X8}|phone=0x{4:X4}|glasses=0x{5:X4}|data={6}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2), r3, Read16(0x200064f0), Read16(0x200064f2), hexs));
        }

        private void MsgDispatchTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var sp = (ulong)cpu.GetRegister(13).RawValue;
            firmwareLogs.Add(string.Format("R1LOGS|DBG|msg_dispatch|r0=0x{0:X}|r1=0x{1:X}|r2=0x{2:X}|r3=0x{3:X8}|stk14=0x{4:X}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2), ReadReg(cpu, 3), Read32(sp + 0x14)));
        }

        private void ProtocolRecvTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareLogs.Add(string.Format("R1LOGS|DBG|proto_recv|conn=0x{0:X4}|ch=0x{1:X}|data=0x{2:X8}|len={3}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2), ReadReg(cpu, 3)));
        }

        private void ProtocolDispatchTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var r1 = ReadReg(cpu, 1);
            var r2 = ReadReg(cpu, 2);
            var head = "";
            if(r1 != 0 && r2 >= 12 && r2 < 1000)
            {
                try { head = BitConverter.ToString(machine.GetSystemBus(this).ReadBytes(r1, 12)).Replace("-", ""); } catch { }
            }
            firmwareLogs.Add(string.Format("R1LOGS|DBG|proto_dispatch|conn=0x{0:X4}|frame=0x{1:X8}|len={2}|head={3}|cb1=0x{4:X8}|cb2=0x{5:X8}", ReadReg(cpu, 0), r1, r2, head, Read32((release251 ? 0x20006CD8u : 0x20006cccu) + 4), Read32((release251 ? 0x20006CD8u : 0x20006cccu) + 8)));
        }

        private void ProtocolHandlerTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareLogs.Add(string.Format("R1LOGS|DBG|proto_handler|r0=0x{0:X4}|r1=0x{1:X8}|r2=0x{2:X8}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2)));
        }

        private void SystemLookupTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            var r4 = ReadReg(cpu, 4);
            firmwareLogs.Add(string.Format("R1LOGS|DBG|sys_lookup|key=0x{0:X4}|handler=0x{1:X8}|frame=0x{2:X8}|conn=0x{3:X4}", (ReadReg(cpu, 2) << 8) | ReadReg(cpu, 3), ReadReg(cpu, 0), r4, ReadReg(cpu, 5)));
        }

        private void SystemCallTraceHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareLogs.Add(string.Format("R1LOGS|DBG|sys_call|r0=0x{0:X4}|r1=0x{1:X8}|r2=0x{2:X8}", ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2)));
        }

        private void MsgPhoneCheckHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareLogs.Add(string.Format("R1LOGS|DBG|msg_phone_check|phone=0x{0:X4}|glasses=0x{1:X4}", Read16(0x200064f0), Read16(0x200064f2)));
        }

        private void MsgDispatchReturnHook(ICpuSupportingGdb cpu, ulong address)
        {
            firmwareLogs.Add(string.Format("R1LOGS|DBG|msg_dispatch_ret|r0=0x{0:X}", ReadReg(cpu, 0)));
        }

        private bool svcHooked;
        private void AddSvcHook(TranslationCPU cpu, ulong address)
        {
            if(svcHooked) { /* add all */ }
            cpu.AddHook(address, SvcHook);
        }

        private void BbOpTrace(ICpuSupportingGdb cpu, string op)
        {
            R1_Trace.Add(string.Format("R1LOGS|TRACE|bbop|{0}|lr=0x{1:X}|r0=0x{2:X}|r1=0x{3:X}|r2=0x{4:X}|r3=0x{5:X}", op, ReadReg(cpu, 14), ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2), ReadReg(cpu, 3)));
        }

        private static readonly bool TraceSensors = Environment.GetEnvironmentVariable("R1_TRACE_SENSOR") == "1";
        private static readonly Dictionary<string, int> sensorTraceCounts = new Dictionary<string, int>();
        private void SensorTraceHook(ICpuSupportingGdb cpu, string name)
        {
            int n;
            sensorTraceCounts.TryGetValue(name, out n);
            if(n >= 12) return;
            sensorTraceCounts[name] = n + 1;
            firmwareLogs.Add(string.Format("R1LOGS|DBG|{0}|hit={1}|pc=0x{2:X}|lr=0x{3:X}|r0=0x{4:X}|r1=0x{5:X}|r2=0x{6:X}|r3=0x{7:X}", name, n + 1, (ulong)cpu.PC.RawValue, (ulong)cpu.GetRegister(14).RawValue, ReadReg(cpu, 0), ReadReg(cpu, 1), ReadReg(cpu, 2), ReadReg(cpu, 3)));
        }

        private static long bbHookCalls;
        private static long bbEdges;
        private static readonly bool BbNoop = Environment.GetEnvironmentVariable("R1_BB_NOOP") == "1";
        private static long bbHookTicks;
        private void BitBangPinHook(ICpuSupportingGdb cpu, int busIdx, int kind)
        {
            System.Threading.Interlocked.Increment(ref bbHookCalls);
            if(BbNoop) return;
            var t0 = System.Diagnostics.Stopwatch.GetTimestamp();
            var st = bitBangBuses[busIdx];
            var pin = ReadReg(cpu, 0);
            if(!st.PinsLoaded || (pin != st.PinScl && pin != st.PinSda))
            {
                var pinScl = Read32(st.BaseAddr + 0x0c);
                var pinSda = Read32(st.BaseAddr + 0x10);
                st.PinScl = pinScl;
                st.PinSda = pinSda;
                st.PinsLoaded = true;
            }
            if(kind == 2)
            {
                if(pin != st.PinScl && pin != st.PinSda) { bbHookTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t0; return; }
                var level = st.ReadSdaLevel();
                cpu.SetRegister(0, RegisterValue.Create(level ? 1UL : 0UL, 32));
                cpu.PC = cpu.GetRegister(14);
                bbHookTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t0;
                return;
            }
            bool isScl = pin == st.PinScl;
            bool isSda = pin == st.PinSda;
            if(!isScl && !isSda) { bbHookTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t0; return; }
            System.Threading.Interlocked.Increment(ref bbEdges);
            st.SetLine(isScl, kind == 1);
            cpu.PC = cpu.GetRegister(14);
            bbHookTicks += System.Diagnostics.Stopwatch.GetTimestamp() - t0;
        }

        private string ReadCString(ulong addr)
        {
            if(addr == 0) return "";
            try
            {
                var raw = machine.GetSystemBus(this).ReadBytes(addr, 32);
                var n = 0;
                while(n < raw.Length && raw[n] != 0) n++;
                return Encoding.ASCII.GetString(raw, 0, n);
            }
            catch { return ""; }
        }

        public string GetStatusJson()
        {
            var sb = new StringBuilder();
            sb.Append("{\"vectorBase\":").Append(vectorBase);
            sb.Append(",\"bbHookCalls\":").Append(bbHookCalls);
            sb.Append(",\"bbEdges\":").Append(bbEdges);
            sb.Append(",\"bbHookTicks\":").Append(bbHookTicks);
            sb.Append(",\"firmwareActionsCompleted\":").Append(firmwareActionsCompleted);
            sb.Append(",\"svcHooks\":").Append(hooksInstalled);
            sb.Append(",\"bleEvents\":").Append(bleEvents.Count);
            sb.Append(",\"phoneConn\":").Append(Read16(0x200064f0));
            sb.Append(",\"glassesConn\":").Append(Read16(0x200064f2));
            sb.Append(",\"deviceName\":\"").Append(Escape(deviceName.ToString())).Append("\"");
            sb.Append(",\"svcCounts\":{");
            var first = true;
            for(var i = 0; i < 256; i++)
            {
                if(svcCounts[i] == 0) continue;
                if(!first) sb.Append(',');
                first = false;
                sb.Append("\"0x").Append(i.ToString("X2")).Append("\":").Append(svcCounts[i]);
            }
            sb.Append("},\"ram6a94\":").Append(Read32((release251 ? 0x20006AA0u : 0x20006A94u))).Append(",\"ram6d5c\":").Append(Read32((release251 ? 0x20006D68u : 0x20006D5Cu))).Append(",\"ram6d60\":").Append(Read32((release251 ? 0x20006D6Cu : 0x20006D60u))).Append(",\"gh3Slots\":\"").Append(BitConverter.ToString(machine.GetSystemBus(this).ReadBytes((release251 ? 0x20036274UL : 0x2003716CUL), 80)).Replace("-", "")).Append("\",\"gh3Rates\":[");
            for(var si = 0; si < 8; si++) { if(si > 0) sb.Append(','); sb.Append(Read16((ulong)((release251 ? 0x200362C4u : 0x200371BCu) + si * 0x2B + 0x26))); }
            var qma = machine.GetPeripheralsOfType<R1_Qma6100>().FirstOrDefault();
            sb.Append("],\"gh3\":{\"queued\":").Append(gh3.FifoWordsQueued).Append(",\"read\":").Append(gh3.FifoWordsRead).Append(",\"statusReads\":").Append(gh3.StatusReads).Append(",\"statusWrites\":").Append(gh3.StatusWrites).Append(",\"bursts\":").Append(gh3.FifoBurstReads).Append("},\"gxt\":{\"temp0\":").Append(gxt0.TemperatureMilliC).Append(",\"temp2\":").Append(gxt2.TemperatureMilliC).Append("},\"qma\":{\"chipIdReads\":").Append(qma != null ? qma.ChipIdReads : 0).Append(",\"initWrites\":").Append(qma != null ? qma.InitWrites : 0).Append("},\"notifications\":[");
            for(var i = 0; i < notifications.Count; i++)
            {
                if(i > 0) sb.Append(',');
                sb.Append('"').Append(Escape(notifications[i])).Append('"');
            }
            sb.Append("],\"hvx\":[");
            for(var i = 0; i < hvxEntries.Count; i++)
            {
                if(i > 0) sb.Append(',');
                sb.Append(hvxEntries[i]);
            }
            sb.Append("],\"gattValues\":{");
            var firstGatt = true;
            foreach(var kv in gattValues)
            {
                if(!firstGatt) sb.Append(',');
                firstGatt = false;
                sb.Append('"').Append(kv.Key.ToString("X4")).Append("\":\"").Append(BitConverter.ToString(kv.Value).Replace("-", "")).Append('"');
            }
            sb.Append("},\"touch\":{\"frames\":").Append(touchFramesInjected)
              .Append(",\"irq\":").Append(touchIrqCount)
              .Append(",\"reports\":").Append(touchReportCount)
              .Append(",\"callbacks\":").Append(touchCallbackCount)
              .Append(",\"enabled\":").Append(Read32(0x200068B0UL) & 1).Append("}}");
            return sb.ToString();
        }

        public string DrainLogs()
        {
            var trace = R1_Trace.Drain();
            if(trace.Length > 0) firmwareLogs.Add(trace);
            var s = string.Join("\n", firmwareLogs);
            firmwareLogs.Clear();
            return s;
        }

        public string DrainNotifications()
        {
            var s = string.Join("\n", notifications);
            notifications.Clear();
            return s;
        }

        public void InjectGattWrite(int conn, int handle, string hexData)
        {
            var data = ParseHex(hexData);
            if(gattValues.ContainsKey((ushort)handle) || (handle >= 0x0010 && handle <= 0x0FFF))
            {
                gattValues[(ushort)handle] = (byte[])data.Clone();
            }
            var evt = ((ushort)handle == 0x0F10)
                ? BuildRwAuthorizeWriteEvent((ushort)conn, (ushort)handle, 1, data)
                : BuildGattsWriteEvent((ushort)conn, (ushort)handle, data);
            bleEvents.Add(evt);
            PendSoftDeviceIrq();
            this.Log(LogLevel.Info, "R1SHIM|inject_gatt_write|conn={0}|handle=0x{1:X4}|len={2}", conn, handle, data.Length);
        }

        public void InjectRawBle(string hexData)
        {
            var evt = ParseHex(hexData);
            bleEvents.Add(evt);
            PendSoftDeviceIrq();
            this.Log(LogLevel.Info, "R1SHIM|inject_raw_ble|len={0}", evt.Length);
        }

        public void InjectSubscribe(int conn, int valueHandle)
        {
            ushort cccd;
            if(!gattCccdByValue.TryGetValue((ushort)valueHandle, out cccd))
            {
                this.Log(LogLevel.Warning, "R1SHIM|inject_subscribe_unknown_char|value=0x{0:X4}", valueHandle);
                return;
            }
            var cccdValue = (valueHandle == 0x0F10) ? "0200" : "0100";
            InjectGattWrite(conn, cccd, cccdValue);
            this.Log(LogLevel.Info, "R1SHIM|inject_subscribe|conn={0}|value=0x{1:X4}|cccd=0x{2:X4}|val={3}", conn, valueHandle, cccd, cccdValue);
        }

        public void InjectConnected(int conn)
        {
            var evt = BuildGapConnectedEvent((ushort)conn);
            bleEvents.Add(evt);
            PendSoftDeviceIrq();
            this.Log(LogLevel.Info, "R1SHIM|inject_connected|conn={0}", conn);
        }

        public void InjectDisconnected(int conn, int reason)
        {
            var evt = new byte[4 + 2 + 2];
            Put16(evt, 0, 0x11); // BLE_GAP_EVT_DISCONNECTED
            Put16(evt, 2, 4);
            Put16(evt, 4, (ushort)conn);
            evt[6] = (byte)reason;
            bleEvents.Add(evt);
            PendSoftDeviceIrq();
            this.Log(LogLevel.Info, "R1SHIM|inject_disconnected|conn={0}|reason={1}", conn, reason);
        }

        public void InjectMtu(int conn, int mtu)
        {
            // BLE_GATTS_EVT_EXCHANGE_MTU_REQUEST (0x55): conn_handle, client_rx_mtu
            var evt = new byte[4 + 4];
            Put16(evt, 0, 0x55);
            Put16(evt, 2, 4);
            Put16(evt, 4, (ushort)conn);
            Put16(evt, 6, (ushort)mtu);
            bleEvents.Add(evt);
            PendSoftDeviceIrq();
            this.Log(LogLevel.Info, "R1SHIM|inject_mtu|conn={0}|mtu={1}", conn, mtu);
        }

        public void InjectAdvertisingTimeout()
        {
            // BLE_GAP_EVT_TIMEOUT (0x1C): conn_handle, src
            var evt = new byte[4 + 4];
            Put16(evt, 0, 0x1C);
            Put16(evt, 2, 4);
            Put16(evt, 4, 0xFFFF);
            evt[6] = 1; // advertising
            bleEvents.Add(evt);
        }

        private static byte[] ParseHex(string s)
        {
            s = (s ?? "").Replace(" ", "").Replace("-", "");
            if(s.StartsWith("0x", StringComparison.OrdinalIgnoreCase)) s = s.Substring(2);
            var list = new List<byte>();
            for(var i = 0; i + 1 < s.Length; i += 2)
                list.Add(Convert.ToByte(s.Substring(i, 2), 16));
            return list.ToArray();
        }

        private static void Put16(byte[] b, int off, ushort v)
        {
            b[off] = (byte)v; b[off + 1] = (byte)(v >> 8);
        }

        private static byte[] BuildGattsWriteEvent(ushort conn, ushort handle, byte[] data)
        {
            // Verified against the 2.5.0.0005 dispatcher (0x5b8c0 -> 0x5b830 -> 0x80380):
            // evt+4 conn_handle, evt+6 handle, evt+8 type u32, evt+12 auth_required,
            // evt+14 offset, evt+16 len, evt+18 data[].
            var paramsLen = 14 + data.Length;
            var evt = new byte[4 + paramsLen];
            Put16(evt, 0, 0x50); // BLE_GATTS_EVT_WRITE
            Put16(evt, 2, (ushort)paramsLen);
            Put16(evt, 4, conn);
            Put16(evt, 6, handle);
            Put32(evt, 8, 2); // BLE_GATT_OP_WRITE_CMD
            evt[12] = 0;      // auth_required
            Put16(evt, 14, 0); // offset
            Put16(evt, 16, (ushort)data.Length);
            Array.Copy(data, 0, evt, 18, data.Length);
            return evt;
        }

        private static byte[] BuildRawGapEvent(ushort id, ushort paramsLen)
        {
            var evt = new byte[4 + paramsLen];
            Put16(evt, 0, id);
            Put16(evt, 2, paramsLen);
            return evt;
        }

        private static byte[] BuildRwAuthorizeWriteEvent(ushort conn, ushort handle, byte writeOp, byte[] data)
        {
            // BLE_GATTS_EVT_RW_AUTHORIZE_REQUEST (0x51) for BLE_GATTS_AUTHORIZE_TYPE_WRITE (2).
            // Event: conn@4, type u16@6, write struct @8:
            // handle@8, offset@10, len@12, write_op@14, auth_required@15, reserved@16..19, data@20.
            var evt = new byte[4 + 4 + 12 + data.Length];
            Put16(evt, 0, 0x51);
            Put16(evt, 2, (ushort)(4 + 12 + data.Length));
            Put16(evt, 4, conn);
            Put16(evt, 6, 2); // BLE_GATTS_AUTHORIZE_TYPE_WRITE
            Put16(evt, 8, handle);
            Put16(evt, 10, 0);
            Put16(evt, 12, (ushort)data.Length);
            evt[14] = writeOp;
            evt[15] = 0;
            Array.Copy(data, 0, evt, 20, data.Length);
            return evt;
        }

        private static byte[] BuildGapConnectedEvent(ushort conn)
        {
            // Verified against the 2.5.0.0005 dispatcher (0x5b8c0 -> 0x5b9fc):
            // evt+4 conn_handle, evt+8 peer address flags, evt+9..14 MAC, evt+15 role (2=peripheral).
            var paramsLen = 0x38;
            var evt = new byte[4 + paramsLen];
            Put16(evt, 0, 0x10); // BLE_GAP_EVT_CONNECTED
            Put16(evt, 2, (ushort)paramsLen);
            Put16(evt, 4, conn);
            evt[8] = 0; // public address, not identity-resolved
            evt[9] = 0x66; evt[10] = 0x55; evt[11] = 0x44;
            evt[12] = 0x33; evt[13] = 0x22; evt[14] = 0x11;
            evt[15] = 2; // BLE_GAP_ROLE_PERIPH
            return evt;
        }

        // ---- logging hook ---------------------------------------------
        private void LogRecordHook(ICpuSupportingGdb cpu, ulong address)
        {
            try
            {
                var header = ReadReg(cpu, 0);
                var fmtPtr = ReadReg(cpu, 1);
                var r2 = ReadReg(cpu, 2);
                var r3 = ReadReg(cpu, 3);
                var sp = (ulong)cpu.GetRegister(13).RawValue;
                var fmt = ReadCString(fmtPtr);
                var text = FormatLogCore(fmt, (idx) =>
                {
                    if(idx == 0) return r2;
                    if(idx == 1) return r3;
                    return Read32(sp + (ulong)((idx - 2) * 4));
                });
                var logLine = string.Format("R1LOGB|{0}|{1}", header, text);
                firmwareLogs.Add(logLine);
                this.Log(LogLevel.Info, logLine);
            }
            catch(Exception e)
            {
                firmwareLogs.Add(string.Format("R1LOGB|hook_error|{0}", e.Message));
                this.Log(LogLevel.Warning, "R1LOGB|hook_error|{0}", e.Message);
            }
            cpu.PC = cpu.GetRegister(14);
            cpu.SetRegister(0, RegisterValue.Create(0UL, 32));
        }

        private void LogPrintfHook(ICpuSupportingGdb cpu, ulong address)
        {
            try
            {
                var header = ReadReg(cpu, 0);
                var fmtPtr = ReadReg(cpu, 1);
                var argsPtr = ReadReg(cpu, 3);
                var level = (header >> 26) & 7;
                var argc = (int)((header >> 22) & 0xF);
                var fmt = ReadCString(fmtPtr);
                var text = FormatLog(fmt, argsPtr, (uint)argc);
                var logLine = string.Format("R1LOGS|{0}|{1}", level, text);
                firmwareLogs.Add(logLine);
                this.Log(LogLevel.Info, logLine);
            }
            catch(Exception e)
            {
                firmwareLogs.Add(string.Format("R1LOGS|hook_error|{0}", e.Message));
                this.Log(LogLevel.Warning, "R1LOGS|hook_error|{0}", e.Message);
            }
            cpu.PC = cpu.GetRegister(14);
            cpu.SetRegister(0, RegisterValue.Create(0UL, 32));
        }

        private void LogHook(ICpuSupportingGdb cpu, ulong address)
        {
            try
            {
                var level = ReadReg(cpu, 0);
                var fmtPtr = ReadReg(cpu, 1);
                var argsPtr = ReadReg(cpu, 2);
                var argc = ReadReg(cpu, 3);
                var fmt = ReadCString(fmtPtr);
                var text = FormatLog(fmt, argsPtr, argc);
                var lvl = level & 0xFF;
                var logLine = string.Format("R1LOG|{0}|{1}", lvl, text);
                firmwareLogs.Add(logLine);
                this.Log(LogLevel.Info, logLine);
            }
            catch(Exception e)
            {
                firmwareLogs.Add(string.Format("R1LOG|hook_error|{0}", e.Message));
                this.Log(LogLevel.Warning, "R1LOG|hook_error|{0}", e.Message);
            }
            // Return from log_emit without touching the firmware's RTT ring.
            cpu.PC = cpu.GetRegister(14);
            cpu.SetRegister(0, RegisterValue.Create(0UL, 32));
        }

        private void StacmdReadHook(ICpuSupportingGdb cpu, ulong address)
        {
            var dev = ReadReg(cpu, 0);
            if(dev != 0x44) return;
            var cmd = (byte)ReadReg(cpu, 1);
            var len = (int)ReadReg(cpu, 2);
            var buf = ReadReg(cpu, 3);
            var data = pmic.ReadCommand(cmd, len);
            if(buf != 0 && data.Length > 0) WriteBytes(buf, data);
            cpu.SetRegister(0, RegisterValue.Create(1UL, 32));
            cpu.PC = cpu.GetRegister(14);
        }

        private void StacmdWriteHook(ICpuSupportingGdb cpu, ulong address)
        {
            var dev = ReadReg(cpu, 0);
            if(dev != 0x44) return;
            var cmd = (byte)ReadReg(cpu, 1);
            var len = (int)ReadReg(cpu, 2);
            var buf = ReadReg(cpu, 3);
            if(len > 0 && buf != 0 && len <= 64)
            {
                pmic.WriteCommand(cmd, machine.GetSystemBus(this).ReadBytes(buf, len));
            }
            cpu.SetRegister(0, RegisterValue.Create(1UL, 32));
            cpu.PC = cpu.GetRegister(14);
        }

        private static uint ReadReg(ICpuSupportingGdb cpu, int r)
        {
            return (uint)cpu.GetRegister(r).RawValue;
        }

        private string ReadCString(uint ptr)
        {
            if(ptr == 0) return "(null)";
            var sb = new StringBuilder();
            var addr = (ulong)ptr;
            for(var i = 0; i < 512; i++)
            {
                byte b;
                var bytes = machine.GetSystemBus(this).ReadBytes(addr, 1);
                b = bytes[0];
                if(b == 0) break;
                sb.Append((char)b);
                addr++;
            }
            return sb.ToString();
        }

        private string FormatLog(string fmt, uint argsPtr, uint argc)
        {
            return FormatLogCore(fmt, (i) => (argsPtr == 0 || i >= argc) ? 0u : Read32((ulong)argsPtr + (ulong)(i * 4)));
        }

        private string FormatLogCore(string fmt, Func<int, uint> arg)
        {
            var sb = new StringBuilder();
            var argIndex = 0;
            for(var i = 0; i < fmt.Length; i++)
            {
                var c = fmt[i];
                if(c != '%') { sb.Append(c); continue; }
                i++;
                if(i >= fmt.Length) break;
                if(fmt[i] == '%') { sb.Append('%'); continue; }
                var flags = new StringBuilder();
                while(i < fmt.Length && "-+ #0".IndexOf(fmt[i]) >= 0) { flags.Append(fmt[i]); i++; }
                var width = new StringBuilder();
                while(i < fmt.Length && char.IsDigit(fmt[i])) { width.Append(fmt[i]); i++; }
                var length = "";
                if(i < fmt.Length && (fmt[i] == 'l' || fmt[i] == 'h' || fmt[i] == 'z'))
                {
                    var lc = fmt[i];
                    length += lc; i++;
                    if(i < fmt.Length && fmt[i] == lc) { length += lc; i++; }
                }
                if(i >= fmt.Length) break;
                var spec = fmt[i];
                var w = width.Length == 0 ? 0 : int.Parse(width.ToString());
                var v = arg(argIndex);
                switch(spec)
                {
                    case 'd':
                    case 'i':
                        argIndex++;
                        sb.Append(((int)v).ToString());
                        break;
                    case 'u':
                        argIndex++;
                        sb.Append(((uint)v).ToString());
                        break;
                    case 'x':
                    case 'X':
                    case 'p':
                    {
                        argIndex++;
                        var s = ((uint)v).ToString(spec == 'X' ? "X" : "x");
                        if(w > s.Length) s = s.PadLeft(w, '0');
                        if(spec == 'p') s = "0x" + s;
                        sb.Append(s);
                        break;
                    }
                    case 'c':
                        argIndex++;
                        sb.Append((char)(v & 0xFF));
                        break;
                    case 's':
                    {
                        argIndex++;
                        sb.Append(ReadCString(v));
                        break;
                    }
                    case 'f':
                    {
                        argIndex++;
                        sb.Append(BitConverter.Int32BitsToSingle((int)v).ToString(CultureInfo.InvariantCulture));
                        break;
                    }
                    default:
                        sb.Append('%').Append(spec);
                        break;
                }
            }
            return sb.ToString();
        }

        // ---- SVC hook -------------------------------------------------
        private void SvcHook(ICpuSupportingGdb cpu, ulong address)
        {
            try
            {
                var pc = (ulong)cpu.PC.RawValue;
                var imm = machine.GetSystemBus(this).ReadBytes(pc, 1)[0];
                if(imm == 0 && vectorBase != BlAddr)
                {
                    // FreeRTOS uses SVC #0 for its first-task start on the app
                    // vector table; let the firmware's own handler run.
                    return;
                }
                svcCounts[imm]++;
                HandleSvc(cpu, imm, pc);
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "R1SHIM|svc_error|{0}", e.Message);
            }
        }

        private void ReturnFromSvc(ICpuSupportingGdb cpu, ulong pc, uint r0)
        {
            cpu.SetRegister(0, RegisterValue.Create((ulong)r0, 32));
            cpu.PC = RegisterValue.Create((ulong)((pc + 2) | 1), 32);
        }

        private void HandleSvc(ICpuSupportingGdb cpu, byte imm, ulong pc)
        {
            var r0 = ReadReg(cpu, 0);
            var r1 = ReadReg(cpu, 1);
            var r2 = ReadReg(cpu, 2);
            var r3 = ReadReg(cpu, 3);
            var pcBefore = pc;

            uint ret = 0;
            switch(imm)
            {
                case 0x00:
                    // Bootloader handshake: install callable table at 0x20033564.
                    if(vectorBase == BlAddr)
                    {
                        var table = (release251 ? 0x2003266CUL : 0x20033564UL);
                        var stub = 0x2003C000UL;
                        // movs r0,#0; bx lr  -> 0x2000 0x4770
                        WriteBytes(stub, new byte[] { 0x00, 0x20, 0x70, 0x47 });
                        // entry [1] is the SoftDevice event callback; return 8 (ignore)
                        // so the firmware does not try to notify the bootloader.
                        WriteBytes(stub + 8, new byte[] { 0x08, 0x20, 0x70, 0x47 });
                        var t = new byte[24];
                        for(var i = 0; i < 6; i++) Put32(t, i * 4, (uint)((i == 1 ? stub + 8 : stub) | 1));
                        WriteBytes(table, t);
                        ret = 0;
                        this.Log(LogLevel.Info, "R1SHIM|svc|0x00|bootloader_table=0x{0:X}|r1=0x{1:X}", table, r1);
                    }
                    else
                    {
                        ret = 0;
                    }
                    break;

                case 0x10: // sd_softdevice_enable
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x10|softdevice_enable|lfclk=0x{0:X}|fault_handler=0x{1:X}", r0, r1);
                    EnableSoftDeviceIrq();
                    ret = 0;
                    break;

                case 0x11: // sd_softdevice_disable
                    ret = 0;
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x11|softdevice_disable");
                    break;

                case 0x13: // sd_softdevice_vector_table_base_set
                    vectorBase = r0;
                    try
                    {
                        if(r0 == BlAddr)
                        {
                            // Provide a valid vector table at the synthetic bootloader
                            // base so an unexpected exception never fetches 0xFFFFFFFF.
                            var vt = new byte[0x100];
                            Put32(vt, 0, (release251 ? 0x2003A7D0u : 0x2003B6C8u));
                            for(var i = 1; i < vt.Length / 4; i++) Put32(vt, i * 4, 0x2003C001);
                            WriteBytes(BlAddr, vt);
                        }
                        var cpuM = cpu as CortexM;
                        if(cpuM != null)
                        {
                            cpuM.VecBase = RegisterValue.Create((ulong)vectorBase, 32);
                        }
                    }
                    catch(Exception e) { this.Log(LogLevel.Warning, "R1SHIM|vtbase_fail|{0}", e.Message); }
                    ret = 0;
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x13|vector_base=0x{0:X}", r0);
                    break;

                case 0x3F: // sd_power_dcdc_mode_set / power control
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x3F|power|arg={0}", r0);
                    ret = 0;
                    break;

                case 0x4B: // sd_evt_get: p_evt is a pointer to a u32 event id
                    if(socEvents.Count == 0)
                    {
                        ret = 5; // NRF_ERROR_NOT_FOUND
                        break;
                    }
                    var ev = socEvents.Dequeue();
                    if(r0 != 0) WriteBytes(r0, BitConverter.GetBytes(ev));
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x4B|soc_evt={0}", ev);
                    ret = 0;
                    break;

                case 0x28: // sd_flash_page_erase(page_number or address)
                {
                    ulong addr = (r0 < 0x1000) ? ((ulong)r0 << 12) : (ulong)r0;
                    var ok = R1_Flash.Shared != null && R1_Flash.Shared.ErasePage((long)addr);
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x28|flash_erase|arg=0x{0:X}|addr=0x{1:X}|ok={2}", r0, addr, ok);
                    socEvents.Enqueue(ok ? 2u : 3u);
                    PendSoftDeviceIrq();
                    ret = 0;
                    break;
                }

                case 0x29: // sd_flash_write(dst, src, word_count)
                {
                    var wordCount = r2;
                    var len = (int)(wordCount * 4);
                    var src = machine.GetSystemBus(this).ReadBytes(r1, len);
                    var ok = R1_Flash.Shared != null && R1_Flash.Shared.ProgramBytes((long)r0, src);
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x29|flash_write|dst=0x{0:X}|src=0x{1:X}|words={2}|ok={3}", r0, r1, wordCount, ok);
                    socEvents.Enqueue(ok ? 2u : 3u);
                    PendSoftDeviceIrq();
                    ret = 0;
                    break;
                }

                case 0x60: // sd_ble_enable
                {
                    var current = r0 == 0 ? 0 : Read32(r0);
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x60|ble_enable|ram_base=0x{0:X}", current);
                    if(r0 != 0 && current < 0x200064A8)
                    {
                        WriteBytes(r0, BitConverter.GetBytes(0x200064A8u));
                    }
                    ret = 0;
                    break;
                }

                case 0x61: // sd_ble_evt_get
                {
                    var buf = r0;
                    var plen = r1;
                    if(bleEvents.Count == 0)
                    {
                        ret = 5; // NRF_ERROR_NOT_FOUND
                        break;
                    }
                    var evt = bleEvents[0];
                    bleEvents.RemoveAt(0);
                    var maxLen = plen == 0 ? 0 : (uint)Read16(plen);
                    var copyLen = (int)Math.Min(evt.Length, maxLen == 0 ? (uint)evt.Length : maxLen);
                    var trimmed = new byte[copyLen];
                    Array.Copy(evt, trimmed, copyLen);
                    if(buf != 0 && copyLen > 0) WriteBytes(buf, trimmed);
                    if(plen != 0) WriteBytes(plen, BitConverter.GetBytes((ushort)copyLen));
                    ret = 0;
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x61|ble_evt_get|id=0x{0:X4}|len={1}", evt[0] | (evt[1] << 8), copyLen);
                    break;
                }

                case 0x62: // sd_ble_uuid_vs_add(p_vs_uuid, p_uuid_type)
                {
                    var t = nextUuidType++;
                    if(r1 != 0) WriteBytes(r1, new byte[] { t });
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x62|uuid_vs_add|uuid=0x{0:X}|type={1}", r0, t);
                    ret = 0;
                    break;
                }

                case 0x65: // sd_ble_version_get
                {
                    var buf = new byte[8];
                    buf[0] = 8;            // version_number: S140 v7
                    buf[1] = 0;
                    Put16(buf, 2, 0x0059); // Nordic company id
                    Put16(buf, 4, 0x0100); // subversion (fwid 0x100)
                    if(r0 != 0) WriteBytes(r0, buf);
                    ret = 0;
                    break;
                }

                case 0x69: // sd_ble_cfg_set
                    ret = 0;
                    break;

                case 0x6D: // sd_ble_gap_addr_get
                {
                    if(r0 != 0)
                    {
                        var buf = new byte[8];
                        buf[0] = 0; // addr_type / peer bit
                        buf[1] = 0xE7; buf[2] = 0x85; buf[3] = 0xEB;
                        buf[4] = 0x5B; buf[5] = 0x65; buf[6] = 0xF2;
                        WriteBytes(r0, buf);
                    }
                    ret = 0;
                    break;
                }

                case 0x76: // sd_ble_gap_disconnect
                    ret = 0;
                    break;
                case 0x77: // sd_ble_gap_tx_power_set
                    ret = 0;
                    break;

                case 0x7A: // FDS recovery / flash init family
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x7A|fds|arg0=0x{0:X}", r0);
                    ret = 0;
                    break;

                case 0x7C: // sd_ble_gap_device_name_set(p_write_perm=r0, p_name=r1, len=r2)
                {
                    var name = "";
                    if(r1 != 0 && r2 > 0 && r2 < 64)
                    {
                        var b = machine.GetSystemBus(this).ReadBytes(r1, (int)r2);
                        name = Encoding.UTF8.GetString(b);
                        deviceName.Clear();
                        deviceName.Append(name);
                    }
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x7C|device_name={0}", name);
                    ret = 0;
                    break;
                }

                case 0x7E: // sd_ble_gap_authenticate(conn, p_sec_params)
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x7E|gap_authenticate|conn={0}|params=0x{1:X}", r0, r1);
                    ret = 0;
                    break;
                case 0x7F: // sd_ble_gap_sec_params_reply(conn, sec_status, p_sec_params, p_sec_keyset)
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x7F|sec_params_reply|conn={0}|status={1}|params=0x{2:X}|keyset=0x{3:X}", r0, r1, r2, r3);
                    if(r1 == 0)
                    {
                        bleEvents.Add(BuildRawGapEvent(0x14, 0x30)); // SEC_INFO_REQUEST
                        PendSoftDeviceIrq();
                        this.Log(LogLevel.Info, "R1SHIM|svc|0x7F|queued_sec_info_request|info=0x14");
                    }
                    ret = 0;
                    break;
                case 0x86: // sd_ble_gap_sec_info_reply(conn, p_enc_info, p_id_info, p_sign_info)
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x86|sec_info_reply|conn={0}|enc=0x{1:X}|id=0x{2:X}|sign=0x{3:X}", r0, r1, r2, r3);
                    bleEvents.Add(BuildRawGapEvent(0x19, 0x30)); // AUTH_STATUS (success)
                    var secUpd = BuildRawGapEvent(0x1A, 0x10);  // CONN_SEC_UPDATE
                    // Firmware 2.5.0.0005 reads sec_mode at byte 8; byte 6 triggers encryption error 0x1006.
                    secUpd[8] = 0x20;
                    bleEvents.Add(secUpd);
                    PendSoftDeviceIrq();
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x86|queued_sec_complete|auth=0x19|update=0x1A");
                    ret = 0;
                    break;
                case 0x88: // sd_ble_gap_rssi_get
                    ret = 0;
                    break;
                case 0x8F: // sd_ble_gap_phy_update
                    ret = 0;
                    break;
                case 0x90: // sd_ble_gap_data_length_update
                    ret = 0;
                    break;

                case 0xA5: // sd_ble_gattc_exchange_mtu_request
                    ret = 0;
                    break;

                case 0xA8: // sd_ble_gatts_service_add(type, p_uuid, p_handle)
                {
                    ushort uuid = r1 != 0 ? Read16(r1) : (ushort)0;
                    byte uuidType = r1 != 0 ? ReadByteMem((ulong)r1 + 2) : (byte)0;
                    ushort svcHandle;
                    if(uuid == 0xFE59) svcHandle = 0x0F00;
                    else { svcHandle = nextGattServiceHandle; nextGattServiceHandle = (ushort)(nextGattServiceHandle + 0x20); }
                    if(r2 != 0) WriteBytes(r2, BitConverter.GetBytes(svcHandle));
                    ret = 0;
                    this.Log(LogLevel.Info, "R1SHIM|svc|0xA8|service_add|uuid=0x{0:X4}|type={1}|handle=0x{2:X4}", uuid, uuidType, svcHandle);
                    break;
                }

                case 0xAA: // sd_ble_gatts_characteristic_add(service_handle, p_char_md, p_attr_value, p_handles)
                {
                    ushort svcHandle = (ushort)r0;
                    ushort uuid = 0;
                    ushort valueHandle;
                    ushort cccdHandle;
                    if(r2 != 0)
                    {
                        var pUuid = Read32(r2);
                        if(pUuid != 0) uuid = Read16(pUuid);
                    }
                    if(svcHandle == 0x0F00)
                    {
                        valueHandle = (ushort)(0x0F10 + (nextGattCharHandle - 0x0012));
                        nextGattCharHandle = (ushort)(nextGattCharHandle + 2);
                        cccdHandle = (ushort)(valueHandle + 1);
                    }
                    else if(uuid >= 0x0010 && uuid <= 0x0013)
                    {
                        // BAE8 custom characteristics use the same short value handles the host writes.
                        valueHandle = uuid;
                        cccdHandle = (ushort)(0x0040 + (uuid - 0x0010));
                    }
                    else
                    {
                        valueHandle = nextGattCharHandle;
                        nextGattCharHandle = (ushort)(nextGattCharHandle + 2);
                        cccdHandle = (ushort)(valueHandle + 1);
                    }
                    if(r3 != 0)
                    {
                        // ble_gatts_char_handles_t {value_handle, user_desc_handle, cccd_handle, sccd_handle}
                        var hb = new byte[8];
                        Put16(hb, 0, valueHandle);
                        Put16(hb, 2, 0);
                        Put16(hb, 4, cccdHandle);
                        Put16(hb, 6, 0);
                        WriteBytes(r3, hb);
                    }
                    var initLen = r2 != 0 ? Read16((ulong)r2 + 8) : 0;
                    var initPtr = r2 != 0 ? Read32((ulong)r2 + 12) : 0;
                    var initData = new byte[0];
                    if(initPtr != 0 && initLen > 0 && initLen <= 512)
                    {
                        try { initData = machine.GetSystemBus(this).ReadBytes(initPtr, initLen); } catch { initData = new byte[0]; }
                    }
                    gattValues[valueHandle] = initData;
                    gattValues[cccdHandle] = new byte[2];
                    gattCccdByValue[valueHandle] = cccdHandle;
                    ret = 0;
                    firmwareLogs.Add(string.Format("R1LOGS|DBG|char_add|svc=0x{0:X4}|uuid=0x{1:X4}|r1=0x{2:X8}|r2=0x{3:X8}|value=0x{4:X4}|cccd=0x{5:X4}|ilen={6}|iptr=0x{7:X8}|ioff={8}|max={9}", svcHandle, uuid, r1, r2, valueHandle, cccdHandle, initLen, initPtr, r2 != 0 ? Read16((ulong)r2 + 10) : 0, r2 != 0 ? Read16((ulong)r2 + 16) : 0));
                    this.Log(LogLevel.Info, "R1SHIM|svc|0xAA|char_add|svc=0x{0:X4}|uuid=0x{1:X4}|value=0x{2:X4}", svcHandle, uuid, valueHandle);
                    break;
                }

                case 0xAD: // sd_ble_gatts_value_get(conn_handle, handle, p_value)
                {
                    var handle = (ushort)r1;
                    byte[] stored;
                    if(r2 == 0 || !gattValues.TryGetValue(handle, out stored))
                    {
                        firmwareLogs.Add(string.Format("R1LOGS|DBG|value_get|conn=0x{0:X4}|handle=0x{1:X4}|err=missing", r0, handle));
                        ret = 7; // NRF_ERROR_INVALID_PARAM
                        break;
                    }
                    var len = Read16(r2);
                    var off = Read16((ulong)r2 + 2);
                    var buf = Read32((ulong)r2 + 4);
                    if(len > 512) len = 512;
                    var available = stored.Length > off ? stored.Length - off : 0;
                    var copy = Math.Min((int)len, available);
                    var outData = new byte[len];
                    if(copy > 0) Array.Copy(stored, off, outData, 0, copy);
                    if(buf != 0 && len > 0) WriteBytes(buf, outData);
                    Write16((ulong)r2, (ushort)copy);
                    firmwareLogs.Add(string.Format("R1LOGS|DBG|value_get|conn=0x{0:X4}|handle=0x{1:X4}|req={2}|len={3}|data={4}", r0, handle, len, copy, BitConverter.ToString(outData, 0, copy).Replace("-", "")));
                    ret = 0;
                    break;
                }

                case 0xAE: // sd_ble_gatts_hvx(conn_handle, p_hvx_params)
                {
                    // ble_gatts_hvx_params_t: handle u16@0, type u8@2, offset u16@4,
                    // p_len u16*@8, p_data u8*@12.
                    if(r1 != 0)
                    {
                        var handle = Read16(r1);
                        var type = ReadByteMem((ulong)r1 + 2);
                        var offset = Read16((ulong)r1 + 4);
                        var plen = Read32((ulong)r1 + 8);
                        var pdata = Read32((ulong)r1 + 12);
                        var len = plen != 0 ? Read16(plen) : 0;
                        var data = (pdata != 0 && len > 0 && len < 512) ? machine.GetSystemBus(this).ReadBytes(pdata, len) : new byte[0];
                        var hex = BitConverter.ToString(data).Replace("-", "");
                        notifications.Add(hex);
                        hvxEntries.Add(string.Format("{{\"conn\":{0},\"handle\":{1},\"type\":{2},\"offset\":{3},\"len\":{4},\"data\":\"{5}\"}}", r0, handle, type, offset, data.Length, hex));
                        firmwareLogs.Add(string.Format("R1LOGS|DBG|hvx|conn=0x{0:X4}|handle=0x{1:X4}|type={2}|offset={3}|len={4}|data={5}", r0, handle, type, offset, len, hex));
                        this.Log(LogLevel.Info, "R1SHIM|svc|0xAE|hvx|handle=0x{0:X4}|type={1}|len={2}|data={3}", handle, type, len, hex);
                        bleValues[handle] = handle;
                        if(plen != 0) Write16(plen, (ushort)data.Length);
                        if(type == 2)
                        {
                            var hvc = new byte[8];
                            Put16(hvc, 0, 0x53); // BLE_GATTS_EVT_HVC
                            Put16(hvc, 2, 4);
                            Put16(hvc, 4, (ushort)r0);
                            Put16(hvc, 6, handle);
                            bleEvents.Add(hvc);
                        }
                        else
                        {
                            var txDone = new byte[8];
                            Put16(txDone, 0, 0x57); // BLE_GATTS_EVT_HVN_TX_COMPLETE
                            Put16(txDone, 2, 3);
                            Put16(txDone, 4, (ushort)r0);
                            txDone[6] = 1;
                            bleEvents.Add(txDone);
                        }
                        PendSoftDeviceIrq();
                    }
                    ret = 0;
                    break;
                }

                case 0xAC: // sd_ble_gatts_value_set(conn_handle, handle, p_value)
                {
                    StoreValueSet((ushort)r1, r2);
                    ret = 0;
                    break;
                }

                case 0xB0: // sd_ble_gatts_rw_authorize_reply on S140; accept value_set-shaped calls too
                {
                    if(r1 <= 0x0FFF && gattValues.ContainsKey((ushort)r1) && r2 != 0)
                    {
                        StoreValueSet((ushort)r1, r2);
                    }
                    else if(r1 != 0 && r2 == 0)
                    {
                        var handle = Read16(r1);
                        if(gattValues.ContainsKey(handle))
                        {
                            var len = Read16((ulong)r1 + 4);
                            var pdata = Read32((ulong)r1 + 6);
                            if(len <= 512 && pdata >= 0x20000000 && pdata < 0x20080000)
                            {
                                var data = len > 0 ? machine.GetSystemBus(this).ReadBytes(pdata, len) : new byte[0];
                                gattValues[handle] = data;
                            }
                        }
                    }
                    ret = 0;
                    break;
                }

                case 0xB5: // sd_ble_gatts_exchange_mtu_reply
                    this.Log(LogLevel.Info, "R1SHIM|svc|0xB5|mtu_reply|conn={0}|mtu={1}", r0, r1);
                    ret = 0;
                    break;

                case 0x67: // BLE GAP privacy/config family called during BLE init
                    this.Log(LogLevel.Info, "R1SHIM|svc|0x67|ble_cfg|r0={0}|r1=0x{1:X}", r0, r1);
                    ret = 0;
                    break;

                case 0x41: // sd_app_evt_wait
                    if(pc == EvtWaitSvc && Read16(WfeUntilPending) == Wfe)
                    {
                        cpu.PC = RegisterValue.Create(WfeUntilPending | 1UL, 32);
                        return;
                    }
                    ret = 0;
                    break;

                default:
                    this.Log(LogLevel.Info, "R1SHIM|svc|UNHANDLED|0x{0:X2}|r0=0x{1:X8}|r1=0x{2:X8}|r2=0x{3:X8}|r3=0x{4:X8}", imm, r0, r1, r2, r3);
                    ret = 0;
                    break;
            }
            this.Log(LogLevel.Debug, "R1SHIM|svc_ret|0x{0:X2}|ret={1}|pc=0x{2:X}", imm, ret, pcBefore);
            ReturnFromSvc(cpu, pc, ret);
        }

        private void StoreValueSet(ushort handle, uint pValue)
        {
            if(pValue == 0) return;
            var len = Read16(pValue);
            var off = Read16((ulong)pValue + 2);
            var pdata = Read32((ulong)pValue + 4);
            if(len > 512) return;
            var data = (pdata != 0 && len > 0 && pdata >= 0x20000000 && pdata < 0x20080000)
                ? machine.GetSystemBus(this).ReadBytes(pdata, len)
                : new byte[0];
            byte[] existing;
            if(!gattValues.TryGetValue(handle, out existing)) existing = new byte[0];
            var end = Math.Max(existing.Length, off + data.Length);
            var merged = new byte[end];
            Array.Copy(existing, merged, existing.Length);
            Array.Copy(data, 0, merged, off, data.Length);
            gattValues[handle] = merged;
            firmwareLogs.Add(string.Format("R1LOGS|DBG|value_set|handle=0x{0:X4}|off={1}|len={2}|data={3}", handle, off, len, BitConverter.ToString(data).Replace("-", "")));
            this.Log(LogLevel.Info, "R1SHIM|svc|value_set|handle=0x{0:X4}|off={1}|len={2}|data={3}", handle, off, len, BitConverter.ToString(data).Replace("-", ""));
        }

        private void Write16(ulong addr, ushort v)
        {
            WriteBytes(addr, new byte[] { (byte)v, (byte)(v >> 8) });
        }

        private static void Put32(byte[] b, int off, uint v)
        {
            b[off] = (byte)v; b[off + 1] = (byte)(v >> 8);
            b[off + 2] = (byte)(v >> 16); b[off + 3] = (byte)(v >> 24);
        }

        private void WriteBytes(ulong addr, byte[] bytes)
        {
            machine.GetSystemBus(this).WriteBytes(bytes, addr);
        }

        private ushort Read16(ulong addr)
        {
            var b = machine.GetSystemBus(this).ReadBytes(addr, 2);
            return (ushort)(b[0] | (b[1] << 8));
        }
        private uint Read32(ulong addr)
        {
            var b = machine.GetSystemBus(this).ReadBytes(addr, 4);
            return (uint)(b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24));
        }
        private byte ReadByteMem(ulong addr)
        {
            return machine.GetSystemBus(this).ReadBytes(addr, 1)[0];
        }

        // SoftDevice owns SWI2_EGU2 (IRQ22) and enables it on enable.
        private void EnableSoftDeviceIrq()
        {
            try
            {
                var bus = machine.GetSystemBus(this);
                // SoftDevice configures SWI2_EGU2 priority below the FreeRTOS
                // syscall threshold (0x40), then enables IRQ22.
                bus.WriteByte(0xE000E416, 0x40);
                bus.WriteDoubleWord(0xE000E100, 1u << 22);
            }
            catch(Exception e) { this.Log(LogLevel.Warning, "R1SHIM|irq22_enable_fail|{0}", e.Message); }
        }

        // SoftDevice signals application events through SWI2_EGU2 (IRQ22).
        private void PendSoftDeviceIrq()
        {
            try { machine.GetSystemBus(this).WriteDoubleWord(0xE000E200, 1u << 22); }
            catch(Exception e) { this.Log(LogLevel.Warning, "R1SHIM|irq22_fail|{0}", e.Message); }
        }

        private static string Escape(string s)
        {
            return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", "\\n").Replace("\r", "\\r");
        }
    }

    public class BitBangBus
    {
        private enum Phase { Idle, AddrBits, AddrAckLow2High, AddrAckWaitRise, AddrAckHighDone, WriteBits, WriteAckLow2High, WriteAckWaitRise, WriteAckHighDone, ReadBits, ReadAckWaitRise, ReadAckWaitFall, Ignored }
        private readonly int busId;
        private readonly IMachine machine;
        public uint BaseAddr { get; internal set; }
        public uint PinScl;
        public uint PinSda;
        public bool PinsLoaded;
        private bool scl = true;
        private bool sda = true;
        private Phase phase = Phase.Idle;
        private int bitCount;
        private byte byteVal;
        private int addr;
        private bool isRead;
        private bool matched;
        private bool devDriveLow;
        private bool masterAck;
        private byte txByte;
        private int txBitPos;
        private readonly Dictionary<int, R1_RegDevice> devices = new Dictionary<int, R1_RegDevice>();
        private R1_RegDevice activeDevice;
        private readonly List<byte> writeLog = new List<byte>();
        private readonly List<byte> readLog = new List<byte>();
        private int readCount;
        private static int traceCount;
        private static readonly bool TraceEnabled = Environment.GetEnvironmentVariable("R1_TRACE_BB") == "1";

        public BitBangBus(int busId, uint baseAddr, IMachine machine)
        {
            this.busId = busId;
            BaseAddr = baseAddr;
            this.machine = machine;
        }

        public void AddDevice(int address, R1_RegDevice device)
        {
            devices[address] = device;
        }

        public bool ReadSdaLevel()
        {
            if(!sda) return false;
            if(devDriveLow) return false;
            return true;
        }

        private bool SampleSda() { return ReadSdaLevel(); }

        public void SetLine(bool isScl, bool high)
        {
            var oldScl = scl;
            var oldSda = sda;
            if(isScl) scl = high; else sda = high;
            if(oldScl && oldSda && scl && !sda)
            {
                LogTransaction("repeated_start");
                if(TraceEnabled) Trace("start");
                OnStart();
                return;
            }
            if(oldScl && !oldSda && scl && sda)
            {
                LogTransaction("stop");
                if(TraceEnabled) Trace(string.Format("stop|wr={0}|rd={1}", BitConverter.ToString(writeLog.ToArray()).Replace("-", ""), readCount));
                phase = Phase.Idle;
                devDriveLow = false;
                return;
            }
            if(!oldScl && scl) OnSclRise();
            else if(oldScl && !scl) OnSclFall();
        }

        private void OnStart()
        {
            phase = Phase.AddrBits;
            bitCount = 0;
            byteVal = 0;
            devDriveLow = false;
            matched = false;
            activeDevice = null;
            isRead = false;
            writeLog.Clear();
            readLog.Clear();
            readCount = 0;
        }

        private void OnSclRise()
        {
            switch(phase)
            {
                case Phase.AddrBits:
                    byteVal = (byte)((byteVal << 1) | (SampleSda() ? 1 : 0));
                    bitCount++;
                    if(bitCount == 8)
                    {
                        addr = byteVal >> 1;
                        isRead = (byteVal & 1) != 0;
                        R1_RegDevice dev;
                        matched = devices.TryGetValue(addr, out dev);
                        activeDevice = matched ? dev : null;
                        if(activeDevice != null) activeDevice.OnStart(isRead);
                        devDriveLow = matched;
                        phase = Phase.AddrAckLow2High;
                        if(TraceEnabled) Trace(string.Format("addr|addr=0x{0:X2}|{1}|matched={2}", addr, isRead ? "R" : "W", matched));
                    }
                    break;
                case Phase.AddrAckWaitRise:
                    phase = Phase.AddrAckHighDone;
                    break;
                case Phase.WriteBits:
                    byteVal = (byte)((byteVal << 1) | (SampleSda() ? 1 : 0));
                    bitCount++;
                    if(bitCount == 8)
                    {
                        var ack = activeDevice != null && activeDevice.WriteByte(byteVal);
                        writeLog.Add(byteVal);
                        if(TraceEnabled) Trace(string.Format("wr|0x{0:X2}|ack={1}", byteVal, ack));
                        devDriveLow = ack;
                        byteVal = 0;
                        bitCount = 0;
                        phase = Phase.WriteAckLow2High;
                    }
                    break;
                case Phase.WriteAckWaitRise:
                    phase = Phase.WriteAckHighDone;
                    break;
                case Phase.ReadAckWaitRise:
                    masterAck = !SampleSda();
                    phase = Phase.ReadAckWaitFall;
                    break;
            }
        }

        private void OnSclFall()
        {
            switch(phase)
            {
                case Phase.AddrAckLow2High:
                    phase = Phase.AddrAckWaitRise;
                    break;
                case Phase.AddrAckHighDone:
                    devDriveLow = false;
                    if(matched)
                    {
                        if(isRead)
                        {
                            txByte = activeDevice.ReadByte();
                            readLog.Add(txByte);
                            if(TraceEnabled) Trace(string.Format("rd|0x{0:X2}|addr=0x{1:X2}", txByte, addr));
                            txBitPos = 0;
                            devDriveLow = (txByte & 0x80) == 0;
                            phase = Phase.ReadBits;
                            readCount = 1;
                        }
                        else
                        {
                            phase = Phase.WriteBits;
                            bitCount = 0;
                            byteVal = 0;
                        }
                    }
                    else phase = Phase.Ignored;
                    break;
                case Phase.WriteAckLow2High:
                    phase = Phase.WriteAckWaitRise;
                    break;
                case Phase.WriteAckHighDone:
                    devDriveLow = false;
                    phase = Phase.WriteBits;
                    break;
                case Phase.ReadBits:
                    txBitPos++;
                    if(txBitPos < 8)
                    {
                        devDriveLow = ((txByte >> (7 - txBitPos)) & 1) == 0;
                    }
                    else
                    {
                        devDriveLow = false;
                        phase = Phase.ReadAckWaitRise;
                    }
                    break;
                case Phase.ReadAckWaitFall:
                    if(masterAck && activeDevice != null)
                    {
                        txByte = activeDevice.ReadByte();
                        readLog.Add(txByte);
                        if(TraceEnabled) Trace(string.Format("rd|0x{0:X2}|addr=0x{1:X2}", txByte, addr));
                        txBitPos = 0;
                        devDriveLow = (txByte & 0x80) == 0;
                        readCount++;
                        phase = Phase.ReadBits;
                    }
                    else
                    {
                        phase = Phase.Ignored;
                    }
                    break;
            }
        }

        private void Trace(string ev) { }

        private void LogTransaction(string kind)
        {
            if(!TraceEnabled || traceCount >= 2000) return;
            if(writeLog.Count == 0 && readLog.Count == 0) return;
            traceCount++;
            R1_Trace.Add(string.Format("R1LOGS|DBG|bb{0}|{1}|addr=0x{2:X2}|{3}|wr={4}|rd={5}",
                busId, kind, addr, isRead ? "R" : "W",
                BitConverter.ToString(writeLog.ToArray()).Replace("-", ""),
                BitConverter.ToString(readLog.ToArray()).Replace("-", "")));
        }
    }

    // GH3X2X PPG AFE register/FIFO/status model (bit-banged i2c_4 at 0x14).
    public class R1_Gh3x2x : R1_RegDevice
    {
        private readonly string name;
        private readonly Queue<byte> fifo = new Queue<byte>();
        private readonly List<byte> fifoRead = new List<byte>();
        private int wearState; // -1 unknown, 0 off, 1 on
        private int statusOverride = -1;
        private int statusReads;
        private int statusWrites;
        private int fifoBurstReads;
        public int FifoWordsQueued { get { return fifo.Count / 4; } }
        public int FifoWordsRead { get; private set; }
        private static readonly bool TraceGh3 = Environment.GetEnvironmentVariable("R1_TRACE_GH3") == "1";

        public R1_Gh3x2x(string name) : base(true)
        {
            this.name = name;
            Reset();
        }

        public void Reset()
        {
            regs.Clear();
            fifo.Clear();
            fifoRead.Clear();
            wearState = -1;
            statusOverride = -1;
            // GH3X2X wake-confirm (0x0036/0x0037 == 0xAA55) and ready bit (0x0718 bit0).
            SetRegister(0x0036, 0xAA);
            SetRegister(0x0037, 0x55);
            SetRegister(0x0718, 0x00);
            SetRegister(0x0719, 0x01);
        }

        public void SetWear(int state) { wearState = state; }
        public void SetStatusOverride(int value) { statusOverride = value & 0xFFFF; }
        public int FifoReadCount { get { return FifoWordsRead; } }
        public int StatusReads { get { return statusReads; } }
        public int StatusWrites { get { return statusWrites; } }
        public int FifoBurstReads { get { return fifoBurstReads; } }

        public void PushWord(byte[] word)
        {
            if(word == null || word.Length != 4) return;
            for(var i = 0; i < 4; i++) fifo.Enqueue(word[i]);
        }

        public void PushWords(byte[] data)
        {
            if(data == null) return;
            var n = data.Length - (data.Length % 4);
            for(var i = 0; i < n; i++) fifo.Enqueue(data[i]);
        }

        private ushort CurrentStatus()
        {
            if(statusOverride >= 0) return (ushort)statusOverride;
            ushort s = 0x0020; // FIFO/status interrupt service path enabled
            if(fifo.Count > 0) s |= 0x0040;
            if(wearState == 1) s |= 0x0400;
            else if(wearState == 0) s |= 0x0800;
            return s;
        }

        protected override void OnPointerSet()
        {
            if(pointer == 0xAAAA)
            {
                fifoRead.Clear();
                fifoRead.AddRange(fifo.ToArray());
                FifoWordsRead += fifoRead.Count / 4;
                fifoBurstReads++;
                fifo.Clear();
                if(TraceGh3) R1_Trace.Add(string.Format("R1LOGS|DBG|gh3|fifo_start|bytes={0}", fifoRead.Count));
            }
        }

        protected override void OnWrite(ushort reg, byte value)
        {
            if(reg == 0x0508 || reg == 0x0509)
            {
                statusWrites++;
                if(TraceGh3) R1_Trace.Add(string.Format("R1LOGS|DBG|gh3|status_write|reg=0x{0:X4}|val=0x{1:X2}", reg, value));
            }
            else if(TraceGh3 && (reg < 0x0500 || reg >= 0x0508))
            {
                R1_Trace.Add(string.Format("R1LOGS|DBG|gh3|write|reg=0x{0:X4}|val=0x{1:X2}", reg, value));
            }
        }

        protected override byte ReadRegister(ushort reg)
        {
            if(reg == 0x0508)
            {
                statusReads++;
                var st = CurrentStatus();
                if(TraceGh3) R1_Trace.Add(string.Format("R1LOGS|DBG|gh3|status_read|hi=0x{0:X2}|fifo={1}|wear={2}", (byte)(st >> 8), fifo.Count / 4, wearState));
                return (byte)(st >> 8);
            }
            if(reg == 0x0509) return (byte)(CurrentStatus() & 0xFF);
            if(reg == 0x050A)
            {
                var count = (ushort)(fifo.Count / 4);
                if(TraceGh3) R1_Trace.Add(string.Format("R1LOGS|DBG|gh3|fifo_count|count={0}", count));
                return (byte)(count >> 8);
            }
            if(reg == 0x050B) return (byte)((fifo.Count / 4) & 0xFF);
            if(reg >= 0xAAAA && reg < 0xAAAA + fifoRead.Count)
            {
                return fifoRead[reg - 0xAAAA];
            }
            byte v;
            if(regs.TryGetValue(reg, out v)) return v;
            return 0;
        }
    }

    // GXT310X0/X2 skin temperature sensor model (bit-banged i2c_2 at 8-bit 0x90/0x94).
    public class R1_Gxt310x : R1_RegDevice
    {
        private readonly string name;
        private int tempMilliC = 36500;
        private static readonly bool TraceGxt = Environment.GetEnvironmentVariable("R1_TRACE_GH3") == "1";

        public R1_Gxt310x(string name) : base(false)
        {
            this.name = name;
            Reset();
        }

        public void Reset()
        {
            regs.Clear();
            tempMilliC = 36500;
            SetRegister(0x03, 0x50);
            SetRegister(0x04, 0x50);
        }

        public void SetTemperatureMilliC(int value) { tempMilliC = value; }
        public int TemperatureMilliC { get { return tempMilliC; } }

        protected override byte ReadRegister(ushort reg)
        {
            if(reg == 0x03 || reg == 0x04) return 0x50; // GXT310X chip ID
            if(reg == 0x00 || reg == 0x01)
            {
                var raw = (int)Math.Round(tempMilliC * 128.0 / 1000.0);
                if(raw > 32767) raw = 32767;
                if(raw < -32768) raw = -32768;
                return reg == 0x00 ? (byte)((raw >> 8) & 0xFF) : (byte)(raw & 0xFF);
            }
            byte v;
            if(regs.TryGetValue(reg, out v)) return v;
            return 0;
        }
    }

    public class R1_ConstRegDevice : R1_RegDevice
    {
        private readonly string name;
        private readonly byte defaultRead;
        public R1_ConstRegDevice(string name, byte defaultRead, bool wide = false) : base(wide)
        {
            this.name = name;
            this.defaultRead = defaultRead;
        }
        protected override byte ReadRegister(ushort reg)
        {
            byte v;
            if(regs.TryGetValue(reg, out v)) return v;
            return defaultRead;
        }
    }

    public class R1_RegDevice
    {
        protected readonly Dictionary<ushort, byte> regs = new Dictionary<ushort, byte>();
        protected ushort pointer;
        protected bool pointerSet;
        private readonly bool wide;
        private byte highByte;
        private bool highSet;
        public R1_RegDevice(bool wide = false)
        {
            this.wide = wide;
        }
        public void SetRegister(ushort reg, byte value) { regs[reg] = value; }
        public virtual void OnStart(bool read) { pointerSet = false; highSet = false; }
        public virtual bool WriteByte(byte b)
        {
            if(!pointerSet)
            {
                if(wide && !highSet)
                {
                    highByte = b;
                    highSet = true;
                    return true;
                }
                pointer = wide ? (ushort)((highByte << 8) | b) : b;
                pointerSet = true;
                highSet = false;
                OnPointerSet();
            }
            else
            {
                regs[pointer] = b;
                OnWrite(pointer, b);
                pointer++;
            }
            return true;
        }
        public virtual byte ReadByte()
        {
            var v = ReadRegister(pointer);
            pointer++;
            return v;
        }
        protected virtual void OnPointerSet() { }
        protected virtual void OnWrite(ushort reg, byte value) { }
        protected virtual byte ReadRegister(ushort reg)
        {
            byte v;
            return regs.TryGetValue(reg, out v) ? v : (byte)0;
        }
    }

    // QMA6100 accelerometer register file (TWIM1 / firmware i2c_1 at 0x12).
    public class R1_Qma6100 : II2CPeripheral
    {
        public int ChipIdReads;
        public int InitWrites;
        private readonly IMachine machine;
        private readonly byte[] regs = new byte[256];
        private byte pointer;
        private bool pointerSet;
        private static readonly bool TraceQma = Environment.GetEnvironmentVariable("R1_TRACE_TWIM") == "1";
        public string Label { get; set; }

        public R1_Qma6100(IMachine machine, string label = "qma6100")
        {
            this.machine = machine;
            Label = label;
            Reset();
            if(TraceQma) R1_Trace.Add("R1LOGS|DBG|qma|created|" + label);
        }

        public void Reset()
        {
            for(var i = 0; i < regs.Length; i++) regs[i] = 0;
            regs[0x00] = 0x90; // chip ID expected by board/IMU probe
            regs[0x11] = 0x80; // init status ready
            regs[0x33] = 0x05; // init done / variant
        }

        private void Trace(string op, byte[] data)
        {
            if(TraceQma) R1_Trace.Add(string.Format("R1LOGS|DBG|qma|{0}|{1}|{2}", Label, op, BitConverter.ToString(data).Replace("-", "")));
        }

        public void Write(byte[] data)
        {
            if(data == null || data.Length == 0) return;
            if(TraceQma) Trace("W", data);
            if(!pointerSet)
            {
                pointer = data[0];
                pointerSet = true;
                for(var i = 1; i < data.Length; i++)
                {
                    WriteRegister(pointer, data[i]);
                    pointer++;
                }
            }
            else
            {
                for(var i = 0; i < data.Length; i++)
                {
                    WriteRegister(pointer, data[i]);
                    pointer++;
                }
            }
        }

        private void WriteRegister(byte reg, byte value)
        {
            regs[reg] = value;
            // QMA6100 reports FIFO/init completion codes instead of echoing the
            // command byte written to these control registers.
            if(reg == 0x33 && value == 0x08)
            {
                regs[0x33] = 0x05;
                InitWrites++;
            }
        }

        public byte[] Read(int count = 1)
        {
            if(pointer == 0x00 && count > 0 && regs[0] == 0x90)
            {
                ChipIdReads++;
            }
            var result = new byte[count];
            for(var i = 0; i < count; i++)
            {
                result[i] = regs[pointer];
                pointer++;
            }
            if(TraceQma) Trace("R", result);
            return result;
        }

        public void FinishTransmission()
        {
            pointerSet = false;
        }
    }

    // IQS7211E touch controller register file (TWIM0 / firmware i2c_0 at 0x56).
    public class R1_Iqs7211e : II2CPeripheral
    {
        private readonly IMachine machine;
        // The runtime report burst at 0xE0 extends through 0x109.
        private readonly byte[] regs = new byte[0x200];
        private int pointer;
        private bool pointerSet;
        private static readonly bool TraceIqs = Environment.GetEnvironmentVariable("R1_TRACE_TWIM") == "1";
        public string Label { get; set; }

        public R1_Iqs7211e(IMachine machine, string label = "iqs7211e")
        {
            this.machine = machine;
            Label = label;
            Reset();
            if(TraceIqs) R1_Trace.Add("R1LOGS|DBG|iqs|created|" + label);
        }

        public void Reset()
        {
            for(var i = 0; i < regs.Length; i++) regs[i] = 0;
            regs[0x00] = 0x58; // IQS7211E product/chip id
            regs[0x01] = 0x00;
            regs[0x0F] = 0x80; // status: reset occurred -> firmware initializes controller
            regs[0x10] = 0x00;
            regs[0x11] = 0x00;
            regs[0x12] = 0x00;
            regs[0x13] = 0x00;
            regs[0x14] = 0x00;
            pointer = 0;
            pointerSet = false;
        }

        public void SetTouchFrame(bool active, int coord, int signal)
        {
            // Narrow-panel mode reads 21 little-endian channel words at 0xE0.
            const int reportWords = 21;
            var word = active ? (ushort)Math.Max(0, Math.Min(0xFFFF, signal)) : (ushort)0;
            for(var i = 0; i < reportWords; i++)
            {
                regs[0xE0 + i * 2] = (byte)(word & 0xFF);
                regs[0xE0 + i * 2 + 1] = (byte)(word >> 8);
            }
            // Keep the ATI bits clear: the 0x748BC path interprets bit 3 as an
            // ATI fault, not as touch validity. Coordinate and mean channel
            // signal distinguish a press from release in the 0x98BE0 callback.
            regs[0x0F] = (byte)(active ? 1 : 0);
            regs[0x10] = 0x00;
            regs[0x11] = 0x00;
            regs[0x12] = 0x00;
            var c = active ? (ushort)Math.Max(0, Math.Min(0xFFFF, coord)) : (ushort)0xFFFF;
            regs[0x13] = (byte)(c & 0xFF);
            regs[0x14] = (byte)(c >> 8);
        }

        private void Trace(string op, byte[] data)
        {
            if(TraceIqs) R1_Trace.Add(string.Format("R1LOGS|DBG|iqs|{0}|{1}|{2}", Label, op, BitConverter.ToString(data).Replace("-", "")));
        }

        public void Write(byte[] data)
        {
            if(data == null || data.Length == 0) return;
            if(TraceIqs) Trace("W", data);
            var first = 0;
            if(!pointerSet)
            {
                pointer = data[0];
                pointerSet = true;
                first = 1;
            }
            for(var i = first; i < data.Length; i++)
            {
                if(pointer < regs.Length) regs[pointer] = data[i];
                pointer = (pointer + 1) % regs.Length;
            }
        }

        public byte[] Read(int count = 1)
        {
            var result = new byte[count];
            for(var i = 0; i < count; i++)
            {
                result[i] = pointer < regs.Length ? regs[pointer] : (byte)0;
                if(pointer == 0x0F && (regs[pointer] & 0x80) != 0) regs[pointer] &= 0x7F;
                pointer = (pointer + 1) % regs.Length;
            }
            if(TraceIqs) Trace("R", result);
            return result;
        }

        public void FinishTransmission()
        {
            pointerSet = false;
        }
    }

    // Generic I2C register-file device used for board bring-up and probe logging.
    public class R1_I2CDevice : II2CPeripheral
    {
        private readonly IMachine machine;
        private string label;
        public string Label { get { return label; } set { label = value; } }
        private readonly Dictionary<byte, byte> regs = new Dictionary<byte, byte>();
        private byte pointer;
        private bool pointerSet;
        private int readRemaining;
        private readonly List<byte> rx = new List<byte>();
        public R1_I2CDevice(IMachine machine, string label = "i2c")
        {
            this.machine = machine;
            this.label = label;
        }
        public void Reset() { pointer = 0; pointerSet = false; rx.Clear(); }

        public void Write(byte[] data)
        {
            if(data == null || data.Length == 0) return;
            this.Log(LogLevel.Debug, "R1I2C|{0}|W|{1}", label, BitConverter.ToString(data).Replace("-", ""));
            if(!pointerSet)
            {
                pointer = data[0];
                pointerSet = true;
                for(var i = 1; i < data.Length; i++) { regs[pointer] = data[i]; pointer++; }
                rx.Clear();
                for(var i = 1; i < data.Length; i++) rx.Add(data[i]);
                // For 16-bit-register address devices, keep both bytes in rx for now.
                if(data.Length >= 2 && data[0] == 0 && data.Length <= 3) { /* ambiguous */ }
            }
            else
            {
                for(var i = 0; i < data.Length; i++) { regs[pointer] = data[i]; pointer++; }
            }
        }

        public byte[] Read(int count = 1)
        {
            var result = new byte[count];
            for(var i = 0; i < count; i++)
            {
                byte v;
                if(!regs.TryGetValue(pointer, out v)) v = 0;
                result[i] = v;
                pointer++;
            }
            this.Log(LogLevel.Debug, "R1I2C|{0}|R|{1}", label, BitConverter.ToString(result).Replace("-", ""));
            return result;
        }

        public void FinishTransmission()
        {
            // Reset for next transaction; a write without stop followed by read keeps pointer.
            pointerSet = false;
            rx.Clear();
        }
    }
}
