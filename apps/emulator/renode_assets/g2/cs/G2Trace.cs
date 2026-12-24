//
// Even G2 emulator support -- G2Trace @0x5F001000: small read/write scratch register block.
// Used by Renode CPU hooks and the Python runner to count checkpoint hits without touching guest
// SRAM. Emulator-only; no firmware code knows this address.
//
using System.Collections.Generic;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2Trace : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize
    {
        public G2Trace(IMachine machine, long size = 0x1000)
        {
            this.size = size;
            Reset();
        }

        public void Reset() { mem = new Dictionary<long, ulong>(); }
        public long Size => size;

        public byte ReadByte(long offset) { return (byte)Read(offset); }
        public ushort ReadWord(long offset) { return (ushort)Read(offset); }
        public uint ReadDoubleWord(long offset) { return (uint)Read(offset); }
        public ulong ReadQuadWord(long offset) { return Read(offset); }
        public void WriteByte(long offset, byte value) { Write(offset, value); }
        public void WriteWord(long offset, ushort value) { Write(offset, value); }
        public void WriteDoubleWord(long offset, uint value) { Write(offset, value); }
        public void WriteQuadWord(long offset, ulong value) { Write(offset, value); }

        private ulong Read(long offset)
        {
            return mem.TryGetValue(offset & ~3L, out var v) ? v : 0UL;
        }

        private void Write(long offset, ulong value)
        {
            mem[offset & ~3L] = value & 0xFFFFFFFFUL;
        }

        private readonly long size;
        private Dictionary<long, ulong> mem;
    }
}
