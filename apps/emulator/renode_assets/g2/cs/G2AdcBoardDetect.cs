//
// Even G2 Apollo510B -- ADC board-detect model @0x40038000. Native C# port of
// g2emu/py/adc_boarddetect.py (stateless; see that file for the firmware decode):
//   0x38 FIFO status -> 1 sample available ; 0x3c FIFO POP -> slot 3, sample 3442 (~1000 mV) ;
//   0x0c..0x28 SLnCFG -> mode 8 ; everything else reads 0 ; writes are ignored.
//
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2AdcBoardDetect : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize
    {
        public G2AdcBoardDetect(IMachine machine, long size = 0x1000)
        {
            this.size = size;
        }

        public void Reset()
        {
        }

        public long Size => size;

        public byte ReadByte(long offset) { return (byte)Read(offset); }
        public ushort ReadWord(long offset) { return (ushort)Read(offset); }
        public uint ReadDoubleWord(long offset) { return (uint)Read(offset); }
        public ulong ReadQuadWord(long offset) { return Read(offset); }
        public void WriteByte(long offset, byte value) { }
        public void WriteWord(long offset, ushort value) { }
        public void WriteDoubleWord(long offset, uint value) { }
        public void WriteQuadWord(long offset, ulong value) { }

        private static ulong Read(long off)
        {
            if(off == 0x38)
            {
                return FIFO_STAT;
            }
            if(off == 0x3c)
            {
                return FIFO_POP;
            }
            if(off >= 0x0c && off <= 0x28)
            {
                return SLOTCFG;
            }
            return 0;
        }

        private readonly long size;

        private const ulong SLOT = 3;
        private const ulong SAMPLE = 3442;
        private const ulong FIFO_POP = ((SLOT & 0x7) << 28) | ((SAMPLE & 0x3fff) << 6);   // 0x30035C80
        private const ulong FIFO_STAT = 0x00100000;
        private const ulong SLOTCFG = 0x00000800;
    }
}
