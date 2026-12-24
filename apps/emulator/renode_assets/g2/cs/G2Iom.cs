//
// Even G2 Apollo510B -- IOM0..7 (I2C master) behavioural model, native C# port of
// g2emu/py/iom_i2c.py (same register protocol, same device maps, same side effects).
// Loaded on the fly by Renode: `include @G2Iom.cs` in the .resc BEFORE the platform, then
// `iom: G2emu.G2Iom @ sysbus 0x40050000` (size 0x8000) in the .repl.
//
// Registers (per IOM, offset & 0xFFF; IOM index = offset >> 12):
//   DEVCFG   0x2c4  <- I2C device address (7-bit)
//   FIFOPUSH 0x10c  -> TX bytes, LSB-first
//   CMD      0x120  -> (TSIZE<<8)|DIR ; DIR 1=write, 2=read
//   FIFOPOP  0x108  <- RX bytes, LSB-first
//   STATUS 0x248 = 4 (idle), INTSTAT 0x204 = 1 (CMDCMP), CMDSTAT 0x12c = 0, FIFOPTR 0x100 = 0x00202000
// Everything else is plain storage keyed by the exact access offset (like the Python dict).
//
// Device maps (docs/g2-device-registers.md):
//   nPM1300 PMIC 0x6B (16-bit reg addr, byte regs), ICM-45608 IMU 0x68/0x69 (WHO_AM_I 0x72=0x81),
//   OPT3007 ALS 0x44-0x47 (16-bit regs MSB-first: 0x7F=0x3001, 0x7E=0x5449, 0x01=0xC810,
//   0x00 = result, exponent in bits 15:12 and mantissa in bits 11:0),
//   CY8C4046 touch controller 0x0C on IOM5 (register 1 version, 3=16-byte gesture report,
//   5=save proximity baseline, 6=2-byte baseline, 7=write threshold + 3-byte raw ACK 07 00 17,
//   8=2-byte gesture threshold); any other address: ACK + zeros (benign stub, NOT faithful).
//
// The default firmware platform keeps instant completion. strictI2c enables timed
// completion and NAK for unmodeled I2C addresses, excluding the EM9305 SPI controller.
//
// ICM-45608 (repl `icmModel: true`, the default): the IMU is modelled as an ICM-456xx register file
// instead of plain storage, because the firmware's TDK driver depends on four hardware behaviours:
//   * Indirect registers (IREG): IREG_ADDR_15_8 0x7C / IREG_ADDR_7_0 0x7D latch a 16-bit address,
//     IREG_DATA 0x7E reads/writes that register and auto-increments the address (driver 0x528208
//     read_ireg: write 0x7C+2 bytes, read 0x7E; 0x52827a write_ireg: write 0x7C+3 bytes, 0x7E...).
//   * IPREG_MISC 0xA297 bit 1 (EDMP idle) clears while a host command is pending. The driver's
//     edmp_wait_for_idle (0x527556) polls this bit with a 1 s budget in 5 us steps; with plain
//     storage it never saw the bit and spun all 200,000 passes (each pass an indirect read =
//     two IOM4 transfers + IOM4 power up/down) before giving up with INV_IMU_ERROR_TIMEOUT (-4).
//   * MISC2 0x7F bit 1 SOFT_RST self-clears and resets the register file; INT1_STATUS0 0x19 bit 7
//     (RESET_DONE) is then set, clear-on-read (also set after power-on). The driver's soft reset
//     (0x5251ec..0x525290) returns -1 if it does not see RESET_DONE.
//   * FIFO_CONFIG2 0x20 bit 7 FIFO_FLUSH self-clears (driver 0x52559c polls it, 1 s / 100 us).
//   * I2C master: the driver writes a command block into the indirect space (0x58357c), sets bit 0
//     of I2CM_CONTROL 0xA216 (0x583614) and then waits, WITHOUT a timeout (0x527b50), for bit 5 of
//     INT1_STATUS1 0x1A, then checks I2CM_STATUS 0xA218 & 0x3D == 0. The model completes the
//     transfer after a nominal 100 us and answers for the magnetometer at 0x1E (chip ID 0x45).
//   * Sample FIFO: 32-byte frames at the accelerometer rate, FIFO count and data registers, and
//     INT1 (GPIO38, active high pulse) at the watermark. The accelerometer reads gravity for the
//     pitch set with SetHeadPitch.
//   * eDMP output: the eDMP firmware that turns raw samples into an orientation runs inside the
//     chip and is not emulated. SetHeadPitch synthesizes its result instead, the GAF quaternion the
//     chip puts in the external-sensor slots of a FIFO frame. The head-up decision stays in the
//     G2 firmware (0x4c5fec).
// `icmModel: false` restores the old plain-storage behaviour (byte-identical to the original
// Python model before this change), for A/B comparison.
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Antmicro.Renode.Core;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.Timers;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Iom : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, IDisposable
    {
        public G2Iom(IMachine machine, long size = 0x8000, bool icmModel = true, bool strictI2c = false)
        {
            this.machine = machine;
            this.size = size;
            this.icmModel = icmModel;
            this.strictI2c = strictI2c;
            outDir = "./";
            try
            {
                var o = Environment.GetEnvironmentVariable("G2_CAPTURE_OUT");
                if(!string.IsNullOrEmpty(o)) outDir = o.EndsWith("/") ? o : o + "/";
                logEnabled = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("G2_IOM_LOG"));
            }
            catch(Exception) { }
            imuSample = new LimitTimer(machine.ClockSource, 1000000, this, "imuSample", limit: 10000,
                direction: Direction.Ascending, enabled: false, workMode: WorkMode.Periodic,
                eventEnabled: true, autoUpdate: true);
            imuSample.LimitReached += () => (devs[IMU_ADDRESS] as Icm456xx)?.Sample();
            Reset();
        }

        public void Reset()
        {
            CloseLogs();
            imuSample.Enabled = false;
            transfers = new I2cTransfer[8];
            interrupts = new ulong[8];
            mem = new Dictionary<long, ulong>();
            push = new Dictionary<long, List<byte>>();
            pend = new Dictionary<long, Pending>();
            lastreg = new Dictionary<long, int>();
            emTx = new List<byte>();
            emRxQueue = new Queue<byte>();
            emPending = false;
            emPendingLen = 0;
            emPayloadRemaining = 0;
            hookDev = 0;
            hookReg = 0;
            emAclTx.Clear();
            emAclTxLength = 0;
            emBacklog.Clear();
            emConnecting = false;
            emPendingResp = emActiveState;
            hciStage = new uint[64];
            hciStageLen = 0;
            touchDev = new Cy8c4046(this);
            touchStaging = new uint[4];
            devs = new Dictionary<int, Device>
            {
                { 0x6B, new Npm1300() },                                                   // nPM1300 PMIC
                { 0x68, Imu() },                                                           // ICM-45608 IMU
                { IMU_ADDRESS, Imu() },
                { 0x44, Als() }, { 0x45, Als() }, { 0x46, Als() }, { 0x47, Als() },        // OPT3007 ALS
                { 0x0C, touchDev },                                                        // CY8C4046 touch (IOM5)
            };
            // The light and the battery outside the chip survive a chip reset.
            if(ambientLux.HasValue) SetAmbientLight(ambientLux.Value);
            if(batteryPercent.HasValue) SetBattery(batteryPercent.Value, true);
            if(charging.HasValue) SetCharging(charging.Value);
        }

        // Pitch of the wearer's head in degrees, positive up.
        public void SetHeadPitch(double degrees)
        {
            headPitch = degrees;
        }

        // Light in front of the glasses. LUX_PER_COUNT is the calibration the firmware applies without a
        // factory value (`lux_base:78953`), so the lux it logs is the lux set here.
        public void SetAmbientLight(int lux)
        {
            const double LUX_PER_COUNT = 0.078953;
            ambientLux = lux;
            var exponent = 0;
            var mantissa = (int)Math.Ceiling(lux / LUX_PER_COUNT);
            while(mantissa > 0xFFF)
            {
                mantissa = (mantissa + 1) / 2;
                exponent++;
            }
            devs[ALS_ADDRESS].Regs[0x00] = (exponent << 12) | mantissa;
        }

        public void SetBattery(int percent, bool restartGauge)
        {
            batteryPercent = percent;
            ((Npm1300)devs[0x6B]).SetBattery(percent, restartGauge);
        }

        public void SetCharging(bool value)
        {
            charging = value;
            ((Npm1300)devs[0x6B]).SetCharging(value);
        }

        private Device Imu()
        {
            return icmModel ? new Icm456xx(this) : new Device(1, 1, new Dictionary<int, int> { { 0x72, 0x81 } });
        }

        private static Device Als()
        {
            return new Device(1, 2, new Dictionary<int, int> { { 0x7F, 0x3001 }, { 0x7E, 0x5449 }, { 0x01, 0xC810 }, { 0x00, 0x1234 } /* nominal indoor illumination */ });
        }

        public long Size => size;

        public byte ReadByte(long offset) { return (byte)Read(offset); }
        public ushort ReadWord(long offset) { return (ushort)Read(offset); }
        public uint ReadDoubleWord(long offset) { return (uint)Read(offset); }
        public ulong ReadQuadWord(long offset) { return Read(offset); }
        public void WriteByte(long offset, byte value) { Write(offset, value); }
        public void WriteWord(long offset, ushort value) { Write(offset, value); }
        public void WriteDoubleWord(long offset, uint value) { Write(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write(offset, value); }

        private ulong Get(long o)
        {
            return mem.TryGetValue(o, out var v) ? v : 0;
        }

        private void Write(long offset, ulong value)
        {
            var iomIndex = offset >> 12;
            Log(string.Format("W iom{0} {1:x3} {2:x}", iomIndex, offset & 0xFFF, value));
            WriteNoLog(offset, value);
        }

        private void WriteNoLog(long offset, ulong value)
        {
            mem[offset] = value;
            var off = offset & 0xFFF;
            var iom = offset >> 12;
            if(strictI2c && iom != 6)
            {
                CompleteTransfer(iom);
                if(off == INTCLR_OFF)
                {
                    interrupts[iom] &= ~value;
                    return;
                }
            }
            if(off == HOOK_DEV_OFF)
            {
                hookDev = (int)(value & 0x7F);
                HookCap(string.Format("I2C_HOOK DEV 0x{0:x2}", hookDev));
                return;
            }
            if(off == HOOK_REG_OFF)
            {
                hookReg = (int)value;
                return;
            }
            if(off == HOOK_VAL_OFF)
            {
                devs.TryGetValue(hookDev, out var hdev);
                if(hdev != null)
                {
                    hdev.WriteReg(hookReg, (int)value);
                    HookCap(string.Format("I2C_HOOK W dev=0x{0:x2} reg=0x{1:x} val=0x{2:x}", hookDev, hookReg, value));
                }
                else
                {
                    HookCap(string.Format("I2C_HOOK MISS dev=0x{0:x2} reg=0x{1:x}", hookDev, hookReg));
                }
                return;
            }
            if(iom == 5)
            {
                if(off >= TOUCH_REPORT_WORD_OFF && off <= TOUCH_REPORT_WORD_OFF + 0xC)
                {
                    var idx = (int)((off - TOUCH_REPORT_WORD_OFF) / 4);
                    if(idx >= 0 && idx < 4) touchStaging[idx] = (uint)value;
                    return;
                }
                if(off == TOUCH_REPORT_COMMIT_OFF)
                {
                    if(value != 0 && touchDev != null)
                    {
                        var report = new byte[16];
                        for(var w = 0; w < 4; w++)
                        {
                            report[w * 4] = (byte)touchStaging[w];
                            report[w * 4 + 1] = (byte)(touchStaging[w] >> 8);
                            report[w * 4 + 2] = (byte)(touchStaging[w] >> 16);
                            report[w * 4 + 3] = (byte)(touchStaging[w] >> 24);
                        }
                        touchDev.EnqueueReport(report);
                    }
                    return;
                }
            }
            if(iom == 6)
            {
                if(off >= HCI_STAGE_OFF && off < HCI_STAGE_OFF + 0x100)
                {
                    var idx = (int)((off - HCI_STAGE_OFF) / 4);
                    if(idx >= 0 && idx < 64) hciStage[idx] = (uint)value;
                    return;
                }
                if(off == HCI_STAGE_LEN_OFF)
                {
                    hciStageLen = (int)value;
                    return;
                }
                if(off == HCI_STAGE_COMMIT_OFF)
                {
                    if(value != 0) Em9305InjectPacket();
                    return;
                }
                if(off == FIFOPUSH_OFF)
                {
                    emTx.Add((byte)value); emTx.Add((byte)(value >> 8)); emTx.Add((byte)(value >> 16)); emTx.Add((byte)(value >> 24));
                    Log(string.Format("EM9305 TX push {0:x}", value));
                    if(emPending)
                    {
                        var padded = ((emPendingLen + 3) / 4) * 4;
                        if(emTx.Count >= padded)
                        {
                            var tx = new byte[emPendingLen];
                            for(var k = 0; k < emPendingLen && k < emTx.Count; k++) tx[k] = emTx[k];
                            emPending = false;
                            Em9305FullDuplex(iom, tx);
                        }
                    }
                    return;
                }
                if(off == CMD_OFF)
                {
                    var direction6 = (int)(value & 0x3);
                    var tsize6 = (int)((value >> 8) & 0xFFF);
                    Log(string.Format("EM9305 CMD dir={0} len={1} raw={2:x}", direction6, tsize6, value));
                    if(direction6 == 2)
                    {
                        Em9305ReadCmd(iom, tsize6);
                        return;
                    }
                    if(direction6 == 1)
                    {
                        emPending = true;
                        emPendingLen = tsize6;
                        emTx.Clear();
                        return;
                    }
                }
            }
            if(off == FIFOPUSH_OFF)
            {
                if(!push.TryGetValue(iom, out var b))
                {
                    b = new List<byte>();
                    push[iom] = b;
                }
                b.Add((byte)value); b.Add((byte)(value >> 8)); b.Add((byte)(value >> 16)); b.Add((byte)(value >> 24));
            }
            else if(off == CMD_OFF)
            {
                var direction = (int)(value & 0x3);                 // 1=write, 2=read
                var tsize = (int)((value >> 8) & 0xFFF);
                var devAddr = (int)(Get((iom << 12) | DEVCFG_OFF) & 0x7F);
                if(strictI2c && iom != 6 && (direction == 1 || direction == 2))
                {
                    if(transfers[iom] == null)
                    {
                        // Approximate a 400 kHz bus, including the address and ACK bits.
                        transfers[iom] = new I2cTransfer
                        {
                            ReadyAt = Now(machine) + (tsize + 1) * 9.0 / 400000,
                            Address = devAddr,
                            Direction = direction,
                            Size = tsize,
                        };
                    }
                    return;
                }
                Transfer(iom, direction, tsize, devAddr);
            }
        }

        private static double Now(IMachine machine)
        {
            if(machine.SystemBus.TryGetCurrentCPU(out var cpu)) cpu.SyncTime();
            return machine.LocalTimeSource.ElapsedVirtualTime.TotalSeconds;
        }

        private void CompleteTransfer(long iom)
        {
            var transfer = transfers[iom];
            if(transfer == null || Now(machine) < transfer.ReadyAt) return;
            transfers[iom] = null;
            if(!devs.ContainsKey(transfer.Address) || (transfer.Address == 0x0C && iom != 5))
            {
                push.Remove(iom);
                pend.Remove(iom);
                interrupts[iom] |= 0x10; // NAK
                return;
            }
            Transfer(iom, transfer.Direction, transfer.Size, transfer.Address);
            interrupts[iom] |= 1; // CMDCMP
        }

        private void Transfer(long iom, int direction, int tsize, int devAddr)
        {
            devs.TryGetValue(devAddr, out var dev);
            if(direction == 1)                                    // WRITE (register address [+ data])
            {
                if(!push.TryGetValue(iom, out var pb))
                {
                    pb = new List<byte>();
                }
                push[iom] = new List<byte>();
                var aw = dev != null ? dev.Aw : 1;
                var reg = 0;
                for(var i = 0; i < System.Math.Min(aw, pb.Count); i++)
                {
                    reg = (reg << 8) | pb[i];
                }
                lastreg[iom] = reg;
                var touch = dev as Cy8c4046;
                if(touch != null)
                {
                    touch.WriteTransfer(pb, tsize);
                }
                else if(dev != null && pb.Count > aw)
                {
                    var a = reg;
                    // Python: for bval in pb[aw:tsize]
                    var end = System.Math.Min(tsize, pb.Count);
                    for(var i = aw; i < end; i++)
                    {
                        if(dev.Rw == 2 && i + 1 < end)
                        {
                            dev.WriteReg(a, (pb[i] << 8) | pb[++i]);
                        }
                        else
                        {
                            dev.WriteReg(a, pb[i]);
                        }
                        a++;
                    }
                }
            }
            else if(direction == 2)                               // READ (serve device map)
            {
                lastreg.TryGetValue(iom, out var reg);
                var outb = new List<byte>(tsize + 1);
                var touch = dev as Cy8c4046;
                if(touch != null)
                {
                    touch.ReadTransfer(reg, tsize, outb);
                }
                else if(dev != null)
                {
                    var a = reg;
                    while(outb.Count < tsize)
                    {
                        var val16 = dev.ReadReg(a);
                        if(dev.Rw == 2)                           // 16-bit register, MSB-first
                        {
                            outb.Add((byte)(val16 >> 8));
                            outb.Add((byte)val16);
                        }
                        else
                        {
                            outb.Add((byte)val16);
                        }
                        if(!dev.IsPort(a)) a++;
                    }
                    if(outb.Count > tsize)
                    {
                        outb.RemoveRange(tsize, outb.Count - tsize);
                    }
                }
                else                                              // unknown device -> benign zeros
                {
                    for(var i = 0; i < tsize; i++)
                    {
                        outb.Add(0);
                    }
                }
                pend[iom] = new Pending { Bytes = outb.ToArray(), Pos = 0 };
            }
        }

        private ulong Read(long offset)
        {
            var v = ReadNoLog(offset);
            var iomIndex = offset >> 12;
            Log(string.Format("R iom{0} {1:x3} -> {2:x}", iomIndex, offset & 0xFFF, v));
            return v;
        }

        private ulong ReadNoLog(long offset)
        {
            var off = offset & 0xFFF;
            var iom = offset >> 12;
            if(off == HOOK_READ_OFF)
            {
                devs.TryGetValue(hookDev, out var hdev);
                var hv = hdev != null ? (uint)hdev.ReadReg(hookReg) : 0u;
                HookCap(string.Format("I2C_HOOK R dev=0x{0:x2} reg=0x{1:x} -> 0x{2:x}", hookDev, hookReg, hv));
                return hv;
            }
            if(iom == 5 && off == TOUCH_STATUS_OFF)
            {
                return touchDev != null ? (ulong)touchDev.ReportCount : 0ul;
            }
            if(iom == 5 && off == TOUCH_CONSUMED_OFF)
            {
                return touchDev != null ? (ulong)touchDev.ConsumedCount : 0ul;
            }
            if(strictI2c && iom != 6)
            {
                CompleteTransfer(iom);
                if(off == STATUS_OFF) return transfers[iom] == null ? 4UL : 2UL;
                if(off == INTSTAT_OFF) return interrupts[iom];
            }
            switch(off)
            {
            case STATUS_OFF:
                return 0x00000004;                                    // IDLEST, not busy, no error
            case INTSTAT_OFF:
                return 0x00000001;                                    // CMDCMP
            case CMDSTAT_OFF:
                return 0x00000000;
            case FIFOPTR_OFF:
                return 0x00202000;                                    // ample write space + read data
            case FIFOPOP_OFF:
                {
                    ulong w = 0;
                    if(pend.TryGetValue(iom, out var p))
                    {
                        for(var k = 0; k < 4; k++)
                        {
                            if(p.Pos + k < p.Bytes.Length)
                            {
                                w |= (ulong)p.Bytes[p.Pos + k] << (8 * k);
                            }
                        }
                        p.Pos += 4;
                    }
                    return w;
                }
            default:
                return Get(offset);
            }
        }

        private class Device
        {
            public Device(int aw, int rw, Dictionary<int, int> regs)
            {
                Aw = aw;
                Rw = rw;
                Regs = regs ?? new Dictionary<int, int>();
            }

            public virtual int ReadReg(int reg)
            {
                Regs.TryGetValue(reg, out var v);
                return v;
            }

            public virtual void WriteReg(int reg, int value)
            {
                Regs[reg] = value;
            }

            // A port register keeps its address during a burst read.
            public virtual bool IsPort(int reg)
            {
                return false;
            }

            public readonly int Aw;
            public readonly int Rw;
            public readonly Dictionary<int, int> Regs;
        }

        // Nordic nPM1300 PMIC: plain storage except the ADC. Each ADC task completes at once:
        // it raises its MAIN.EVENTSADCSET ready bit (cleared through EVENTSADCCLR) and the result
        // registers hold a healthy battery (VBAT 4.24 V, NTC 25 C, die 25 C, VSYS 4.0 V, small
        // discharge current). With plain storage the ready bits never rose and every result read
        // 0, so npmx_get_adc_measurements failed, the fuel gauge never initialised, the battery
        // read as empty, and the firmware's device_mgr poll (0x568F38) stopped the display once a
        // second from 10 s after boot as a low-battery shutdown.
        private class Npm1300 : Device
        {
            public Npm1300() : base(2, 1, null)
            {
                Regs[ADCIBATMEASSTATUS] = IBAT_DISCHARGING;
                SetResult(ADCVBATRESULTMSB, ADCGP0RESULTLSBS, 0, VBAT_CODE);
                SetResult(ADCNTCRESULTMSB, ADCGP0RESULTLSBS, 2, NTC_25C_CODE);
                SetResult(ADCTEMPRESULTMSB, ADCGP0RESULTLSBS, 4, DIE_25C_CODE);
                SetResult(ADCVSYSRESULTMSB, ADCGP0RESULTLSBS, 6, VSYS_CODE);
                SetResult(ADCVBAT0RESULTMSB, ADCGP1RESULTLSBS, 0, VBAT_CODE);
                SetResult(ADCVBAT1RESULTMSB, ADCGP1RESULTLSBS, 2, VBAT_CODE);
                SetResult(ADCVBAT2RESULTMSB, ADCGP1RESULTLSBS, 4, IBAT_CODE);
                SetResult(ADCVBAT3RESULTMSB, ADCGP1RESULTLSBS, 6, 0);
            }

            // Cell voltage at which the firmware's fuel gauge reports `percent`. The gauge follows a falling
            // voltage over minutes and discards a rise while discharging, but it starts again from the
            // voltage after the charger reports a completed charge. With `restartGauge` the charger does so
            // for the next two status reads.
            public void SetBattery(int value, bool restartGauge)
            {
                percent = value;
                if(restartGauge) chargeCompleteReads = 2;
                UpdatePower();
            }

            public void SetCharging(bool value)
            {
                charging = value;
                UpdatePower();
            }

            private void UpdatePower()
            {
                var full = charging && percent == 100;
                SetVbat(GAUGE_CODES[percent] + (charging ? CHARGING_VBAT_RISE : 0));
                Regs[VBUSINSTATUS] = charging ? 1 : 0;
                Regs[BCHGCHARGESTATUS] = !charging ? 0 : full ? CHARGE_COMPLETED : CHARGE_CONSTANT_CURRENT;
                Regs[ADCIBATMEASSTATUS] = !charging ? 0x04 : full ? 0x08 : 0x0F;
                SetResult(ADCVBAT2RESULTMSB, ADCGP1RESULTLSBS, 4, full ? 0 : IBAT_CODE);
                SetResult(ADCVBAT3RESULTMSB, ADCGP1RESULTLSBS, 6, charging ? VBUS_CODE : 0);
            }

            public override int ReadReg(int reg)
            {
                if(reg == EVENTSADCSET || reg == EVENTSADCCLR) return adcEvents;
                if(reg == BCHGCHARGESTATUS && chargeCompleteReads > 0)
                {
                    chargeCompleteReads--;
                    return CHARGE_COMPLETED;
                }
                return base.ReadReg(reg);
            }

            public override void WriteReg(int reg, int value)
            {
                switch(reg)
                {
                case EVENTSADCSET: adcEvents |= value & 0xff; return;
                case EVENTSADCCLR: adcEvents &= ~value & 0xff; return;
                case TASKVBATMEASURE:
                case TASKDELAYEDVBATMEASURE:
                    if((value & 1) == 0) return;
                    adcEvents |= VBATRDY;
                    if((base.ReadReg(ADCIBATMEASEN) & 1) != 0) adcEvents |= IBATRDY;
                    return;
                case TASKNTCMEASURE: if((value & 1) != 0) adcEvents |= NTCRDY; return;
                case TASKTEMPMEASURE: if((value & 1) != 0) adcEvents |= TEMPRDY; return;
                case TASKVSYSMEASURE: if((value & 1) != 0) adcEvents |= VSYSRDY; return;
                case TASKIBATMEASURE: if((value & 1) != 0) adcEvents |= IBATRDY; return;
                case TASKVBUS7MEASURE: if((value & 1) != 0) adcEvents |= VBUS7V0RDY; return;
                }
                base.WriteReg(reg, value);
            }

            private void SetVbat(int code)
            {
                SetResult(ADCVBATRESULTMSB, ADCGP0RESULTLSBS, 0, code);
                SetResult(ADCVBAT0RESULTMSB, ADCGP1RESULTLSBS, 0, code);
                SetResult(ADCVBAT1RESULTMSB, ADCGP1RESULTLSBS, 2, code);
            }

            private void SetResult(int msbReg, int lsbReg, int lsbPos, int code)
            {
                Regs[msbReg] = code >> 2;
                Regs.TryGetValue(lsbReg, out var lsbs);
                Regs[lsbReg] = (lsbs & ~(3 << lsbPos)) | ((code & 3) << lsbPos);
            }

            private int adcEvents;
            private int chargeCompleteReads;
            private int percent = 84;                      // what the gauge makes of VBAT_CODE
            private bool charging;

            private const int BCHGCHARGESTATUS = 0x0334;
            private const int CHARGE_COMPLETED = 0x02, CHARGE_CONSTANT_CURRENT = 0x08;
            // VBAT result code for each percentage the firmware reports at rest, measured on 2.5.0.14 by
            // restarting its gauge at every code. It never reports 7, 9, 10, 30 or 34, so those take a neighbour.
            private static readonly int[] GAUGE_CODES =
            {
                700, 719, 730, 737, 744, 748, 751, 751, 752, 752, 753, 753, 754, 755, 756, 757, 759, 760, 761, 762,
                763, 764, 765, 766, 767, 768, 769, 770, 771, 773, 773, 774, 775, 777, 777, 778, 779, 780, 781, 782,
                783, 784, 785, 786, 787, 788, 790, 791, 792, 794, 795, 796, 798, 799, 801, 803, 804, 806, 809, 811,
                813, 816, 818, 820, 823, 825, 827, 829, 831, 833, 836, 838, 840, 842, 844, 847, 849, 851, 853, 856,
                858, 860, 862, 865, 867, 869, 872, 874, 876, 879, 881, 883, 885, 886, 887, 888, 889, 890, 891, 893,
                895,
            };
            private const int CHARGING_VBAT_RISE = 4;      // codes; the gauge expects a higher voltage on charge
            private const int VBUSINSTATUS = 0x0207;
            private const int EVENTSADCSET = 0x0002;
            private const int EVENTSADCCLR = 0x0003;
            private const int VBATRDY = 0x01, NTCRDY = 0x02, TEMPRDY = 0x04, VSYSRDY = 0x08, IBATRDY = 0x40, VBUS7V0RDY = 0x80;
            private const int TASKVBATMEASURE = 0x0500, TASKNTCMEASURE = 0x0501, TASKTEMPMEASURE = 0x0502, TASKVSYSMEASURE = 0x0503;
            private const int TASKIBATMEASURE = 0x0506, TASKVBUS7MEASURE = 0x0507, TASKDELAYEDVBATMEASURE = 0x0508;
            private const int ADCIBATMEASSTATUS = 0x0510;
            private const int ADCVBATRESULTMSB = 0x0511, ADCNTCRESULTMSB = 0x0512, ADCTEMPRESULTMSB = 0x0513, ADCVSYSRESULTMSB = 0x0514;
            private const int ADCGP0RESULTLSBS = 0x0515;
            private const int ADCVBAT0RESULTMSB = 0x0516, ADCVBAT1RESULTMSB = 0x0517, ADCVBAT2RESULTMSB = 0x0518, ADCVBAT3RESULTMSB = 0x0519;
            private const int ADCGP1RESULTLSBS = 0x051A;
            private const int ADCIBATMEASEN = 0x0524;
            private const int IBAT_DISCHARGING = 0x08;     // BCHARGERMODE 0b10 (discharge), trickle, valid
            private const int VBAT_CODE = 867;             // 4240 mV * 1023 / 5000 mV full scale
            private const int NTC_25C_CODE = 512;          // NTC at its nominal resistance
            private const int DIE_25C_CODE = 466;          // (394.67 - 25) / 0.7926
            private const int VSYS_CODE = 642;             // 4000 mV * 1023 / 6375 mV full scale
            private const int IBAT_CODE = 10;              // about 11 mA of the 1.12 A discharge full scale
            private const int VBUS_CODE = 682;             // 5 V on the charging contacts
        }

        // TDK InvenSense ICM-456xx (ICM-45608): bank-0 direct registers, the 16-bit indirect space behind
        // IREG_ADDR/IREG_DATA, the I2C master with the magnetometer behind it, and the sample FIFO. The
        // on-chip eDMP is not emulated; its output (the GAF orientation frames in the external-sensor slots
        // of a FIFO frame) is synthesized from the head pose. See the header comment.
        private class Icm456xx : Device
        {
            public Icm456xx(G2Iom owner) : base(1, 1, null)
            {
                this.owner = owner;
                PowerOnReset();
            }

            private void PowerOnReset()
            {
                Regs.Clear();
                Regs[WHO_AM_I] = 0x81;
                Regs[ACCEL_CONFIG0] = 0x06;                           // reset ODR 800 Hz (DS-000577)
                Regs[GYRO_CONFIG0] = 0x06;
                ireg = new Dictionary<int, int>();
                iregAddr = 0;
                resetDone = true;                                     // POR also reports RESET_DONE
                i2cMasterDone = false;
                i2cMasterReadyAt = null;
                fifo.Clear();
                fifoThreshold = false;
                UpdateSampling();
            }

            public override bool IsPort(int reg)
            {
                return reg == FIFO_DATA;
            }

            public override int ReadReg(int reg)
            {
                UpdateI2cMaster();
                switch(reg)
                {
                case IREG_DATA:
                    {
                        var v = Ireg(iregAddr);
                        if(iregAddr == IPREG_MISC)
                        {
                            v = (v & ~EDMP_IDLE) | (i2cMasterReadyAt.HasValue ? 0 : EDMP_IDLE);
                        }
                        iregAddr = (iregAddr + 1) & 0xFFFF;
                        return v;
                    }
                case INT1_STATUS0:
                    {
                        var v = base.ReadReg(reg) | (resetDone ? RESET_DONE : 0) | (fifoThreshold ? FIFO_THS : 0);
                        resetDone = false;                            // clear-on-read
                        fifoThreshold = false;
                        return v;
                    }
                case INT1_STATUS1:
                    {
                        var v = base.ReadReg(reg) | (i2cMasterDone ? I2CM_DONE : 0);
                        i2cMasterDone = false;                        // clear-on-read
                        return v;
                    }
                case FIFO_COUNT_0:
                    return (fifo.Count / FRAME_SIZE) & 0xFF;
                case FIFO_COUNT_1:
                    return (fifo.Count / FRAME_SIZE) >> 8;
                case FIFO_DATA:
                    return fifo.Count > 0 ? fifo.Dequeue() : 0xFF;
                default:
                    return base.ReadReg(reg);
                }
            }

            public override void WriteReg(int reg, int value)
            {
                switch(reg)
                {
                case IREG_ADDR_15_8:
                    iregAddr = (value << 8) | (iregAddr & 0xFF);
                    break;
                case IREG_ADDR_7_0:
                    iregAddr = (iregAddr & 0xFF00) | value;
                    break;
                case IREG_DATA:
                    if(iregAddr == I2CM_CONTROL && (value & I2CM_GO) != 0)
                    {
                        if(!i2cMasterReadyAt.HasValue)
                        {
                            i2cMasterDone = false;
                            i2cMasterReadyAt = Now(owner.machine) + 0.0001;
                        }
                    }
                    ireg[iregAddr] = value;
                    iregAddr = (iregAddr + 1) & 0xFFFF;
                    break;
                case MISC2:
                    if((value & SOFT_RST) != 0)
                    {
                        PowerOnReset();                               // SOFT_RST self-clears
                    }
                    else
                    {
                        base.WriteReg(reg, value);
                    }
                    break;
                case FIFO_CONFIG2:
                    if((value & FIFO_FLUSH) != 0) fifo.Clear();       // flush completes at once
                    base.WriteReg(reg, value & ~FIFO_FLUSH);
                    break;
                default:
                    base.WriteReg(reg, value);
                    if(reg == PWR_MGMT0 || reg == ACCEL_CONFIG0 || reg == FIFO_CONFIG0 || reg == FIFO_CONFIG3)
                    {
                        UpdateSampling();
                    }
                    break;
                }
            }

            // One sample period: queue a FIFO frame and pulse INT1 while the FIFO holds the watermark.
            public void Sample()
            {
                if(fifo.Count + FRAME_SIZE <= FIFO_SIZE)              // the firmware uses stop-on-full
                {
                    foreach(var b in BuildFrame()) fifo.Enqueue(b);
                }
                sampleCount++;
                var watermark = base.ReadReg(FIFO_CONFIG1_0) | (base.ReadReg(FIFO_CONFIG1_1) << 8);
                if(watermark == 0 || fifo.Count / FRAME_SIZE < watermark) return;
                fifoThreshold = true;
                if((base.ReadReg(INT1_CONFIG0) & FIFO_THS) == 0) return;
                var bus = owner.machine.GetSystemBus(owner);          // INT1 is active high, pulsed
                var pins = bus.ReadDoubleWord(GPIO_INPUT_BANK1);
                bus.WriteDoubleWord(GPIO_INPUT_BANK1, pins | INT1_PIN);
                bus.WriteDoubleWord(GPIO_INPUT_BANK1, pins & ~INT1_PIN);
            }

            private void UpdateSampling()
            {
                var odr = base.ReadReg(ACCEL_CONFIG0) & 0xF;
                var running = (base.ReadReg(PWR_MGMT0) & 0x3) != 0 && (base.ReadReg(FIFO_CONFIG0) >> 6) != 0
                    && (base.ReadReg(FIFO_CONFIG3) & 0x3F) == FIFO_FRAME_32 && odr >= 3;
                var period = (ulong)(1250 << odr >> 6);               // 800 Hz at ODR 6, halved per step
                if(running == owner.imuSample.Enabled && (!running || period == owner.imuSample.Limit)) return;
                if(running)
                {
                    owner.imuSample.Limit = period;
                    owner.imuSample.Value = 0;
                }
                owner.imuSample.Enabled = running;
            }

            // Header, accelerometer, gyroscope, ES0 (9 bytes), ES1 (6 bytes), temperature, timestamp.
            // Parsed by the driver at 0x55ac44.
            private byte[] BuildFrame()
            {
                var frame = new byte[FRAME_SIZE];
                var pitch = owner.headPitch * Math.PI / 180;
                frame[0] = 0xE8;                                      // extended, accel, gyro, ODR timestamp
                // Gravity in the head frame, turned back into the sensor frame with the mounting matrix the
                // driver loaded into the eDMP.
                var gravity = new[] { Math.Sin(pitch), 0, Math.Cos(pitch) };
                var lsbPerG = 1024 << ((base.ReadReg(ACCEL_CONFIG0) >> 4) & 7);
                for(var axis = 0; axis < 3; axis++)
                {
                    var g = 0.0;
                    for(var row = 0; row < 3; row++) g += Mounting(row, axis) * gravity[row];
                    PutWord(frame, 2 + axis * 2, (int)Math.Round(g * lsbPerG));
                    PutWord(frame, 8 + axis * 2, (base.ReadReg(PWR_MGMT0) & 0xC) != 0 ? 0 : INVALID_SAMPLE);
                }
                var sources = Ireg(EDMP_GAF_SOURCES) & 3;             // bit 0 magnetometer, bit 1 gyroscope
                frame[1] = (byte)(sources != 0 ? 0x1F : 0x13);        // ES0 and ES1 present, valid, 9-byte ES0
                // With a magnetometer the heading status and the orientation take turns (decoder 0x55dfec).
                if((sources & 1) != 0 && sampleCount % 2 == 0)
                {
                    frame[28] = 3 << 1;                               // magnetometer accuracy: calibrated
                }
                else if(sources != 0)
                {
                    PutWord(frame, 14, (int)Math.Round(Math.Cos(pitch / 2) * 16384));   // w, x, y, z in Q14
                    PutWord(frame, 18, (int)Math.Round(-Math.Sin(pitch / 2) * 16384));
                    frame[28] = 1;                                    // orientation frame
                }
                PutWord(frame, 30, (int)(sampleCount & 0xFFFF));
                return frame;
            }

            private double Mounting(int row, int column)
            {
                var address = EDMP_MOUNTING_MATRIX + (row * 3 + column) * 2;
                return (short)(Ireg(address) | (Ireg(address + 1) << 8)) / 16384.0;
            }

            private static void PutWord(byte[] frame, int offset, int value)
            {
                frame[offset] = (byte)value;
                frame[offset + 1] = (byte)(value >> 8);
            }

            private int Ireg(int address)
            {
                if(address >= EDMP_ODR_DECIMATION && address < EDMP_ODR_DECIMATION + 4)
                {
                    // The eDMP publishes its decimation mask, 1 << (2^ODR - 1). The driver enables the GAF
                    // only when it matches DMP_ODR (0x55dc64).
                    var mask = 1u << ((1 << (base.ReadReg(DMP_ODR) & 7)) - 1);
                    return (int)(mask >> (8 * (address - EDMP_ODR_DECIMATION))) & 0xFF;
                }
                ireg.TryGetValue(address, out var v);
                return v;
            }

            private void UpdateI2cMaster()
            {
                if(!i2cMasterReadyAt.HasValue || Now(owner.machine) < i2cMasterReadyAt.Value) return;
                i2cMasterReadyAt = null;
                ireg[I2CM_CONTROL] &= ~I2CM_GO;
                ireg[I2CM_STATUS] = 0;
                i2cMasterDone = true;
                var write = I2CM_WR_DATA0;
                var read = I2CM_RD_DATA0;
                for(var i = 0; i < 4; i++)
                {
                    var command = Ireg(I2CM_COMMAND_0 + i);
                    var profile = I2CM_DEV_PROFILE0 + ((command >> 6) & 1) * 2;
                    var present = Ireg(profile + 1) == MAGNETOMETER_ADDRESS;
                    var length = command & 0xF;
                    if((command & 0x30) == 0)
                    {
                        for(var k = 1; k < length && present; k++)
                        {
                            magnetometer[(Ireg(write) + k - 1) & 0xFF] = Ireg(write + k);
                        }
                        write += length;
                    }
                    else
                    {
                        for(var k = 0; k < length; k++)
                        {
                            var v = 0;
                            if(present) magnetometer.TryGetValue((Ireg(profile) + k) & 0xFF, out v);
                            ireg[read++] = v;
                        }
                    }
                    if((command & 0x80) != 0) break;
                }
            }

            private readonly G2Iom owner;
            private readonly Queue<byte> fifo = new Queue<byte>();
            private readonly Dictionary<int, int> magnetometer = new Dictionary<int, int> { { 0x01, 0x45 } }; // chip ID
            private double? i2cMasterReadyAt;
            private Dictionary<int, int> ireg;
            private int iregAddr;
            private bool resetDone;
            private bool i2cMasterDone;
            private bool fifoThreshold;
            private long sampleCount;

            private const int PWR_MGMT0 = 0x10;
            private const int FIFO_COUNT_0 = 0x12;
            private const int FIFO_COUNT_1 = 0x13;
            private const int FIFO_DATA = 0x14;
            private const int INT1_CONFIG0 = 0x16;
            private const int INT1_STATUS0 = 0x19;
            private const int FIFO_THS = 0x02;
            private const int RESET_DONE = 0x80;
            private const int INT1_STATUS1 = 0x1A;
            private const int I2CM_DONE = 0x20;                       // INT1_STATUS1 bit 5
            private const int ACCEL_CONFIG0 = 0x1B;
            private const int GYRO_CONFIG0 = 0x1C;
            private const int FIFO_CONFIG0 = 0x1D;
            private const int FIFO_CONFIG1_0 = 0x1E;
            private const int FIFO_CONFIG1_1 = 0x1F;
            private const int FIFO_CONFIG2 = 0x20;
            private const int FIFO_FLUSH = 0x80;
            private const int FIFO_CONFIG3 = 0x21;
            private const int FIFO_FRAME_32 = 0x37;                   // interface, accel, gyro, ES0 and ES1
            private const int FRAME_SIZE = 32;
            private const int FIFO_SIZE = 2048;
            private const int INVALID_SAMPLE = -32768;
            private const int DMP_ODR = 0x27;
            private const int WHO_AM_I = 0x72;
            private const int IREG_ADDR_15_8 = 0x7C;
            private const int IREG_ADDR_7_0 = 0x7D;
            private const int IREG_DATA = 0x7E;
            private const int MISC2 = 0x7F;
            private const int SOFT_RST = 0x02;
            private const int EDMP_ODR_DECIMATION = 0x0188;
            private const int EDMP_MOUNTING_MATRIX = 0x01AC;          // eDMP SRAM: nine Q14 words
            private const int EDMP_GAF_SOURCES = 0x01BE;
            private const int I2CM_COMMAND_0 = 0xA206;
            private const int I2CM_DEV_PROFILE0 = 0xA20E;             // read register, then device address
            private const int I2CM_CONTROL = 0xA216;
            private const int I2CM_GO = 0x01;
            private const int I2CM_STATUS = 0xA218;
            private const int I2CM_RD_DATA0 = 0xA21B;
            private const int I2CM_WR_DATA0 = 0xA233;
            private const int IPREG_MISC = 0xA297;
            private const int EDMP_IDLE = 0x02;
            private const int MAGNETOMETER_ADDRESS = 0x1E;
            private const ulong GPIO_INPUT_BANK1 = 0x40010804;
            private const uint INT1_PIN = 1u << (38 - 32);
        }

        private class Cy8c4046 : Device
        {
            public Cy8c4046(G2Iom owner) : base(1, 1, null)
            {
                this.owner = owner;
            }

            public int ReportCount { get { return reports.Count; } }
            public int ConsumedCount { get { return consumed; } }

            public void WriteTransfer(List<byte> pb, int tsize)
            {
                if(pb.Count >= 3 && pb[0] == 0x07)
                {
                    threshold = pb[1] | (pb[2] << 8);
                    owner.TouchLog(string.Format("CFG write threshold={0}", threshold));
                }
                else if(pb.Count >= 1 && pb[0] == 0x05 && pb.Count == 1)
                {
                    owner.TouchLog("BASELINE save command");
                }
            }

            public void ReadTransfer(int reg, int tsize, List<byte> outb)
            {
                var data = new byte[tsize];
                if(reg == 3 && tsize == 16)
                {
                    if(reports.Count > 0)
                    {
                        var r = reports.Dequeue();
                        Array.Copy(r, 0, data, 0, System.Math.Min(16, r.Length));
                        consumed++;
                        owner.TouchLog(string.Format("REPORT read prox=0x{0:x2} mask=0x{1:x2} diffx={2} speed={3}",
                            r[0], r[1], r[2], r[3]));
                        if(reports.Count == 0) SetTouchPin(true);
                    }
                    else
                    {
                        owner.TouchLog("REPORT read empty");
                        SetTouchPin(true);
                    }
                }
                else if(reg == 6)
                {
                    data[0] = (byte)baseline;
                    if(tsize > 1) data[1] = (byte)(baseline >> 8);
                }
                else if(reg == 8)
                {
                    data[0] = (byte)threshold;
                    if(tsize > 1) data[1] = (byte)(threshold >> 8);
                }
                else if(reg == 7 && tsize == 3)
                {
                    data[0] = 0x07; data[1] = 0x00; data[2] = 0x17;
                    owner.TouchLog("ACK read 07 00 17");
                }
                else if(reg == 1)
                {
                    data[0] = 0x01;
                }
                else if(reg == 4 && tsize == 10)
                {
                    // diff report: leave zeros when no hardware frame is pending
                }
                for(var i = 0; i < tsize; i++) outb.Add(data[i]);
            }

            public void EnqueueReport(byte[] report)
            {
                reports.Enqueue(report);
                owner.TouchLog(string.Format("REPORT enqueue prox=0x{0:x2} mask=0x{1:x2} diffx={2} speed={3}",
                    report[0], report[1], report[2], report[3]));
                if(reports.Count == 1) SetTouchPin(false);
            }

            public override int ReadReg(int reg)
            {
                if(reg == 8) return threshold & 0xff;
                if(reg == 9) return (threshold >> 8) & 0xff;
                if(reg == 6) return baseline & 0xff;
                if(reg == 7) return (baseline >> 8) & 0xff;
                if(reg >= 3 && reg < 19 && reports.Count > 0) return reports.Peek()[reg - 3];
                return 0;
            }

            public override void WriteReg(int reg, int value)
            {
                if(reg == 7) thresholdLo = value & 0xff;
                else if(reg == 8) threshold = thresholdLo | ((value & 0xff) << 8);
                else if(reg == 6) baseline = value & 0xff;
            }

            private void SetTouchPin(bool high)
            {
                try
                {
                    var bus = owner.machine.GetSystemBus(owner);
                    var cur = bus.ReadDoubleWord(0x40010800);
                    var next = high ? (cur | (1u << 27)) : (cur & ~(1u << 27));
                    if(next != cur) bus.WriteDoubleWord(0x40010800, next);
                    owner.TouchLog(string.Format("INT pin {0}", high ? "high" : "low"));
                }
                catch(Exception e) { owner.TouchLog("INT pin update failed: " + e.Message); }
            }

            private readonly G2Iom owner;
            private readonly Queue<byte[]> reports = new Queue<byte[]>();
            private int threshold;
            private int baseline = 1000;
            private int consumed;
            private int thresholdLo;
        }

        private class Pending
        {
            public byte[] Bytes;
            public int Pos;
        }

        private Dictionary<long, ulong> mem;
        private Dictionary<long, List<byte>> push;
        private Dictionary<long, Pending> pend;
        private Dictionary<long, int> lastreg;
        private Dictionary<int, Device> devs;
        private readonly long size;
        private readonly bool icmModel;
        private readonly LimitTimer imuSample;
        private double headPitch;
        private int? ambientLux;
        private int? batteryPercent;
        private bool? charging;
        private const int IMU_ADDRESS = 0x69;
        private const int ALS_ADDRESS = 0x45;

        private void Cap(string s)
        {
            try
            {
                AppendLine("em9305_capture.log", s);
            }
            catch(Exception) { }
        }

        private void TouchCap(string s)
        {
            try
            {
                AppendLine("touch_capture.log", s);
            }
            catch(Exception) { }
        }

        private void TouchLog(string s)
        {
            Log("TOUCH " + s);
            TouchCap(s);
        }

        private void HookCap(string s)
        {
            try
            {
                AppendLine("i2c_hook.log", s);
            }
            catch(Exception) { }
        }

        // Opening a file costs milliseconds on some hosts and the firmware logs many lines per
        // frame, so each log stays open and flushes every line for the runner to read.
        private void AppendLine(string name, string s)
        {
            if(!logs.TryGetValue(name, out var w))
            {
                Directory.CreateDirectory(outDir);
                w = new StreamWriter(new FileStream(outDir + name, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true };
                logs[name] = w;
            }
            w.Write(s + "\n");
        }

        private readonly Dictionary<string, StreamWriter> logs = new Dictionary<string, StreamWriter>();

        public void Dispose()
        {
            CloseLogs();
        }

        // A reset starts new capture files; the runner deletes the old ones, and a stream kept
        // open would go on writing to a deleted file.
        private void CloseLogs()
        {
            if(logFile != null) { logFile.Flush(); logFile.Dispose(); logFile = null; }
            foreach(var w in logs.Values) w.Dispose();
            logs.Clear();
        }

        private static string Hex(byte[] b, int max = 48)
        {
            var sb = new StringBuilder();
            for(var i = 0; i < b.Length && i < max; i++) sb.AppendFormat("{0:x2} ", b[i]);
            return sb.ToString().TrimEnd();
        }

        // No peer is in reach of the controller, so a connection it starts stays open until the
        // host cancels it. The host resets the controller, and loses every link, when the event
        // that ends the attempt does not come.
        private void AnswerHciCommand(int opcode, byte[] tx)
        {
            if(opcode == LeCreateConnection || opcode == LeExtendedCreateConnection)
            {
                emConnecting = true;
                RespondHci(new byte[] { 0x04, 0x0f, 0x04, 0x00, 0x01, (byte)opcode, (byte)(opcode >> 8) });
                return;
            }
            var cancelled = opcode == LeCreateConnectionCancel && emConnecting;
            if(cancelled || opcode == HciReset) emConnecting = false;
            RespondHci(BuildHciCommandComplete(opcode, tx));
            if(cancelled)
            {
                var ended = new byte[22];
                ended[0] = 0x04; ended[1] = 0x3e; ended[2] = 0x13;
                ended[3] = 0x01;                    // LE Connection Complete
                ended[4] = 0x02;                    // Unknown Connection Identifier: cancelled
                RespondHci(ended);
            }
        }

        private void RespondHci(byte[] packet)
        {
            Cap("HCI_RSP " + Hex(packet));
            QueueEmPacket(packet);
        }

        private byte[] BuildHciCommandComplete(int opcode, byte[] tx)
        {
            byte[] ret;
            switch(opcode)
            {
                case 0x2017: // LE Encrypt: key/plaintext and result are little-endian 128-bit blocks.
                {
                    if(tx.Length < 36 || tx[3] < 32)
                    {
                        ret = new byte[] { 0x00 };
                        break;
                    }
                    var key = new byte[16];
                    var plain = new byte[16];
                    for(var i = 0; i < 16; i++)
                    {
                        key[i] = tx[4 + 15 - i];
                        plain[i] = tx[20 + 15 - i];
                    }
                    var cipher = new byte[16];
                    using(var aes = System.Security.Cryptography.Aes.Create())
                    {
                        aes.KeySize = 128;
                        aes.Mode = System.Security.Cryptography.CipherMode.ECB;
                        aes.Padding = System.Security.Cryptography.PaddingMode.None;
                        aes.Key = key;
                        using(var enc = aes.CreateEncryptor())
                        {
                            var encOut = enc.TransformFinalBlock(plain, 0, 16);
                            Array.Copy(encOut, cipher, 16);
                        }
                    }
                    ret = new byte[17];
                    ret[0] = 0x00;
                    for(var i = 0; i < 16; i++) ret[1 + i] = cipher[15 - i];
                    break;
                }
                case 0x1001: // Read Local Version Information: status + 8 bytes
                    ret = new byte[] { 0x00, 0x09, 0x00, 0x00, 0x09, 0x59, 0x00, 0x00, 0x00 };
                    break;
                case 0x2002: // LE Read Buffer Size: mtu=251, count=4
                    ret = new byte[] { 0x00, 0xfb, 0x00, 0x04 };
                    break;
                case 0x2003: // LE Read Local Supported Features (8 bytes)
                case 0x201c: // LE Read Supported States (8 bytes)
                    ret = new byte[] { 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
                    break;
                case 0x200f: // LE Read Filter Accept List Size
                    ret = new byte[] { 0x00, 0x08 };
                    break;
                case 0x2018: // LE Rand (deterministic 8 bytes)
                    ret = new byte[] { 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08 };
                    break;
                case 0x1009: // Read BD_ADDR
                    ret = new byte[] { 0x00, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11 };
                    break;
                case 0x2025: // LE Read Maximum Data Length / resolvable address class
                    ret = new byte[] { 0x00, 0xfb, 0x00, 0x48, 0x08, 0xfb, 0x00, 0x48, 0x08 };
                    break;
                default:
                    ret = new byte[] { 0x00 };
                    break;
            }
            var evt = new byte[6 + ret.Length];
            evt[0] = 0x04; evt[1] = 0x0e;
            evt[2] = (byte)(3 + ret.Length);
            evt[3] = 0x01;
            evt[4] = (byte)(opcode & 0xff);
            evt[5] = (byte)((opcode >> 8) & 0xff);
            Array.Copy(ret, 0, evt, 6, ret.Length);
            return evt;
        }

        private void Em9305FullDuplex(long iom, byte[] tx)
        {
            var sb = new StringBuilder();
            for(var i = 0; i < tx.Length && i < 16; i++) sb.AppendFormat("{0:x2} ", tx[i]);
            Log("EM9305 TX " + sb.ToString());
            Cap("TX " + Hex(tx));
            byte[] resp;
            if(tx.Length == 2 && tx[0] == 0x42)
            {
                // Boot/DFU query: c0 <max chunk size>
                resp = new byte[tx.Length];
                resp[0] = 0xc0;
                if(tx.Length > 1) resp[1] = 0x80;
            }
            else if(tx.Length == 2 && tx[0] == 0x81)
            {
                // Query pending response: header c0 <payload len>, payload read separately.
                // The host may ask before the interrupt for the next held packet, and gives up on
                // the controller when a controller that has data reports none.
                if(emPendingResp.Length == 0 && emBacklog.Count > 0) emPendingResp = emBacklog.Dequeue();
                resp = new byte[tx.Length];
                resp[0] = 0xc0;
                // One byte carries the length, so a longer packet goes out in parts.
                var length = Math.Min(255, emPendingResp.Length);
                if(tx.Length > 1) resp[1] = (byte)length;
                emRxQueue.Clear();
                for(var i = 0; i < length; i++) emRxQueue.Enqueue(emPendingResp[i]);
                emPayloadRemaining = length;
            }
            else
            {
                // Accept data chunks (DFU payload / HCI frames); return zeros.
                resp = new byte[tx.Length];
                if(emAclTxLength != 0)
                {
                    ReceiveEm9305AclChunk(tx);
                }
                else if(tx.Length >= 9 && tx[0] == 0x01 && tx[1] == 0x01 && tx[2] == 0xfd)
                {
                    // EM9305 vendor NVM read command (e.g. trim register 0x901).
                    var r = new byte[15];
                    r[0] = 0x04; r[1] = 0x0e; r[2] = 0x04; r[3] = 0x00;
                    r[4] = tx[1];
                    r[5] = tx[2];
                    r[6] = 0x00;
                    if(BitConverter.ToUInt32(tx, 4) == 0x00402000 && tx[8] == 4)
                    {
                        // Both official bundles carry the same EM9305 image, version 4.4.2.0.
                        r[7] = 0x00; r[8] = 0x02; r[9] = 0x04; r[10] = 0x04;
                        Cap("NVM_RSP firmware version 4.4.2.0");
                    }
                    else
                    {
                        r[7] = 0x80; r[8] = 0x03;
                        Cap("NVM_RSP 8-byte trim record");
                    }
                    emPendingResp = r;
                }
                else if(tx.Length >= 4 && tx[0] == 0x01)
                {
                    // HCI command -> Command Complete with per-opcode return parameters.
                    var opcode = tx[1] | (tx[2] << 8);
                    Log(string.Format("HCI CMD opcode=0x{0:x4} plen={1}", opcode, tx[3]));
                    Cap(string.Format("HCI_CMD opcode=0x{0:x4} plen={1}", opcode, tx[3]));
                    AnswerHciCommand(opcode, tx);
                }
                else if(tx.Length >= 5 && tx[0] == 0x02)
                {
                    ReceiveEm9305AclChunk(tx);
                }
            }
            var padded = ((resp.Length + 3) / 4) * 4;
            var outBytes = new byte[padded];
            for(var i = 0; i < resp.Length; i++) outBytes[i] = resp[i];
            pend[iom] = new Pending { Bytes = outBytes, Pos = 0 };
            var rs = new StringBuilder();
            for(var i = 0; i < resp.Length && i < 16; i++) rs.AppendFormat("{0:x2} ", resp[i]);
            Log("EM9305 RX " + rs.ToString());
        }

        private void ReceiveEm9305AclChunk(byte[] chunk)
        {
            if(emAclTxLength == 0)
            {
                emAclTxLength = 5 + (chunk[3] | (chunk[4] << 8));
            }
            // The controller advertises 128-byte SPI chunks. Credit the HCI packet only
            // after all chunks have arrived, even if the host queries between transfers.
            for(var i = 0; i < chunk.Length && emAclTx.Count < emAclTxLength; i++)
            {
                emAclTx.Add(chunk[i]);
            }
            if(emAclTx.Count != emAclTxLength)
            {
                return;
            }
            var packet = emAclTx.ToArray();
            emAclTx.Clear();
            emAclTxLength = 0;
            Log("HCI ACL TX " + Hex(packet));
            Cap("ACL_TX " + Hex(packet, packet.Length));
            var handle = (packet[1] | (packet[2] << 8)) & 0x0FFF;
            var completed = new byte[] { 0x04, 0x13, 0x05, 0x01, (byte)(handle & 0xff), (byte)(handle >> 8), 0x01, 0x00 };
            Cap("HCI_EVT " + Hex(completed));
            QueueEmPacket(completed);
        }

        private void Em9305ReadCmd(long iom, int tsize)
        {
            var outBytes = new byte[((tsize + 3) / 4) * 4];
            for(var i = 0; i < tsize; i++)
            {
                if(emRxQueue.Count > 0)
                {
                    outBytes[i] = emRxQueue.Dequeue();
                    if(emPayloadRemaining > 0) emPayloadRemaining--;
                }
            }
            pend[iom] = new Pending { Bytes = outBytes, Pos = 0 };
            var rs = new StringBuilder();
            for(var i = 0; i < tsize && i < 16; i++) rs.AppendFormat("{0:x2} ", outBytes[i]);
            Log("EM9305 READ " + rs.ToString());
            Cap("RD " + Hex(outBytes, tsize));
            if(emPayloadRemaining == 0 && tsize > 0)
            {
                emPendingResp = emPendingResp.Skip(255).ToArray();
                // Device deasserts GPIO117 after delivering the complete response payload.
                SetEmIrq(false);
                if(emPendingResp.Length > 0 || emBacklog.Count > 0)
                {
                    // The host arms the next interrupt after this transfer, so the line stays low a while.
                    machine.ScheduleAction(TimeInterval.FromMicroseconds(100), _ => PresentEmBacklog());
                }
            }
        }

        private void PresentEmBacklog()
        {
            if(emPendingResp.Length == 0)
            {
                if(emBacklog.Count == 0) return;
                emPendingResp = emBacklog.Dequeue();
            }
            SetEmIrq(true);
        }

        // The controller holds packets until the host has read the ones before them.
        private void QueueEmPacket(byte[] packet)
        {
            if(emBacklog.Count > 0 || (emPendingResp.Length > 0 && emPendingResp != emActiveState))
            {
                emBacklog.Enqueue(packet);
                return;
            }
            emPendingResp = packet;
            emRxQueue.Clear();
            emPayloadRemaining = 0;
            SetEmIrq(true);
        }

        private void SetEmIrq(bool high)
        {
            try
            {
                var bus = machine.GetSystemBus(this);
                var cur = (uint)bus.ReadDoubleWord(0x4001080C);
                var next = high ? (cur | (1u << 21)) : (cur & ~(1u << 21));
                if(next != cur)
                {
                    bus.WriteDoubleWord(0x4001080C, next);
                    Log(string.Format("EM9305 GPIO117 {0} (was {1:x})", high ? "high" : "low", cur));
                }
            }
            catch(Exception e) { Log("GPIO117 update failed: " + e.Message); }
        }

        private void Em9305InjectPacket()
        {
            var n = System.Math.Min(hciStageLen, 256);
            if(n <= 0) return;
            var packet = new byte[n];
            for(var i = 0; i < n; i++)
            {
                packet[i] = (byte)(hciStage[i / 4] >> (8 * (i % 4)));
            }
            DeliverHciPacket(packet);
        }

        public void InjectHci(string hex)
        {
            var length = hex.Length / 2;
            if(hex.Length % 2 != 0 || length == 0 || length > 256)
            {
                throw new ArgumentException("HCI packet length must be 1..=256 bytes");
            }
            var packet = new byte[length];
            for(var i = 0; i < length; i++)
            {
                packet[i] = Convert.ToByte(hex.Substring(i * 2, 2), 16);
            }
            DeliverHciPacket(packet);
        }

        private void DeliverHciPacket(byte[] packet)
        {
            Log("EM9305 INJECT " + Hex(packet));
            Cap("INJECT " + Hex(packet));
            QueueEmPacket(packet);
        }

        private void Log(string s)
        {
            if(!logEnabled) return;
            if((++logCount) > 400000) { logEnabled = false; return; }
            try
            {
                if(logFile == null)
                {
                    Directory.CreateDirectory(outDir);
                    logFile = new FileStream(outDir + "iom.log", FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
                }
                var b = Encoding.UTF8.GetBytes(s + "\n");
                logFile.Write(b, 0, b.Length);
                if((logCount & 0x3FF) == 0) logFile.Flush();
            }
            catch(Exception) { }
        }

        private readonly IMachine machine;
        private readonly string outDir;
        private List<byte> emTx;
        private Queue<byte> emRxQueue;
        private readonly List<byte> emAclTx = new List<byte>();
        private int emAclTxLength;
        private bool emConnecting;
        private const int HciReset = 0x0c03;
        private const int LeCreateConnection = 0x200d;
        private const int LeCreateConnectionCancel = 0x200e;
        private const int LeExtendedCreateConnection = 0x2043;
        private byte[] emPendingResp;
        private readonly Queue<byte[]> emBacklog = new Queue<byte[]>();
        private static readonly byte[] emActiveState = { 0x04, 0xff, 0x01, 0x01 };
        private bool emPending;
        private int emPendingLen;
        private int emPayloadRemaining;
        private bool logEnabled;
        private FileStream logFile;
        private long logCount;
        private int hookDev;
        private int hookReg;
        private Cy8c4046 touchDev;
        private uint[] touchStaging;
        private uint[] hciStage;
        private int hciStageLen;

        private sealed class I2cTransfer
        {
            public double ReadyAt;
            public int Address;
            public int Direction;
            public int Size;
        }

        private readonly bool strictI2c;
        private I2cTransfer[] transfers;
        private ulong[] interrupts;
        private const long INTCLR_OFF = 0x208;
        private const long STATUS_OFF = 0x248;
        private const long INTSTAT_OFF = 0x204;
        private const long CMDSTAT_OFF = 0x12C;
        private const long FIFOPTR_OFF = 0x100;
        private const long FIFOPOP_OFF = 0x108;
        private const long FIFOPUSH_OFF = 0x10C;
        private const long CMD_OFF = 0x120;
        private const long DEVCFG_OFF = 0x2C4;
        // Emulator-only register injection hook (per IOM, offset 0xE00..0xE0C):
        // 0xE00 W select 7-bit device address, 0xE04 W select register,
        // 0xE08 W write register value, 0xE0C R read register.
        private const long HOOK_DEV_OFF = 0xE00;
        private const long HOOK_REG_OFF = 0xE04;
        private const long HOOK_VAL_OFF = 0xE08;
        private const long HOOK_READ_OFF = 0xE0C;
        // Emulator-only touch report injection hook on IOM5 (offset 0xE20..):
        // 0xE20..0xE2C W four little-endian words = 16-byte CY8C4046 report; 0xE30 W commit (1);
        // 0xE34 R queued report count; 0xE38 R consumed report count.
        private const long TOUCH_REPORT_WORD_OFF = 0xE20;
        private const long TOUCH_REPORT_COMMIT_OFF = 0xE30;
        private const long TOUCH_STATUS_OFF = 0xE34;
        private const long TOUCH_CONSUMED_OFF = 0xE38;
        // Emulator-only HCI packet injection hook on IOM6:
        // 0xE80..0xF7C W stage words (little-endian bytes, up to 256); 0xF80 W length;
        // 0xF84 W commit (1) -> makes EM9305 deliver the packet and assert GPIO117.
        private const long HCI_STAGE_OFF = 0xE80;
        private const long HCI_STAGE_LEN_OFF = 0xF80;
        private const long HCI_STAGE_COMMIT_OFF = 0xF84;
    }

    // Shared PCM-injection queue and emulator-only scratch register block for the
    // Apollo510 audio capture models (I2S0/RX and PDM0).  Firmware-generated DMA writes
    // consume bytes queued through the 0xF00 hook and place them in the firmware's own
    // target buffer at the address/size programmed into the peripheral.
    public class G2AudioPcmQueue
    {
        private readonly Queue<byte> bytes = new Queue<byte>();
        public long InjectedBytes;
        public int Format; // 0 = mono s16le duplicated L/R, 1 = stereo s16le interleaved

        public void Push(ulong value, int count)
        {
            for(var i = 0; i < count; i++) bytes.Enqueue((byte)(value >> (8 * i)));
            InjectedBytes += count;
        }

        public void PushBase64(string encoded)
        {
            var data = System.Convert.FromBase64String(encoded);
            foreach(var value in data) bytes.Enqueue(value);
            InjectedBytes += data.Length;
        }

        public void Clear()
        {
            bytes.Clear();
        }

        public int Count => bytes.Count;

        public bool TryI2sWord(out uint word)
        {
            word = 0;
            if(Format == 1)
            {
                if(bytes.Count < 4) return false;
                var l = (uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8);
                var r = (uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8);
                word = l | (r << 16);
                return true;
            }
            if(bytes.Count < 2) return false;
            var s = (uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8);
            word = s | (s << 16);
            return true;
        }

        public bool TryPdmWord(out uint word)
        {
            word = 0;
            if(Format == 1)
            {
                if(bytes.Count < 4) return false;
                var l = (int)(short)((uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8));
                var r = (int)(short)((uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8));
                var avg = (short)((l + r) / 2);
                word = (((uint)(avg & 0xFF)) << 8) | (((uint)((avg >> 8) & 0xFF)) << 16);
                return true;
            }
            if(bytes.Count < 2) return false;
            var sample = (uint)bytes.Dequeue() | ((uint)bytes.Dequeue() << 8);
            word = ((sample & 0xFF) << 8) | (((sample >> 8) & 0xFF) << 16);
            return true;
        }
    }

    // Apollo510 I2S0 (0x40208000, IRQ44) behavioural model for the GX8002 PCM capture path.
    // Models the I2SDATACFG/I2SIOCFG/I2SCTL/CLKCFG/DMACFG/INTEN/INTSTAT register surface and
    // the two-stage RX DMA pipeline: DMAENNEXTCTRL queues RXDMAADDRNEXT/RXDMATOTCNTNEXT, the
    // model copies the next job into the active RXDMAADDR/RXDMATOTCNT when the prior job ends
    // (self-clearing DMAENNEXTCTRL), fills the firmware buffer with 32-bit stereo words built
    // from injected 16-bit PCM, sets RXDMACPL in RXDMASTAT/INTSTAT and pends NVIC IRQ44.
    // Emulator-only hooks at 0xF00.. allow the Rust adapter to push PCM and read counters:
    //   0xF00 W data bytes (byte/word/dword -> 1/2/4 bytes), 0xF04 W ctrl bit0 clear queue,
    //   bit1 clear counters; 0xF08 R injected bytes, 0xF0C R DMA completions,
    //   0xF10 R DMA bytes written, 0xF14 R queued bytes, 0xF18 RW format (0 mono16, 1 stereo16),
    //   0xF1C R active job, 0xF20 R current RXDMAADDR, 0xF24 R current RXDMATOTCNT.
    public class G2I2s : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize
    {
        public G2I2s(IMachine machine, long size = 0x1000)
        {
            this.machine = machine;
            this.size = size;
            service = new LimitTimer(machine.ClockSource, 1000, this, "g2i2s", limit: 1,
                direction: Direction.Ascending, enabled: true, workMode: WorkMode.Periodic,
                eventEnabled: true, autoUpdate: true);
            service.LimitReached += Tick;
            Reset();
        }

        public long Size => size;

        public void Reset()
        {
            regs = new uint[size / 4];
            pcm = new G2AudioPcmQueue();
            rxActive = false;
            rxTicks = 0;
            rxActiveAddr = 0;
            rxActiveWords = 0;
            completions = 0;
            bytesWritten = 0;
        }

        public byte ReadByte(long offset) { var v = Read32(offset & ~3L); return (byte)(v >> (8 * (int)(offset & 3))); }
        public ushort ReadWord(long offset) { var v = Read32(offset & ~3L); return (ushort)(v >> (8 * (int)(offset & 2))); }
        public uint ReadDoubleWord(long offset) { return Read32(offset); }
        public ulong ReadQuadWord(long offset) { return ((ulong)Read32(offset)) | (((ulong)Read32(offset + 4)) << 32); }
        public void WriteByte(long offset, byte value)
        {
            if(offset == 0xF00) { pcm.Push(value, 1); return; }
            var b = offset & ~3L;
            var shift = 8 * (int)(offset & 3);
            var old = Read32(b);
            Write32(b, (old & ~(0xFFu << shift)) | ((uint)value << shift));
        }
        public void WriteWord(long offset, ushort value)
        {
            if(offset == 0xF00) { pcm.Push(value, 2); return; }
            var b = offset & ~3L;
            var shift = 8 * (int)(offset & 2);
            var old = Read32(b);
            Write32(b, (old & ~(0xFFFFu << shift)) | ((uint)value << shift));
        }
        public void WriteDoubleWord(long offset, uint value) { Write32(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write32(offset, (uint)value); Write32(offset + 4, (uint)(value >> 32)); }

        private uint R(long off) { return regs[(int)(off >> 2)]; }
        private void W(long off, uint v) { regs[(int)(off >> 2)] = v; }

        private uint Read32(long offset)
        {
            offset &= 0xFFC;
            switch(offset)
            {
            case 0xF08: return (uint)pcm.InjectedBytes;
            case 0xF0C: return (uint)completions;
            case 0xF10: return (uint)bytesWritten;
            case 0xF14: return (uint)pcm.Count;
            case 0xF18: return (uint)pcm.Format;
            case 0xF1C: return rxActive ? 1u : 0u;
            case 0xF20: return R(0x208);
            case 0xF24: return R(0x204);
            case 0x028: return 0u; // TXFIFOSTATUS empty
            case 0x20C: return (R(0x20C) & 0x6u) | (rxActive ? 1u : 0u);
            default: return R(offset);
            }
        }

        private void Write32(long offset, uint value)
        {
            offset &= 0xFFC;
            if(offset == 0xF00) { pcm.Push(value, 4); return; }
            switch(offset)
            {
            case 0xF04:
                if((value & 1u) != 0) pcm.Clear();
                if((value & 2u) != 0) { completions = 0; bytesWritten = 0; }
                return;
            case 0xF18: pcm.Format = (int)(value & 3u); return;
            case 0x200: // DMACFG
                W(offset, value);
                if((value & 1u) != 0 && !rxActive && (R(0x21C) & 1u) != 0) LoadNextRx();
                break;
            case 0x20C: // RXDMASTAT: CPL/ERR writable, TIP read-only
                W(offset, (R(offset) & ~0x6u) | (value & 0x6u));
                break;
            case 0x21C: // DMAENNEXTCTRL
                W(offset, value & 3u);
                if((value & 1u) != 0 && (R(0x200) & 1u) != 0 && !rxActive) LoadNextRx();
                break;
            case 0x304:
                W(offset, value);
                UpdateIrq();
                break;
            case 0x308:
                W(0x304, R(0x304) & ~value);
                UpdateIrq();
                break;
            case 0x30C:
                W(0x304, R(0x304) | value);
                UpdateIrq();
                break;
            default:
                W(offset, value);
                break;
            }
        }

        private void LoadNextRx()
        {
            var nextAddr = R(0x224);
            var nextWords = R(0x220) & 0xFFFu;
            W(0x208, nextAddr);
            W(0x204, nextWords);
            W(0x21C, R(0x21C) & ~1u);
            rxActive = nextAddr != 0 && nextWords > 0;
            rxActiveAddr = nextAddr;
            rxActiveWords = nextWords;
            rxTicks = 0;
            if(!rxActive) W(0x21C, R(0x21C) & ~1u);
        }

        private void Tick()
        {
            if(!rxActive) return;
            if((R(0x48) & 0x10u) == 0) return; // I2SCTL.RXEN
            if((R(0x200) & 0x1u) == 0) return; // DMACFG.RXDMAEN
            rxTicks++;
            if(rxTicks < 50) return; // 50 ms per 800-word mono/16 kHz audio buffer
            completeRx();
        }

        private void completeRx()
        {
            var addr = rxActiveAddr;
            var words = (int)Math.Min(rxActiveWords, 0x10000u);
            var data = new byte[words * 4];
            for(var i = 0; i < words; i++)
            {
                uint word;
                if(!pcm.TryI2sWord(out word)) word = 0;
                var j = i * 4;
                data[j] = (byte)word;
                data[j + 1] = (byte)(word >> 8);
                data[j + 2] = (byte)(word >> 16);
                data[j + 3] = (byte)(word >> 24);
            }
            try
            {
                if(addr >= 0x20000000 && addr < 0x30000000)
                    machine.GetSystemBus(this).WriteBytes(data, addr);
            }
            catch(Exception e)
            {
                this.Log(Antmicro.Renode.Logging.LogLevel.Warning, "I2S DMA write failed: {0}", e.Message);
                W(0x20C, R(0x20C) | 0x4u);
            }
            bytesWritten += data.Length;
            completions++;
            W(0x20C, (R(0x20C) & ~0x1u) | 0x2u); // CPL
            W(0x304, R(0x304) | 0x10u);           // RXDMACPL
            rxActive = false;
            // Two-stage pipeline: auto-load queued next job and self-clear DMAENNEXTCTRL.
            if((R(0x21C) & 1u) != 0 && (R(0x200) & 1u) != 0) LoadNextRx();
            UpdateIrq();
        }

        private void UpdateIrq()
        {
            if((R(0x304) & R(0x300)) == 0) return;
            try
            {
                // I2S0 = NVIC IRQ44 -> ISPR1 bit12.
                machine.GetSystemBus(this).WriteDoubleWord(0xE000E204, 1u << 12);
            }
            catch(Exception) { }
        }

        private readonly IMachine machine;
        private readonly long size;
        private readonly LimitTimer service;
        private uint[] regs;
        public void PushPcmBase64(string encoded) => pcm.PushBase64(encoded);

        private G2AudioPcmQueue pcm;
        private bool rxActive;
        private int rxTicks;
        private uint rxActiveAddr;
        private uint rxActiveWords;
        private long completions;
        private long bytesWritten;
    }

    // Apollo510 PDM0 (0x40201000, IRQ48) behavioural model for the DMIC/PDM capture path.
    // Models CTRL/CORECFG/FIFOTHR/INTEN/INTSTAT/DMACFG/DMATARGADDR/DMATOTCOUNT/DMASTAT and the
    // two-stage DMA pipeline.  Each beat is a 32-bit word with the 16-bit PCM sample in bits
    // 23:8 (the format firmware's 0x5b9a68/0x5b9de2 extract).  Completion sets DMASTAT.DMACPL,
    // INTSTAT.DCMP and pends NVIC IRQ48.  Hooks at 0xF00.. mirror G2I2s.
    public class G2Pdm : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize
    {
        public G2Pdm(IMachine machine, long size = 0x1000)
        {
            this.machine = machine;
            this.size = size;
            service = new LimitTimer(machine.ClockSource, 1000, this, "g2pdm", limit: 1,
                direction: Direction.Ascending, enabled: true, workMode: WorkMode.Periodic,
                eventEnabled: true, autoUpdate: true);
            service.LimitReached += Tick;
            Reset();
        }

        public long Size => size;

        public void Reset()
        {
            regs = new uint[size / 4];
            pcm = new G2AudioPcmQueue();
            active = false;
            ticks = 0;
            activeAddr = 0;
            activeTotal = 0;
            ticksMax = 10;
            completions = 0;
            bytesWritten = 0;
        }

        public byte ReadByte(long offset) { var v = Read32(offset & ~3L); return (byte)(v >> (8 * (int)(offset & 3))); }
        public ushort ReadWord(long offset) { var v = Read32(offset & ~3L); return (ushort)(v >> (8 * (int)(offset & 2))); }
        public uint ReadDoubleWord(long offset) { return Read32(offset); }
        public ulong ReadQuadWord(long offset) { return ((ulong)Read32(offset)) | (((ulong)Read32(offset + 4)) << 32); }
        public void WriteByte(long offset, byte value)
        {
            if(offset == 0xF00) { pcm.Push(value, 1); return; }
            var b = offset & ~3L;
            var shift = 8 * (int)(offset & 3);
            var old = Read32(b);
            Write32(b, (old & ~(0xFFu << shift)) | ((uint)value << shift));
        }
        public void WriteWord(long offset, ushort value)
        {
            if(offset == 0xF00) { pcm.Push(value, 2); return; }
            var b = offset & ~3L;
            var shift = 8 * (int)(offset & 2);
            var old = Read32(b);
            Write32(b, (old & ~(0xFFFFu << shift)) | ((uint)value << shift));
        }
        public void WriteDoubleWord(long offset, uint value) { Write32(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write32(offset, (uint)value); Write32(offset + 4, (uint)(value >> 32)); }

        private uint R(long off) { return regs[(int)(off >> 2)]; }
        private void W(long off, uint v) { regs[(int)(off >> 2)] = v; }

        private uint Read32(long offset)
        {
            offset &= 0xFFC;
            switch(offset)
            {
            case 0xF08: return (uint)pcm.InjectedBytes;
            case 0xF0C: return (uint)completions;
            case 0xF10: return (uint)bytesWritten;
            case 0xF14: return (uint)pcm.Count;
            case 0xF18: return (uint)pcm.Format;
            case 0xF1C: return active ? 1u : 0u;
            case 0xF20: return R(0x154);
            case 0xF24: return R(0x250);
            case 0x010: return 0u; // FIFOCNT
            case 0x014: return 0u; // FIFOREAD
            case 0x158: return (R(0x158) & 0x6u) | (active ? 1u : 0u);
            default: return R(offset);
            }
        }

        private void Write32(long offset, uint value)
        {
            offset &= 0xFFC;
            if(offset == 0xF00) { pcm.Push(value, 4); return; }
            switch(offset)
            {
            case 0xF04:
                if((value & 1u) != 0) pcm.Clear();
                if((value & 2u) != 0) { completions = 0; bytesWritten = 0; }
                return;
            case 0xF18: pcm.Format = (int)(value & 3u); return;
            case 0x018: // FIFOFLUSH self-clears
                W(offset, 0);
                break;
            case 0x148: // DMACFG
                W(offset, value);
                if((value & 1u) != 0 && !active && (R(0x168) & 1u) != 0) LoadNext();
                break;
            case 0x158: // DMASTAT
                W(offset, (R(offset) & ~0x6u) | (value & 0x6u));
                break;
            case 0x168: // DMAENNEXTCTRL
                W(offset, value & 1u);
                if((value & 1u) != 0 && (R(0x148) & 1u) != 0 && !active) LoadNext();
                break;
            case 0x104:
                W(offset, value);
                UpdateIrq();
                break;
            case 0x108:
                W(0x104, R(0x104) & ~value);
                UpdateIrq();
                break;
            case 0x10C:
                W(0x104, R(0x104) | value);
                UpdateIrq();
                break;
            default:
                W(offset, value);
                break;
            }
        }

        private void LoadNext()
        {
            var nextAddr = R(0x160);
            var nextTotal = R(0x164) & 0xFFFFFu;
            W(0x154, nextAddr);
            W(0x250, nextTotal);
            W(0x168, R(0x168) & ~1u);
            active = nextAddr != 0 && nextTotal > 0;
            activeAddr = nextAddr;
            activeTotal = nextTotal;
            ticks = 0;
            ticksMax = Math.Max(1, (int)(nextTotal / 64)); // 640B = 10ms at 16 kHz
        }

        private void Tick()
        {
            if(!active) return;
            if((R(0x000) & 0x40u) == 0 || (R(0x000) & 0x1u) == 0) return; // PDM CTRL.EN/CLKEN
            if((R(0x148) & 0x1u) == 0) return; // DMACFG.DMAEN
            ticks++;
            if(ticks < ticksMax) return;
            complete();
        }

        private void complete()
        {
            var total = (int)Math.Min(activeTotal, 0x10000u);
            var words = total / 4;
            var data = new byte[words * 4];
            for(var i = 0; i < words; i++)
            {
                uint word;
                if(!pcm.TryPdmWord(out word)) word = 0;
                var j = i * 4;
                data[j] = (byte)word;
                data[j + 1] = (byte)(word >> 8);
                data[j + 2] = (byte)(word >> 16);
                data[j + 3] = (byte)(word >> 24);
            }
            try
            {
                if(activeAddr >= 0x20000000 && activeAddr < 0x30000000)
                    machine.GetSystemBus(this).WriteBytes(data, activeAddr);
            }
            catch(Exception e)
            {
                this.Log(Antmicro.Renode.Logging.LogLevel.Warning, "PDM DMA write failed: {0}", e.Message);
                W(0x158, R(0x158) | 0x4u);
            }
            bytesWritten += data.Length;
            completions++;
            W(0x158, (R(0x158) & ~0x1u) | 0x2u); // CPL
            W(0x104, R(0x104) | 0x8u);           // DCMP
            active = false;
            if((R(0x168) & 1u) != 0 && (R(0x148) & 1u) != 0) LoadNext();
            UpdateIrq();
        }

        private void UpdateIrq()
        {
            if((R(0x104) & R(0x100)) == 0) return;
            try
            {
                // PDM0 = NVIC IRQ48 -> ISPR1 bit16.
                machine.GetSystemBus(this).WriteDoubleWord(0xE000E204, 1u << 16);
            }
            catch(Exception) { }
        }

        private readonly IMachine machine;
        private readonly long size;
        private readonly LimitTimer service;
        private uint[] regs;
        public void PushPcmBase64(string encoded) => pcm.PushBase64(encoded);

        private G2AudioPcmQueue pcm;
        private bool active;
        private int ticks;
        private int ticksMax;
        private uint activeAddr;
        private uint activeTotal;
        private long completions;
        private long bytesWritten;
    }
}
