//
// Even G2 Apollo510B -- MSPI0..3 (0x40060000, stride 0x1000) behavioural model.
// Adapted for firmware 2.5.0.14 from g2emu's G2Mspi.cs (MIT, see apps/emulator/renode_assets/licenses/g2emu-MIT.txt).
//
// Implements the Ambiq Apollo5 MSPI PIO register set used by the 2.5.0.14 NOR flash driver:
//   CTRL 0x000, ADDR 0x088? (observed), INSTR 0x00C, TXFIFO 0x010, RXFIFO 0x014,
//   TXENTRIES 0x018, RXENTRIES 0x01C, INTEN 0x200, INTSTAT 0x204, INTCLR 0x208, INTSET 0x20C.
// Completion sets CTRL.STATUS (bit1) and INTSTAT completion bits (0x18c0), pends NVIC IRQ20
// (MSPI0/uled) or IRQ21 (MSPI1/NOR) only when enabled in INTEN, and supplies a MX25U25643G
// NOR command responder backed by the XIP memory window at 0x80000000 (same 32MiB array the
// firmware reads through XIP).
// MSPI0 also implements the CQ/DMA registers and hongshi a6n-g panel command/register responses:
//   DMACFG 0x100, DMASTAT 0x104, DMATARGADDR 0x108, DMADEVADDR 0x10C, DMATOTCOUNT 0x110,
//   CQCFG 0x2A0, CQADDR 0x2A8, CQSTAT 0x2AC, CQFLAGS 0x2B0, CQSETCLEAR 0x2B4, CQPAUSE 0x2B8,
//   CQCURIDX 0x2C0, CQENDIDX 0x2C4. CQ pairs execute from SRAM; panel writes are applied to a
//   banked register file and DMA M2P/P2M completes with DCMP/CMDCMP status.
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Antmicro.Renode.Core;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Mspi : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, IDisposable
    {
        public G2Mspi(IMachine machine, long size = 0x4000)
        {
            this.machine = machine;
            this.size = size;
            outDir = "./";
            try
            {
                var o = Environment.GetEnvironmentVariable("G2_CAPTURE_OUT");
                if(!string.IsNullOrEmpty(o)) outDir = o.EndsWith("/") ? o : o + "/";
                logEnabled = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("G2_MSPI_LOG"));
            }
            catch(Exception) { }
            Reset();
        }

        public void SaveOtaStorage()
        {
            File.WriteAllBytes(Path.Combine(outDir, "ota-nor.bin"), Bus.ReadBytes(0x80000000UL, 0x2000000));
            File.WriteAllBytes(Path.Combine(outDir, "ota-mram.bin"), Bus.ReadBytes(0x400000UL, 0x400000));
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

        public void Dispose()
        {
            if(logFile != null) { logFile.Flush(); logFile.Dispose(); logFile = null; }
        }

        public void Reset()
        {
            Dispose();
            mem = new Dictionary<long, ulong>();
            istat = new ulong[4];
            inten = new ulong[4];
            fifo = new Queue<uint>[4];
            txBytes = new List<byte>[4];
            pendInstr = new byte[4];
            pendAddr = new ulong[4];
            pendLen = new int[4];
            pendBuf = new List<byte>[4];
            done = new bool[4];
            txPending = new bool[4];
            status1 = 0x40;   // QE=1, WEL=0, WIP=0 (factory default may differ; driver sets QE)
            status2 = 0x00;
            status3 = 0x00;
            mode4b = false;
            starts = 0; rxWordsServed = 0; txBytesCaptured = 0; irqRaises = 0;
            writes = 0; erases = 0; reads = 0;
            lastInstr = 0; lastAddr = 0; lastCtrl = 0; lastRxLen = 0;
            dmaCfg = new ulong[4];
            dmaStat = new ulong[4];
            dmaTargAddr = new ulong[4];
            dmaDevAddr = new ulong[4];
            dmaTotCount = new ulong[4];
            cqCfg = new ulong[4];
            cqAddr = new ulong[4];
            cqCurIdx = new ulong[4];
            cqEndIdx = new ulong[4];
            cqPause = new ulong[4];
            cqFlags = new ulong[4];
            cqPaused = new bool[4];
            cqWaitingPio = new bool[4];
            inCq = new bool[4];
            panelDmaTransfers = 0;
            panelDmaBytes = 0;
            panelRegs = new byte[4, 2, 256];
            panelRegs[0, 0, 0x06] = 0x01; // a6n-g chip id (firmware expects 1)
            panelRegs[0, 0, 0x62] = 0x77; // status_check accepts 0x77 or 0x57
            panelRegs[0, 0, 0xBE] = 0x84; // ASIC status normal
            panelRegs[0, 0, 0xD8] = 0x20; // mirror reg read after the 0x7D measure sequence; status_check needs bit 5
            panelRegs[0, 0, 0xF1] = 0x3F;
            panelRegs[0, 0, 0xF0] = 0x28;
            panelRegs[0, 0, 0xE2] = 0xFF;
            panelRegs[0, 0, 0xE7] = 0x0F;
            panelRegs[0, 1, 0x7E] = 0x02;
            panelRegs[0, 1, 0xA5] = 0x40;
            for(var i = 0; i < 4; i++)
            {
                fifo[i] = new Queue<uint>();
                txBytes[i] = new List<byte>();
                pendBuf[i] = new List<byte>();
                done[i] = true;
                txPending[i] = false;
            }
        }

        private IBusController Bus => machine.GetSystemBus(this);

        private static readonly long[] Offsets = { 0x00, 0x100, 0x200, 0x300 };
        // per-chip register offsets (chip base = chip << 12)
        private ulong R(long off)
        {
            var o = off & 0xFFF;
            var chip = (int)(off >> 12);
            switch(o)
            {
            case 0x000: return (Get(mem, off) & ~1UL) | (done[chip] ? 0x2UL : 0UL);
            case 0x010: return 0;                                 // TXFIFO read
            case 0x014: return fifo[chip].Count > 0 ? (ulong)fifo[chip].Dequeue() : 0UL;
            case 0x018: return 0x20;                              // TXENTRIES (free entries)
            case 0x01C: return (ulong)Math.Min(fifo[chip].Count, 32);
            case 0x100: return dmaCfg[chip];
            case 0x104: return dmaStat[chip];
            case 0x108: return dmaTargAddr[chip];
            case 0x10C: return dmaDevAddr[chip];
            case 0x110: return dmaTotCount[chip];
            case 0x200: return inten[chip];
            case 0x204: return istat[chip] & 0x3FFFUL;
            case 0x208: return 0;
            case 0x20C: return 0;
            case 0x2A0: return cqCfg[chip];
            case 0x2A8: return cqAddr[chip];
            case 0x2AC:
                {
                    ulong st = 0;
                    if((cqCfg[chip] & 1UL) != 0 && !cqPaused[chip]) st |= 1UL; // CQTIP
                    if(cqPaused[chip]) st |= 8UL;                             // CQPAUSED
                    return st;
                }
            case 0x2B0:
                {
                    ulong fl = cqFlags[chip] & 0xFFUL;
                    if((cqCurIdx[chip] & 0xFFUL) == (cqEndIdx[chip] & 0xFFUL)) fl |= 0x4000UL; // CQIDX
                    if((dmaStat[chip] & 2UL) != 0) fl |= 0x800UL; // DMACPL
                    if(done[chip]) fl |= 0x400UL; // CMDCPL = CTRL.STATUS
                    return fl;
                }
            case 0x2B4: return 0;
            case 0x2B8: return cqPause[chip];
            case 0x2C0: return cqCurIdx[chip] & 0xFFUL;
            case 0x2C4: return cqEndIdx[chip] & 0xFFUL;
            case 0x084: return Get(mem, off);                     // DEV0CFG
            case 0xF00: return starts;
            case 0xF04: return rxWordsServed;
            case 0xF08: return txBytesCaptured;
            case 0xF0C: return irqRaises;
            case 0xF24: return lastInstr;
            case 0xF28: return lastAddr;
            case 0xF2C: return lastCtrl;
            case 0xF30: return lastRxLen;
            case 0xF34: return writes;
            case 0xF38: return erases;
            case 0xF3C: return reads;
            default: return Get(mem, off);
            }
        }

        private void W(long off, ulong value)
        {
            var o = off & 0xFFF;
            var chip = (int)(off >> 12);
            if(o == 0xF20) { logEnabled = value != 0; return; }
            mem[off] = value;
            switch(o)
            {
            case 0x000:
                if((value & 1UL) != 0) StartTransfer(chip, value);
                break;
            case 0x010: // TXFIFO: append 4 bytes LSB-first
                {
                    var b = (uint)value;
                    var bytes = new byte[] { (byte)(b & 0xFF), (byte)((b >> 8) & 0xFF), (byte)((b >> 16) & 0xFF), (byte)((b >> 24) & 0xFF) };
                    txBytesCaptured += 4;
                    if(txPending[chip])
                    {
                        for(var i = 0; i < 4; i++) pendBuf[chip].Add(bytes[i]);
                        if(pendBuf[chip].Count >= pendLen[chip])
                        {
                            var data = new byte[pendLen[chip]];
                            pendBuf[chip].CopyTo(0, data, 0, pendLen[chip]);
                            ApplyWrite(chip, pendInstr[chip], pendAddr[chip], data, pendLen[chip]);
                            txPending[chip] = false;
                            Complete(chip);
                        }
                    }
                    else
                    {
                        for(var i = 0; i < 4; i++) txBytes[chip].Add(bytes[i]);
                    }
                }
                break;
            case 0x100: // DMACFG
                dmaCfg[chip] = value;
                if((value & 3UL) == 3UL) StartDma(chip, value);
                break;
            case 0x104: break; // DMASTAT read-only status (writes ignored)
            case 0x108: dmaTargAddr[chip] = value & 0xFFFFFFFFUL; break;
            case 0x10C: dmaDevAddr[chip] = value & 0xFFFFFFFFUL; break;
            case 0x110: dmaTotCount[chip] = value & 0xFFFFFFUL; break;
            case 0x200:
                inten[chip] = value & 0x3FFF;
                UpdateIrq(chip);
                break;
            case 0x204: break; // INTSTAT read-only
            case 0x208: // INTCLR W1C
                istat[chip] &= ~(value & 0x3FFF);
                UpdateIrq(chip);
                break;
            case 0x20C: // INTSET
                istat[chip] |= value & 0x3FFF;
                UpdateIrq(chip);
                break;
            case 0x2A0: // CQCFG
                cqCfg[chip] = value;
                if((value & 1UL) == 0) cqPaused[chip] = false;
                RecomputeCq(chip);
                break;
            case 0x2A8: // CQADDR
                cqAddr[chip] = value & 0xFFFFFFFCUL;
                break;
            case 0x2AC: break;
            case 0x2B0: break; // CQFLAGS read-only
            case 0x2B4: // CQSETCLEAR
                {
                    ulong set = value & 0xFFUL;
                    ulong clr = (value >> 16) & 0xFFUL;
                    cqFlags[chip] = (cqFlags[chip] | set) & ~clr;
                    RecomputeCq(chip);
                }
                break;
            case 0x2B8: // CQPAUSE
                cqPause[chip] = value & 0xFFFFUL;
                RecomputeCq(chip);
                break;
            case 0x2C0: // CQCURIDX
                cqCurIdx[chip] = value & 0xFFUL;
                RecomputeCq(chip);
                break;
            case 0x2C4: // CQENDIDX
                cqEndIdx[chip] = value & 0xFFUL;
                RecomputeCq(chip);
                break;
            }
        }

        private static ulong Get(Dictionary<long, ulong> d, long k)
        {
            return d.TryGetValue(k, out var v) ? v : 0;
        }

        private void UpdateIrq(int chip)
        {
            try
            {
                var bus = Bus;
                // Apollo510: MSPI0 = IRQ20 (panel/uled), MSPI1 = IRQ21 (NOR flash), ...
                var irq = 20 + chip;
                if((inten[chip] & istat[chip] & 0x3FFFUL) != 0)
                {
                    irqRaises++;
                    bus.WriteDoubleWord(0xE000E200, 1u << irq); // NVIC_ISPR0
                }
                else
                {
                    bus.WriteDoubleWord(0xE000E280, 1u << irq); // NVIC_ICPR0 (avoid stale pending)
                }
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "MSPI IRQ update failed: {0}", e.Message);
            }
        }

        private static long FindOffset(ulong ctrl) { return 0; }

        private void Complete(int chip)
        {
            done[chip] = true;
            istat[chip] &= ~0x18C0UL;
            istat[chip] |= 0x1UL | 0x18C0UL;
            if(cqWaitingPio[chip])
            {
                cqWaitingPio[chip] = false;
                UpdateIrq(chip);
                RecomputeCq(chip);
            }
            else
            {
                UpdateIrq(chip);
            }
        }

        private void StartTransfer(int chip, ulong ctrl)
        {
            var len = (int)((ctrl >> 16) & 0xFFFF);
            var hasRx = (ctrl & (1UL << 10)) != 0;
            var hasTx = (ctrl & (1UL << 7)) != 0;
            var senda = (ctrl & (1UL << 5)) != 0;
            var instr = (byte)(Get(mem, (long)(chip << 12) + 0x00C) & 0xFF);
            var addr = Get(mem, (long)(chip << 12) + 0x008) & 0x01FFFFFFUL;
            starts++;
            lastInstr = instr; lastAddr = addr; lastCtrl = ctrl; lastRxLen = (ulong)len;
            fifo[chip].Clear();
            var data = txBytes[chip].ToArray();
            txBytes[chip].Clear();
            done[chip] = false;
            txPending[chip] = false;
            if(hasRx && len > 0)
            {
                var resp = BuildReadResponse(chip, instr, addr, len);
                for(var i = 0; i < resp.Length; i += 4)
                {
                    uint w = 0;
                    for(var j = 0; j < 4 && i + j < resp.Length; j++) w |= (uint)resp[i + j] << (8 * j);
                    fifo[chip].Enqueue(w);
                }
                rxWordsServed += (ulong)((resp.Length + 3) / 4);
                reads++;
                Complete(chip);
            }
            else if(len > 0)
            {
                if(data.Length >= len)
                {
                    var buf = new byte[len];
                    Array.Copy(data, buf, len);
                    ApplyWrite(chip, instr, addr, buf, len);
                    Complete(chip);
                }
                else
                {
                    // 2.5.0.14 HAL writes TXFIFO after CTRL.START; collect the bytes now.
                    pendInstr[chip] = instr;
                    pendAddr[chip] = addr;
                    pendLen[chip] = len;
                    pendBuf[chip].Clear();
                    for(var i = 0; i < data.Length && i < len; i++) pendBuf[chip].Add(data[i]);
                    txPending[chip] = true;
                    if(pendBuf[chip].Count >= len)
                    {
                        var buf = new byte[len];
                        pendBuf[chip].CopyTo(0, buf, 0, len);
                        ApplyWrite(chip, instr, addr, buf, len);
                        txPending[chip] = false;
                        Complete(chip);
                    }
                }
            }
            else
            {
                if(senda && (instr == 0x20 || instr == 0x21 || instr == 0xDC || instr == 0x60 || instr == 0xC7))
                    ApplyWrite(chip, instr, addr, data, 0);
                else
                    ApplyCommand(instr);
                Complete(chip);
            }
            Dbg(string.Format("START chip={0} instr={1:X2} addr={2:X8} ctrl={3:X8} len={4} rx={5} tx={6} done={7}", chip, instr, addr, ctrl, len, hasRx, hasTx, done[chip]));
        }

        private void ApplyCommand(byte instr)
        {
            switch(instr)
            {
            case 0x06: status1 |= 0x02; break;                 // WREN
            case 0x04: status1 &= ~0x02UL; break;              // WRDI
            case 0xB7: mode4b = true; break;                   // EN4B
            case 0xE9: mode4b = false; break;                  // EX4B
            case 0x66: case 0x99: case 0x00: break;            // reset/idle commands
            case 0x60: case 0xC7: break;                       // chip erase (ignored)
            }
        }

        private byte[] BuildReadResponse(int chip, byte instr, ulong addr, int len)
        {
            var resp = new byte[len];
            if(chip == 0)
            {
                int bank = ((addr >> 8) & 0x7FUL) == 0x7BUL ? 1 : 0;
                int reg = (int)(addr & 0xFFUL);
                for(int i = 0; i < len; i++)
                {
                    var r = (reg + i) & 0xFF;
                    resp[i] = panelRegs[0, bank, r];
                }
                return resp;
            }
            if(instr == 0x9F) // RDID C2 25 39
            {
                resp[0] = 0xC2; if(len > 1) resp[1] = 0x25; if(len > 2) resp[2] = 0x39;
                return resp;
            }
            if(instr == 0x05) { resp[0] = (byte)status1; return resp; }
            if(instr == 0x35) { resp[0] = (byte)status2; return resp; }
            if(instr == 0x15) { resp[0] = (byte)status3; return resp; }
            // array read (03 read, 0B fast read, 6B/EB/BB 4B, 6C QREAD4B, etc.)
            try
            {
                var bytes = Bus.ReadBytes(0x80000000UL + (addr & 0x01FFFFFFUL), len);
                if(bytes != null) Array.Copy(bytes, resp, Math.Min(bytes.Length, len));
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "MSPI array read failed: {0}", e.Message);
            }
            return resp;
        }

        private void ApplyWrite(int chip, byte instr, ulong addr, byte[] data, int len)
        {
            var n = Math.Min(len, data.Length);
            if(chip == 0)
            {
                // hongshi a6n-g register/codec writes: [0x78|0x7a, reg, value]
                if(n >= 3 && (data[0] == 0x78 || data[0] == 0x7A))
                {
                    int bank = data[0] == 0x7A ? 1 : 0;
                    panelRegs[0, bank, data[1]] = data[2];
                    Dbg(string.Format("PANEL W bank{0} reg{1:X2}={2:X2}", bank, data[1], data[2]));
                }
                status1 &= ~0x02UL;
                return;
            }
            switch(instr)
            {
            case 0x01: if(n > 0) status1 = data[0]; break;      // WRSR
            case 0x31: if(n > 0) status2 = data[0]; break;      // WRSR2
            case 0x11: if(n > 0) status3 = data[0]; break;      // WRSR3
            case 0x02: // PAGE PROGRAM (1->0 only)
                {
                    if(n <= 0) break;
                    try
                    {
                        var faddr = 0x80000000UL + (addr & 0x01FFFFFFUL);
                        var old = Bus.ReadBytes(faddr, n);
                        var buf = new byte[n];
                        for(var i = 0; i < n; i++) buf[i] = (byte)(old[i] & data[i]);
                        Bus.WriteBytes(buf, faddr);
                        writes++;
                    }
                    catch(Exception e) { this.Log(LogLevel.Warning, "MSPI program failed: {0}", e.Message); }
                }
                break;
            case 0x20: case 0x21: case 0xDC: // sector/block erase
                {
                    long sz = instr == 0x20 ? 4096 : (instr == 0x21 ? 32768 : 65536);
                    var buf = new byte[sz];
                    for(var i = 0; i < sz; i++) buf[i] = 0xFF;
                    try
                    {
                        var faddr = 0x80000000UL + ((addr & 0x01FFFFFFUL) & ~(ulong)(sz - 1));
                        Bus.WriteBytes(buf, faddr);
                        erases++;
                    }
                    catch(Exception e) { this.Log(LogLevel.Warning, "MSPI erase failed: {0}", e.Message); }
                }
                break;
            case 0x60: case 0xC7: // chip erase
                {
                    var buf = new byte[65536];
                    for(var i = 0; i < buf.Length; i++) buf[i] = 0xFF;
                    try
                    {
                        for(ulong off = 0; off < 0x2000000UL; off += 65536)
                        {
                            Bus.WriteBytes(buf, 0x80000000UL + off);
                        }
                        erases++;
                    }
                    catch(Exception e) { this.Log(LogLevel.Warning, "MSPI chip erase failed: {0}", e.Message); }
                }
                break;
            }
            status1 &= ~0x02UL; // WREN auto-clears after program/erase
        }

        private bool IsSram(ulong a) { return a >= 0x20000000UL && a < 0x20400000UL; }

        private static bool IsMspiBase(ulong a, out int chip, out long regOff)
        {
            chip = (int)((a - 0x40060000UL) >> 12);
            regOff = (long)((a - 0x40060000UL) & 0xFFFUL);
            return a >= 0x40060000UL && a < 0x40064000UL;
        }

        private void StartDma(int chip, ulong cfg)
        {
            var m2p = (cfg & 0x4UL) != 0;
            var count = (int)Math.Min(dmaTotCount[chip] & 0xFFFFFFUL, 0x4000000UL);
            dmaStat[chip] = 1UL; // DMATIP
            try
            {
                if(chip == 0)
                {
                    if(m2p)
                    {
                        panelDmaTransfers++;
                        panelDmaBytes += (ulong)count;
                        Dbg(string.Format("PANEL DMA M2P src=0x{0:X8} dev=0x{1:X8} count={2}", dmaTargAddr[chip], dmaDevAddr[chip], count));
                        if(count > 0 && IsSram(dmaTargAddr[chip]))
                        {
                            var probeN = Math.Min(count, 64);
                            var b = Bus.ReadBytes(dmaTargAddr[chip], probeN);
                            if(b != null) Dbg(string.Format("PANEL DMA first bytes {0} {1}", b.Length, BitConverter.ToString(b, 0, Math.Min(b.Length, 16))));
                        }
                    }
                    else
                    {
                        if(count > 0 && IsSram(dmaTargAddr[chip]))
                        {
                            var zeros = new byte[count];
                            Bus.WriteBytes(zeros, dmaTargAddr[chip]);
                        }
                    }
                }
                else
                {
                    // NOR flash DMA is not exercised by the shipped display path; complete with status.
                    if(count > 0 && IsSram(dmaTargAddr[chip]) && !m2p)
                    {
                        var zeros = new byte[count];
                        Bus.WriteBytes(zeros, dmaTargAddr[chip]);
                    }
                }
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "MSPI DMA transfer failed: {0}", e.Message);
                dmaStat[chip] = 4UL; // DMAERR
                istat[chip] |= 0x80UL; // DERR
                UpdateIrq(chip);
                return;
            }
            dmaStat[chip] = 2UL; // DMACPL
            istat[chip] |= 0x40UL; // DCMP
            UpdateIrq(chip);
        }

        private ulong CqEventState(int chip)
        {
            ulong ev = cqFlags[chip] & 0xFFUL;
            if((cqCurIdx[chip] & 0xFFUL) == (cqEndIdx[chip] & 0xFFUL)) ev |= 0x4000UL; // CQIDX
            if((dmaStat[chip] & 2UL) != 0) ev |= 0x800UL; // DMACPL
            if(done[chip]) ev |= 0x400UL; // CMDCPL = CTRL.STATUS (not sticky INTSTAT.CMDCMP)
            return ev;
        }

        private void RecomputeCq(int chip)
        {
            var mask = cqPause[chip];
            var ev = CqEventState(chip);
            var paused = mask != 0 && (ev & mask) == mask;
            cqPaused[chip] = paused;
            if(paused) istat[chip] |= 0x400UL; // CQPAUSED
            UpdateIrq(chip);
            if((cqCfg[chip] & 1UL) != 0 && !paused && !cqWaitingPio[chip] && !inCq[chip]
               && (cqCurIdx[chip] & 0xFFUL) != (cqEndIdx[chip] & 0xFFUL))
            {
                RunCq(chip);
            }
        }

        private void RunCq(int chip)
        {
            if(inCq[chip]) return;
            if((cqCfg[chip] & 1UL) == 0) return;
            inCq[chip] = true;
            try
            {
                var guard = 0;
                while(guard++ < 4096)
                {
                    var mask = cqPause[chip];
                    var ev = CqEventState(chip);
                    cqPaused[chip] = mask != 0 && (ev & mask) == mask;
                    if(cqPaused[chip])
                    {
                        istat[chip] |= 0x400UL;
                        UpdateIrq(chip);
                        break;
                    }
                    if((cqCfg[chip] & 1UL) == 0) break;
                    if(cqWaitingPio[chip]) break;
                    if((cqCurIdx[chip] & 0xFFUL) == (cqEndIdx[chip] & 0xFFUL))
                    {
                        // Stop at the end index; only claim CQPAUSED when CQIDX is selected
                        // in CQPAUSE (the default pause condition is CQIDX alone).
                        if((mask & 0x4000UL) != 0)
                        {
                            cqPaused[chip] = true;
                            istat[chip] |= 0x400UL;
                            UpdateIrq(chip);
                        }
                        break;
                    }
                    var entryAddr = cqAddr[chip] & 0xFFFFFFFCUL;
                    ulong a = Bus.ReadDoubleWord(entryAddr);
                    ulong v = Bus.ReadDoubleWord(entryAddr + 4);
                    cqAddr[chip] = (entryAddr + 8UL) & 0xFFFFFFFCUL;
                    var upd = (a & 1UL) != 0;
                    var regAddr = a & ~1UL;
                    Dbg(string.Format("CQ{0} exec addr=0x{1:X8} val=0x{2:X8} upd={3} cur={4} end={5}", chip, regAddr, v, upd, cqCurIdx[chip] & 0xFF, cqEndIdx[chip] & 0xFF));
                    int targetChip; long ro;
                    if(IsMspiBase(regAddr, out targetChip, out ro) && targetChip == chip)
                    {
                        if(ro == 0x2C0)
                        {
                            cqCurIdx[chip] = v & 0xFFUL;
                            if(upd) istat[chip] |= 0x200UL; // CQUPD
                            UpdateIrq(chip);
                        }
                        else
                        {
                            W(((long)chip << 12) | ro, v);
                        }
                    }
                    else
                    {
                        Bus.WriteDoubleWord(regAddr, (uint)v);
                    }
                    if((cqCfg[chip] & 1UL) == 0) break;
                    if(!done[chip] && txPending[chip])
                    {
                        cqWaitingPio[chip] = true;
                        break;
                    }
                }
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "MSPI CQ execution failed: {0}", e.Message);
                istat[chip] |= 0x800UL; // CQERR
                UpdateIrq(chip);
            }
            finally
            {
                inCq[chip] = false;
            }
        }

        private ulong Read(long offset)
        {
            Dbg(string.Format("R {0:x} -> {1:x}", offset, 0));
            return R(offset);
        }

        private void Write(long offset, ulong value)
        {
            Dbg(string.Format("W {0:x} {1:x}", offset, value));
            W(offset, value);
        }

        private void Dbg(string s)
        {
            if(!logEnabled) return;
            try
            {
                if(logFile == null)
                {
                    Directory.CreateDirectory(outDir);
                    logFile = new FileStream(outDir + "mspi.log", FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
                }
                var b = Encoding.UTF8.GetBytes(s + "\n");
                logFile.Write(b, 0, b.Length);
            }
            catch(Exception) { }
        }

        private readonly IMachine machine;
        private readonly long size;
        private ulong[] dmaCfg, dmaStat, dmaTargAddr, dmaDevAddr, dmaTotCount;
        private ulong[] cqCfg, cqAddr, cqCurIdx, cqEndIdx, cqPause, cqFlags;
        private bool[] cqPaused, cqWaitingPio, inCq;
        private byte[,,] panelRegs;
        private ulong panelDmaTransfers, panelDmaBytes;
        private readonly string outDir;
        private bool logEnabled;
        private FileStream logFile;
        private Dictionary<long, ulong> mem;
        private ulong[] istat, inten;
        private Queue<uint>[] fifo;
        private List<byte>[] txBytes;
        private List<byte>[] pendBuf;
        private byte[] pendInstr;
        private ulong[] pendAddr;
        private int[] pendLen;
        private bool[] done;
        private bool[] txPending;
        private ulong status1, status2, status3;
        private bool mode4b;
        private ulong starts, rxWordsServed, txBytesCaptured, irqRaises, writes, erases, reads;
        private ulong lastInstr, lastAddr, lastCtrl, lastRxLen;
    }
}
