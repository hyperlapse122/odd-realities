//
// Even G2 Apollo510B -- generic Ambiq UART (PL011 subset) for UART instances other than the
// UART1 debug shell. Matches the register semantics the Ambiq HAL expects:
//   DR 0x00, FR 0x18, IMSC 0x38, RIS 0x3C, MIS 0x40, ICR 0x44; TX sets TXCMP (MIS bit0),
//   RX timeout/RX interrupt bits 6/4. TX bytes are appended to $G2_CAPTURE_OUT/uart<index>.bin.
// Derived from g2emu's G2Uart1Shell.cs (MIT, apps/emulator/renode_assets/licenses/g2emu-MIT.txt).
//
// UART0 is the master/slave lens sync link; the model answers as the slave lens (PeerFeedTx).
// UART3 is wired to the GX8002 codec BUXX boundary: when the firmware transmits a complete
// request frame (NR cmdid, TYPE=1 REQ, CRC32-valid), the model replies with a CRC32-valid
// RSP frame (TYPE=2, same NR/seq) into the RX FIFO.  This covers DMICOpen/Close,
// I2SOutputCtrl, MicDelay1Bit, SetMicGain, QueryMicState, ReadVersion and mode switches.
// VoiceEventQuery (0x10) answers [wake count, keyword event id], the two bytes
// gx8002_wake_process_rx (0x508F70) reads. The keyword engine itself is not modelled: a write to
// 0xF0C stands for one detection, and the caller then pulses the codec's GPIO29 interrupt.
using System;
using System.Collections.Generic;
using System.IO;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Uart : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, IDisposable
    {
        public G2Uart(IMachine machine, int uartIndex = 2, long size = 0x1000)
        {
            this.machine = machine;
            this.uartIndex = uartIndex;
            this.size = size;
            outDir = "./";
            try
            {
                var o = Environment.GetEnvironmentVariable("G2_CAPTURE_OUT");
                if(!string.IsNullOrEmpty(o)) outDir = o.EndsWith("/") ? o : o + "/";
            }
            catch(Exception) { }
            Reset();
        }

        public void Reset()
        {
            Dispose();
            mem = new Dictionary<long, ulong>();
            rx = new Queue<byte>();
            ris = 0; tx = 0;
            codecEnabled = uartIndex == 3;
            peerEnabled = uartIndex == 0;
            peerBuffer.Clear();
            peerAcks = 0;
            peerFrameId = 0;
            batterySyncType = 0;
            ResetCodec();
            codecRequests = 0;
            codecResponses = 0;
        }

        public void ResetCodec()
        {
            codecBuffer.Clear();
            codecDmicOpen = false;
            codecI2sOut = false;
            codecMicGain = 0;
            codecWakeCount = 0;
            codecWakeWord = 0;
        }

        public void ReceiveHex(string bytes)
        {
            for(var i = 0; i < bytes.Length; i += 2)
            {
                RxPush(Convert.ToByte(bytes.Substring(i, 2), 16));
            }
        }

        private void RxPush(ulong b)
        {
            rx.Enqueue((byte)b);
            ris |= RXIS | RTIS;
            Irq();
        }

        public void Dispose()
        {
            if(file != null) { file.Flush(); file.Dispose(); file = null; }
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

        private ulong Get(long o) { return mem.TryGetValue(o, out var v) ? v : 0; }

        private void Irq()
        {
            if((ris & Get(0x38)) != 0)
            {
                var n = (ulong)(15 + uartIndex); // UART0..3 = NVIC IRQ15..18
                try { machine.GetSystemBus(this).WriteDoubleWord(0xE000E200 + (n / 32) * 4, 1u << (int)(n % 32)); }
                catch(Exception) { }
            }
        }

        private void TxByte(ulong b)
        {
            if(file == null)
            {
                try
                {
                    Directory.CreateDirectory(outDir);
                    file = new FileStream(outDir + "uart" + uartIndex + ".bin", FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
                }
                catch(Exception) { }
            }
            var c = (byte)b;
            if(file != null)
            {
                file.WriteByte(c);
                // Flush every byte so capture files are complete immediately for monitor/tests.
                file.Flush();
                tbuf = 0;
            }
            if(codecEnabled) CodecFeedTx(c);
            if(peerEnabled) PeerFeedTx(c);
            tx++;
            ris |= TXCMP;
            Irq();
        }

        // Ambiq UART TX DMA: the HAL programs TARGADDR/COUNT, then sets DCR.TXDMAE and waits for
        // DMACPL (bit 11) through the UART interrupt.
        private void TxDma()
        {
            var addr = Get(0x4C);
            var count = (int)Get(0x50);
            var bus = machine.GetSystemBus(this);
            for(var i = 0; i < count; i++) TxByte(bus.ReadByte(addr + (ulong)i));
            mem[0x50] = 0;
            ris |= DMACPL;
            Irq();
        }

        // UART0 is the master/slave lens sync link (TinyFrame: SOF 0x01, ID/LEN/TYPE u16 BE,
        // CRC16/ARC head and body checksums). The model plays the slave lens: every master query
        // (data[0] = sync type, data[1] = command) is acknowledged with a one-byte response
        // carrying command + 1, the code each sync_framework.c listener waits for before it runs
        // the command locally. The firmware's sync API sends payloads up to 10240 bytes (0x2800
        // checks at 0x445EBE and 0x46A912) as one frame, so a longer LEN is a false header match
        // and must not hold the acks of the frames behind it.
        private void PeerFeedTx(byte b)
        {
            peerBuffer.Add(b);
            while(peerBuffer.Count > 0 && peerBuffer[0] != 0x01) peerBuffer.RemoveAt(0);
            if(peerBuffer.Count < 9) return;
            var head = peerBuffer.GetRange(0, 7).ToArray();
            var hcrc = (peerBuffer[7] << 8) | peerBuffer[8];
            var len = (peerBuffer[3] << 8) | peerBuffer[4];
            if(hcrc != Crc16(head, 0, 7) || len > MaxSyncPayload)
            {
                peerBuffer.RemoveAt(0);
                return;
            }
            var total = 9 + len + (len > 0 ? 2 : 0);
            if(peerBuffer.Count < total) return;
            var frame = peerBuffer.GetRange(0, total).ToArray();
            peerBuffer.RemoveRange(0, total);
            var id = (frame[1] << 8) | frame[2];
            var type = (frame[5] << 8) | frame[6];
            if(len < 2 || (id & 0x8000) == 0) return;
            peerAcks++;
            foreach(var rb in BuildTinyFrame(id, type, new byte[] { (byte)(frame[10] + 1) })) RxPush(rb);
            if(IsAudioSyncRequest(frame, len)) PushPeerAudioSync(type, 2);
            if(IsBleStatusAnnouncement(frame, len)) PushPeerBleStatusReply(type, frame[23]);
            if(IsBatteryAnnouncement(frame, len))
            {
                batterySyncType = type;
                PushPeerBattery();
            }
        }

        // Battery sync (charger_common, sync id 0x105, body 04 0C 05 01 00 00 0C 00 + 12-byte
        // message: id, 0x08, source eye, target eye, soc u32, is_charging u32). The master announces
        // its own battery with message 3 and the slave its own with message 2; the glasses report a
        // battery to the phone only once both are known. Captured between two emulated lenses.
        private static bool IsBatteryAnnouncement(byte[] frame, int len)
        {
            return len == 20 && frame[9] == 0x04 && frame[10] == 0x0C && frame[11] == 0x05
                && frame[12] == 0x01 && frame[17] == 0x03 && frame[18] == 0x08;
        }

        private void PushPeerBattery()
        {
            var body = new byte[] { 0x04, 0x0C, 0x05, 0x01, 0x00, 0x00, 0x0C, 0x00,
                0x02, 0x08, 0x02, 0x01, peerBattery, 0x00, 0x00, 0x00,
                (byte)(peerCharging ? 1 : 0), 0x00, 0x00, 0x00 };
            foreach(var rb in BuildTinyFrame(peerFrameId++ & 0x7FFF, batterySyncType, body)) RxPush(rb);
        }

        // Battery of the modelled slave lens. A lens announces a change by itself.
        public void SetPeerBattery(int percent, bool charging)
        {
            peerBattery = (byte)percent;
            peerCharging = charging;
            if(peerEnabled && batterySyncType != 0) PushPeerBattery();
        }

        // UX BLE status sync (sync id 0x103, body 01 09 03 01 00 00 08 00 + 8-byte message). Each
        // lens tracks its own phone link (bit 2 of the flags at 0x20078DB8) and its peer's (bit 3);
        // UX_GetSystemBLEStatus (0x484570) reports connected only when both are set, and the
        // dashboard draws its crossed-out phone icon otherwise. The master announces its own link
        // with message 2 (SYSTEM_BLE_STATUS_ID: source eye 1, target eye 2, state); a lens that
        // receives it replies with message 3 (SYSTEM_BLE_STATUS_REPLY_ID) carrying its own link
        // state (0x4835CC). The phone connects to both lenses, so the modelled slave lens reports
        // the same link state the master announced.
        private static bool IsBleStatusAnnouncement(byte[] frame, int len)
        {
            return len == 16 && frame[9] == 0x01 && frame[10] == 0x09 && frame[11] == 0x03
                && frame[12] == 0x01 && frame[15] == 0x08 && frame[17] == 0x02 && frame[18] == 0x00
                && frame[21] == 0x01 && frame[22] == 0x02 && frame[23] <= 0x01;
        }

        private void PushPeerBleStatusReply(int type, byte linkState)
        {
            var body = new byte[] { 0x01, 0x09, 0x03, 0x01, 0x00, 0x00, 0x08, 0x00,
                0x03, 0x00, 0x01, 0x00, 0x02, 0x01, linkState, 0x00 };
            foreach(var rb in BuildTinyFrame(peerFrameId++ & 0x7FFF, type, body)) RxPush(rb);
        }

        // Audio manager sync (service_audio_manager, sync id 0x10C, body 04 0C 0C 01 00 00 01 00
        // <msg_id>). At boot the master sends msg 1 asking the slave lens to close its DMIC; the
        // slave answers with msg 2, and only then does the master power the GX8002 into low-power
        // wake mode (AUDM_HandlePeerSyncMsg at 0x530AF8 calls SVC_CodecCheckAndUpgrade). Msg 3,
        // the master's low-power response, needs only the ack above.
        private static bool IsAudioSyncRequest(byte[] frame, int len)
        {
            return len == 9 && frame[9] == 0x04 && frame[10] == 0x0C && frame[11] == 0x0C
                && frame[12] == 0x01 && frame[17] == 0x01;
        }

        private void PushPeerAudioSync(int type, byte msgId)
        {
            var body = new byte[] { 0x04, 0x0C, 0x0C, 0x01, 0x00, 0x00, 0x01, 0x00, msgId };
            foreach(var rb in BuildTinyFrame(peerFrameId++ & 0x7FFF, type, body)) RxPush(rb);
        }

        private static byte[] BuildTinyFrame(int id, int type, byte[] data)
        {
            var f = new List<byte> { 0x01, (byte)(id >> 8), (byte)id, (byte)(data.Length >> 8), (byte)data.Length, (byte)(type >> 8), (byte)type };
            var h = Crc16(f.ToArray(), 0, f.Count);
            f.Add((byte)(h >> 8)); f.Add((byte)h);
            f.AddRange(data);
            var d = Crc16(data, 0, data.Length);
            f.Add((byte)(d >> 8)); f.Add((byte)d);
            return f.ToArray();
        }

        private static int Crc16(byte[] data, int offset, int count)
        {
            var crc = 0;
            for(var i = 0; i < count; i++)
            {
                crc ^= data[offset + i];
                for(var b = 0; b < 8; b++) crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xA001 : crc >> 1;
            }
            return crc;
        }

        private void CodecFeedTx(byte b)
        {
            codecBuffer.Add(b);
            while(codecBuffer.Count > 0 && codecBuffer.Count < 4 && codecBuffer[0] != (byte)'B')
                codecBuffer.RemoveAt(0);
            if(codecBuffer.Count >= 4 && !(codecBuffer[0] == (byte)'B' && codecBuffer[1] == (byte)'U'
                && codecBuffer[2] == (byte)'X' && codecBuffer[3] == (byte)'X'))
            {
                codecBuffer.RemoveAt(0);
                return;
            }
            if(codecBuffer.Count < 14) return;
            var nr = codecBuffer[4];
            var typ = codecBuffer[5];
            var seq = codecBuffer[6];
            var flags = codecBuffer[7];
            var len = (int)codecBuffer[8] | ((int)codecBuffer[9] << 8);
            if(len > 64)
            {
                codecBuffer.RemoveAt(0);
                return;
            }
            var total = 14 + len;
            if(codecBuffer.Count < total) return;
            var frame = codecBuffer.GetRange(0, total);
            codecBuffer.RemoveRange(0, total);
            var hcrc = (uint)frame[10] | ((uint)frame[11] << 8) | ((uint)frame[12] << 16) | ((uint)frame[13] << 24);
            if(typ != 1 || hcrc != Crc32(frame.ToArray(), 0, 10)) return;
            codecRequests++;
            var body = new List<byte>();
            switch(nr)
            {
            case 0x02: body.AddRange(new byte[] { 0x00, 0x00, 0x02, 0x06 }); break; // ReadVersion
            case 0x07: body.Add(0x01); break;                                      // SwitchBFMode
            case 0x08: body.Add(0x00); break;                                      // SwitchWakeupMode
            case 0x0B: body.AddRange(new byte[] { 0x01, 0x00 }); break;            // SetMicGain
            case 0x0C: codecDmicOpen = true; body.AddRange(new byte[] { 0x01, 0x00 }); break;  // DMICOpen
            case 0x0D: codecDmicOpen = false; body.AddRange(new byte[] { 0x01, 0x00 }); break; // DMICClose
            case 0x0E: body.Add(0x01); break;                                      // MicDelay1Bit
            case 0x0F:
                codecI2sOut = len > 0 && (frame[14] != 0);
                body.Add(0x01);
                break;                                                             // I2SOutputCtrl
            case 0x10: body.Add(codecWakeCount); body.Add(codecWakeWord); break; // VoiceEventQuery
            case 0x70: body.Add((byte)(codecDmicOpen ? 1 : 0)); body.Add(0x00); break; // QueryMicState
            default: return;
            }
            if(len >= 2 && nr == 0x0B) codecMicGain = frame[14];
            var response = BuildBuxxResponse(nr, seq, (byte)(flags & 1), body);
            codecResponses++;
            foreach(var rb in response) RxPush(rb);
        }

        private static List<byte> BuildBuxxResponse(byte nr, byte seq, byte flags, List<byte> body)
        {
            var frame = new List<byte> { (byte)'B', (byte)'U', (byte)'X', (byte)'X', nr, 0x02, seq, flags };
            var bodyLen = body.Count + ((flags & 1) != 0 ? 4 : 0);
            frame.Add((byte)(bodyLen & 0xFF));
            frame.Add((byte)((bodyLen >> 8) & 0xFF));
            var hcrc = Crc32(frame.ToArray(), 0, 10);
            frame.Add((byte)(hcrc & 0xFF));
            frame.Add((byte)((hcrc >> 8) & 0xFF));
            frame.Add((byte)((hcrc >> 16) & 0xFF));
            frame.Add((byte)((hcrc >> 24) & 0xFF));
            frame.AddRange(body);
            if((flags & 1) != 0)
            {
                var bcrc = Crc32(body.ToArray(), 0, body.Count);
                frame.Add((byte)(bcrc & 0xFF));
                frame.Add((byte)((bcrc >> 8) & 0xFF));
                frame.Add((byte)((bcrc >> 16) & 0xFF));
                frame.Add((byte)((bcrc >> 24) & 0xFF));
            }
            return frame;
        }

        private static uint Crc32(byte[] data, int offset, int count)
        {
            uint crc = 0xFFFFFFFFu;
            for(var i = 0; i < count; i++)
            {
                crc ^= data[offset + i];
                for(var b = 0; b < 8; b++)
                    crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
            }
            return ~crc;
        }

        private void Write(long o, ulong value)
        {
            var v = value & 0xFFFFFFFF;
            switch(o)
            {
            case 0x00: TxByte(v); break;
            case 0x44:
                ris &= ~v;
                if(rx.Count > 0) { ris |= RXIS | RTIS; Irq(); }
                break;
            case 0x38:
                mem[o] = v;
                Irq();
                break;
            case 0x48: // DCR: bit1 TXDMAE starts a TX DMA of COUNT (0x50) bytes from TARGADDR (0x4C)
                mem[o] = v;
                if((v & 0x2) != 0) TxDma();
                break;
            case 0xF14: // Disable the modeled lens peer when UART0 is connected to firmware.
                peerEnabled = uartIndex == 0 && v == 0;
                break;
            case 0xFF0: // emulator-only: inject one RX byte
                RxPush(v);
                break;
            case 0xF0C: // emulator-only: the GX8002 keyword engine detected keyword event id v
                codecWakeCount = (byte)(codecWakeCount == 0xFF ? 1 : codecWakeCount + 1);
                codecWakeWord = (byte)v;
                break;
            case 0xFF4: // emulator-only: inject up to 4 bytes little-endian
                for(var i = 0; i < 4; i++)
                {
                    var c = (v >> (8 * i)) & 0xFF;
                    if(c != 0) RxPush(c);
                }
                break;
            default: mem[o] = v; break;
            }
        }

        private ulong Read(long o)
        {
            switch(o)
            {
            case 0x00:
                if(rx.Count > 0)
                {
                    var b = rx.Dequeue();
                    if(rx.Count == 0) ris &= ~(RXIS | RTIS);
                    return b;
                }
                return 0;
            case 0x18: return TXFE | (rx.Count > 0 ? 0UL : RXFE);
            case 0x3C: return ris;
            case 0x40: return ris & Get(0x38);
            case 0xFF8: return tx;
            case 0xFFC: return (ulong)rx.Count;
            case 0xF00: return codecRequests;
            case 0xF04: return codecResponses;
            case 0xF10: return peerAcks;
            case 0xF08: return (ulong)((codecDmicOpen ? 1u : 0u) | (codecI2sOut ? 2u : 0u) | ((uint)codecMicGain << 8));
            case 0xF0C: return (ulong)(codecWakeCount | ((uint)codecWakeWord << 8));
            default: return Get(o);
            }
        }

        private readonly List<byte> codecBuffer = new List<byte>();
        private readonly List<byte> peerBuffer = new List<byte>();
        private bool peerEnabled;
        private byte peerBattery = 84;             // what a second lens reads from the same board model
        private bool peerCharging;
        private int batterySyncType;               // 0 until the master announces its battery
        private uint peerAcks;
        private int peerFrameId;
        private bool codecEnabled;
        private bool codecDmicOpen;
        private bool codecI2sOut;
        private byte codecMicGain;
        private byte codecWakeCount, codecWakeWord;
        private uint codecRequests, codecResponses;
        private readonly IMachine machine;
        private readonly int uartIndex;
        private readonly long size;
        private readonly string outDir;
        private Dictionary<long, ulong> mem;
        private Queue<byte> rx;
        private ulong ris, tx;
        private int tbuf;
        private FileStream file;
        private const ulong RXIS = 0x10, TXIS = 0x20, RTIS = 0x40, TXCMP = 0x01, DMACPL = 0x800;
        private const ulong RXFE = 0x10, TXFE = 0x80;
        private const int MaxSyncPayload = 0x2800;
    }
}
