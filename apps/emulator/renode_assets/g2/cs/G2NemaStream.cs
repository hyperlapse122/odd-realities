//
// Even G2 Apollo510B -- Nema GPU stub @0x40090000 with STREAMING command-list capture.
// Native C# port of g2emu/py/nema_gpu_stream.py (same registers, same files, same IRQ).
//
//   * 0x1ec -> HW ID 0x86362000 (draw-deps.md s1: otherwise every draw no-ops); 0x1f0/0x15c -> 0
//   * write 0xec with bit2 (ring kick): 0x148 := 0x7fffffff, walk the ring's (reg,val) pairs from
//     the previous tail, append every command list ((0xf0,addr) then (0xf4,nwords)) to
//     $G2_CAPTURE_OUT/nema_cmdlists.bin as 'NCL0' + u32 nwords + nwords*u32 (flushed per list),
//     then pend NVIC IRQ 28 via ISPR0.  0xec without bit2 = ring init (tail = base).
//   * rasterizer: executes each captured list's (reg,val) pairs against persistent Nema state
//     (TEX0/1/2 bindings, clip, matrix, colors, codeptr) into SRAM: L8 fills/lines/quads,
//     A4/L8 glyph blits, L8->L4 two-pass conversion through TEX2 AL44, and panel L8 copy.
//   * emulator-only: 0xff0 W = dump framebuffers (fb_a4.bin from L4 TEX2 target,
//     drawbuf_l8.bin from L8 TEX0 canvas, fb_panel.bin from panel L8 TEX0; firmware pointers
//     used when available, otherwise the observed Nema target bases),
//     0xff4 R = kicks, 0xff8 R = lists, 0xffc R = elapsed VIRTUAL time in ms (polled by g2emu).
//   * log lines go to $G2_CAPTURE_OUT/nema_capture.log (one append per line, like the original).
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Antmicro.Renode.Core;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;

namespace Antmicro.Renode.Peripherals.G2emu
{
    public class G2NemaStream : IBytePeripheral, IWordPeripheral, IDoubleWordPeripheral, IQuadWordPeripheral, IKnownSize, IDisposable
    {
        public G2NemaStream(IMachine machine, long size = 0x1000)
        {
            this.machine = machine;
            this.size = size;
            // Fallback without G2_CAPTURE_OUT: Renode's working directory. g2emu always sets it.
            outDir = "./";
            try
            {
                var o = Environment.GetEnvironmentVariable("G2_CAPTURE_OUT");
                if(!string.IsNullOrEmpty(o))
                {
                    outDir = o.EndsWith("/") ? o : o + "/";
                }
            }
            catch(Exception)
            {
            }
            traceEnabled = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("G2_NEMA_TRACE"));
            Reset();
        }

        public void Reset()
        {
            Dispose();
            mem = new Dictionary<long, ulong>();
            kicks = 0;
            done = false;
            ringBase = null;
            tail = null;
            lists = 0;
            cl = null;
            regs.Clear();
            regs[0x160] = 0x3f800000u; // MM00 = 1
            regs[0x170] = 0x3f800000u; // MM11 = 1
            regs[0x180] = 0x3f800000u; // MM22 = 1
            linearWritten = offsetWritten = offsetOnly = false;
            cachedMem.Clear();
            dirtyMem.Clear();
            drawsRasterized = 0;
            fillPixels = 0;
            blitPixels = 0;
            conversionPixels = 0;
            lastCanvasBase = 0;
            lastCanvasSize = 0;
            lastPanelBase = 0;
            lastPanelSize = 0;
            lastFb4Base = 0;
            rasterLogged = false;
            Directory.CreateDirectory(outDir);
        }

        // Also called by Reset: a reset starts new capture files; the runner deletes the old
        // ones, and a stream kept open would go on writing to a deleted file.
        public void Dispose()
        {
            if(stream != null)
            {
                stream.Dispose();
                stream = null;
            }
            foreach(var w in logs.Values) w.Dispose();
            logs.Clear();
            foreach(var f in dumps.Values) f.Dispose();
            dumps.Clear();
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

        private IBusController Bus => machine.GetSystemBus(this);

        private ulong Get(long o)
        {
            return mem.TryGetValue(o, out var v) ? v : 0;
        }

        private ulong Rd(ulong a)
        {
            return Bus.ReadDoubleWord(a);
        }

        private void CapLog(string s)
        {
            AppendLine("nema_capture.log", s);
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

        // Rewrites a dump file in place through a stream kept open, for the same reason.
        private void WriteDump(string path, byte[] data)
        {
            if(!dumps.TryGetValue(path, out var f))
            {
                f = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.ReadWrite);
                dumps[path] = f;
            }
            f.Position = 0;
            f.Write(data, 0, data.Length);
            f.SetLength(data.Length);
            f.Flush();
        }

        private readonly Dictionary<string, FileStream> dumps = new Dictionary<string, FileStream>();

        private void DumpRegion(string name, ulong addr, long nbytes, string d)
        {
            if(addr == 0 || nbytes <= 0)
            {
                CapLog(string.Format("dump {0} skipped (addr=0x{1:x} n={2})", name, addr, nbytes));
                return;
            }
            try
            {
                WriteDump(d + name, Bus.ReadBytes(addr, (int)nbytes));
            }
            catch(Exception e)
            {
                CapLog(string.Format("fast dump failed ({0}), slow path", e.Message));
                using(var f = new FileStream(d + name, FileMode.Create, FileAccess.Write))
                {
                    for(long i = 0; i < nbytes; i += 4)
                    {
                        f.Write(BitConverter.GetBytes((uint)Rd(addr + (ulong)i)), 0, 4);
                    }
                }
            }
            CapLog(string.Format("dump {0}{1} addr=0x{2:x} bytes={3}", d.Replace(outDir, ""), name, addr, nbytes));
        }

        private static bool InSram(ulong a) { return a >= 0x20000000UL && a < 0x20400000UL; }

        private void DumpFbs(string d)
        {
            var fb4 = lastFb4Base != 0 ? lastFb4Base : 0x20080000UL;
            DumpRegion("fb_a4.bin", fb4, 0x14400, d);
            var p = Rd(0x20077b60);
            if(InSram(p))
            {
                var addr = Rd(p + 0x10);
                var len = (long)Math.Min(Rd(p + 0xc), 0x40000UL);
                if(InSram(addr) && InSram(addr + (ulong)len)) DumpRegion("drawbuf_l8.bin", addr, len, d);
            }
            else if(lastCanvasBase != 0 && lastCanvasSize > 0)
            {
                CapLog(string.Format("drawbuf_l8 pointer 0x{0:x} unavailable; using Nema TEX0 0x{1:x} size={2}", p, lastCanvasBase, lastCanvasSize));
                DumpRegion("drawbuf_l8.bin", lastCanvasBase, lastCanvasSize, d);
            }
            var panel = Rd(0x20002550);
            if(InSram(panel))
            {
                DumpRegion("fb_panel.bin", panel, 0x25800, d);
            }
            else if(lastPanelBase != 0 && lastPanelSize > 0)
            {
                CapLog(string.Format("fb_panel pointer 0x{0:x} unavailable; using Nema panel TEX0 0x{1:x} size={2}", panel, lastPanelBase, lastPanelSize));
                DumpRegion("fb_panel.bin", lastPanelBase, lastPanelSize, d);
            }
            else
            {
                CapLog(string.Format("skip fb_panel dump: pointer 0x{0:x} not in SRAM (display not initialized)", panel));
            }
            CapLog(string.Format("raster stats draws={0} fill_pixels={1} blit_pixels={2} conversion_pixels={3} fb4=0x{4:x} canvas=0x{5:x} panel=0x{6:x}",
                drawsRasterized, fillPixels, blitPixels, conversionPixels, fb4, lastCanvasBase, lastPanelBase));
        }

        private List<KeyValuePair<ulong, ulong>> Walk(ulong start, ulong end)
        {
            var pairs = new List<KeyValuePair<ulong, ulong>>();
            var n = ((long)end - (long)start) / 4;
            if((long)end - (long)start < 0)
            {
                n = (((long)end - (long)start) - 3) / 4;       // Python floor division
            }
            if(n <= 0 || n > MAX_WALK_WORDS)
            {
                CapLog(string.Format("walk skip start=0x{0:x} end=0x{1:x} n={2}", start, end, n));
                return pairs;
            }
            var a = start;
            while(a + 4 < end)
            {
                pairs.Add(new KeyValuePair<ulong, ulong>(Rd(a), Rd(a + 4)));
                a += 8;
            }
            return pairs;
        }

        private void AppendList(byte[] blob)
        {
            if(stream == null)
            {
                stream = new FileStream(outDir + "nema_cmdlists.bin", FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
            }
            stream.Write(blob, 0, blob.Length);
            stream.Flush();
        }

        private void OnKick(ulong val)
        {
            var t = val & ~0xFUL;
            if(kicks == 1)
            {
                CapLog(string.Format("ring regs: 0xf0=0x{0:x} 0xf4=0x{1:x} 0xec=0x{2:x}", Get(0xf0), Get(0xf4), val));
            }
            if(ringBase == null)
            {
                ringBase = t;
            }
            var prev = tail ?? ringBase.Value;
            tail = t;
            List<KeyValuePair<ulong, ulong>> pairs;
            if(t >= prev)
            {
                pairs = Walk(prev, t);
            }
            else
            {
                CapLog(string.Format("ring wrap prev=0x{0:x} tail=0x{1:x} base=0x{2:x}", prev, t, ringBase.Value));
                pairs = Walk(ringBase.Value, t);
            }
            if(kicks <= 12 && pairs.Count > 0)
            {
                CapLog(string.Format("kick {0} raw pairs: {1}", kicks,
                    string.Join(" ", pairs.Take(40).Select(p => string.Format("({0:x},{1:x})", p.Key, p.Value)))));
            }
            var c = cl;
            var ids = new List<ulong>();                  // (0xf0,addr) may arrive in the previous kick's region
            foreach(var pv in pairs)
            {
                // A masked F0/F4 pair advances the ring itself. Executing it as a draw
                // list would replay the ring and overwrite the current texture state.
                if(pv.Key == 0xff0000f0 || pv.Key == 0xff0000f4) continue;
                var r = pv.Key & 0xFFFF;                  // top byte may carry a byte-enable mask
                var v = pv.Value;
                if(r == 0xf0)
                {
                    c = v;
                }
                else if(r == 0xf4 && c != null)
                {
                    var n = v < MAX_CL_WORDS ? v : MAX_CL_WORDS;
                    var blob = new byte[8 + 4 * (long)n];
                    Encoding.ASCII.GetBytes("NCL0").CopyTo(blob, 0);
                    BitConverter.GetBytes((uint)n).CopyTo(blob, 4);
                    for(ulong i = 0; i < n; i++)
                    {
                        BitConverter.GetBytes((uint)Rd(c.Value + 4 * i)).CopyTo(blob, 8 + 4 * (long)i);
                    }
                    AppendList(blob);
                    lists++;
                    CapLog(string.Format("kick {0} tail=0x{1:x} CL#{2} addr=0x{3:x} words={4} (raw size=0x{5:x})",
                        kicks, t, lists, c.Value, n, v));
                    try
                    {
                        ExecuteList(c.Value, (int)n);
                    }
                    catch(Exception e)
                    {
                        this.Log(LogLevel.Warning, "Nema raster failed: {0}", e.Message);
                    }
                    c = null;
                }
                else if(r == 0x148)
                {
                    ids.Add(v);
                }
            }
            cl = c;
            if(ids.Count > 0)
            {
                CapLog(string.Format("kick {0} tail=0x{1:x} ids={2}", kicks, t, string.Join(",", ids)));
            }
            if(pairs.Count == 0)
            {
                CapLog(string.Format("kick {0} tail=0x{1:x} prev=0x{2:x} (no pairs)", kicks, t, prev));
            }
            try
            {
                FlushCachedMemory();
            }
            catch(Exception e)
            {
                this.Log(LogLevel.Warning, "Nema framebuffer flush failed: {0}", e.Message);
            }
        }

        private void Trace(string s)
        {
            if(!traceEnabled) return;
            try { AppendLine("nema_trace.log", s); }
            catch(Exception) { }
        }

        private void FlushCachedMemory()
        {
            if(dirtyMem.Count == 0) return;
            foreach(var baseAddr in dirtyMem)
            {
                if(cachedMem.TryGetValue(baseAddr, out var arr) && InSram(baseAddr) && arr != null && arr.Length > 0)
                {
                    Bus.WriteBytes(arr, baseAddr);
                }
            }
            dirtyMem.Clear();
            // Do not retain stale snapshots across kicks: CPU-side writes to framebuffer or
            // source SRAM between command lists must be visible on the next kick.
            cachedMem.Clear();
        }

        private byte[] GetCachedMemory(ulong baseAddr, int len)
        {
            if(!InSram(baseAddr) || len <= 0) return null;
            if(!cachedMem.TryGetValue(baseAddr, out var arr) || arr == null || arr.Length < len)
            {
                if(arr != null && dirtyMem.Contains(baseAddr)) Bus.WriteBytes(arr, baseAddr);
                arr = Bus.ReadBytes(baseAddr, len);
                cachedMem[baseAddr] = arr;
            }
            return arr;
        }

        private byte[] ReadMemoryRange(ulong addr, int len)
        {
            if(len <= 0) return new byte[0];
            foreach(var kv in cachedMem)
            {
                var b = kv.Value;
                if(b == null) continue;
                if(addr >= kv.Key && addr + (ulong)len <= kv.Key + (ulong)b.Length)
                {
                    var outb = new byte[len];
                    Buffer.BlockCopy(b, (int)(addr - kv.Key), outb, 0, len);
                    return outb;
                }
            }
            return Bus.ReadBytes(addr, len);
        }

        private void SetRegister(uint reg, uint val)
        {
            reg &= 0xffffu;
            if(reg <= 0x400u) regs[reg] = val;
            if(reg == 0x168u || reg == 0x174u) offsetWritten = true;
            else if(reg >= 0x160u && reg <= 0x170u) linearWritten = true;
        }

        private uint GetReg(uint reg)
        {
            return regs.TryGetValue(reg & 0xffffu, out var v) ? v : 0u;
        }

        private static float RawToFloat(uint raw)
        {
            return BitConverter.ToSingle(BitConverter.GetBytes(raw), 0);
        }

        private float GetMatrix(int idx)
        {
            if(offsetOnly && idx != 2 && idx != 5) return (idx == 0 || idx == 4 || idx == 8) ? 1.0f : 0.0f;
            var reg = (uint)(0x160 + idx * 4);
            if(regs.TryGetValue(reg, out var v)) return RawToFloat(v);
            return (idx == 0 || idx == 4 || idx == 8) ? 1.0f : 0.0f;
        }

        private struct TexDesc
        {
            public ulong Base;
            public uint Fstride;
            public uint Res;
            public int Format { get { return (int)((Fstride >> 24) & 0xffu); } }
            public int Stride { get { return (int)(Fstride & 0xffffu); } }
            public int Width { get { return (int)(Res & 0xffffu); } }
            public int Height { get { return (int)(Res >> 16); } }
        }

        private TexDesc GetTex(int idx)
        {
            var r = (uint)(idx * 0x10);
            return new TexDesc { Base = GetReg(r), Fstride = GetReg(r + 4), Res = GetReg(r + 8) };
        }

        private void GetDrawRect(out int x0, out int y0, out int x1, out int y1)
        {
            // Signed: a glyph at the left edge starts at x = -1.
            var s = GetReg(0x104);
            var e = GetReg(0x108);
            x0 = (short)s; y0 = (short)(s >> 16);
            x1 = (short)e; y1 = (short)(e >> 16);
        }

        private void GetClipRect(out int x0, out int y0, out int x1, out int y1)
        {
            var s = GetReg(0x110);
            var e = GetReg(0x114);
            x0 = (int)(s & 0xffffu); y0 = (int)(s >> 16);
            x1 = (int)(e & 0xffffu); y1 = (int)(e >> 16);
        }

        private static int Luminance(uint argb)
        {
            var r = (int)(argb & 0xffu);
            var g = (int)((argb >> 8) & 0xffu);
            var b = (int)((argb >> 16) & 0xffu);
            return (r * 77 + g * 150 + b * 29) >> 8;
        }

        private static void BlendL8(byte[] arr, TexDesc d, int x, int y, int lum, int alpha)
        {
            if(arr == null) return;
            if(x < 0 || y < 0 || x >= d.Width || y >= d.Height) return;
            var idx = y * d.Stride + x;
            if((uint)idx >= (uint)arr.Length) return;
            if(alpha >= 255)
            {
                arr[idx] = (byte)lum;
            }
            else if(alpha > 0)
            {
                var dst = arr[idx];
                arr[idx] = (byte)((lum * alpha + dst * (255 - alpha) + 127) / 255);
            }
        }

        private bool BeginDest(TexDesc d, out byte[] arr)
        {
            arr = null;
            if(d.Stride <= 0 || d.Width <= 0 || d.Height <= 0) return false;
            var len = d.Stride * d.Height;
            if(len <= 0 || len > 0x400000) return false;
            arr = GetCachedMemory(d.Base, len);
            if(arr != null) dirtyMem.Add(d.Base);
            return arr != null;
        }

        private void ExecuteList(ulong addr, int count)
        {
            if(count <= 0 || count > 0x20000) return;
            var raw = Bus.ReadBytes(addr, count * 4);
            for(var i = 0; i + 1 < count; i += 2)
            {
                var key = BitConverter.ToUInt32(raw, i * 4);
                var val = BitConverter.ToUInt32(raw, (i + 1) * 4);
                if(key == 0xff000100u)
                {
                    RasterizeDraw(val);
                }
                else
                {
                    SetRegister(key, val);
                }
            }
        }

        private void RasterizeDraw(uint cmd)
        {
            drawsRasterized++;
            // An unscaled blit writes only the offset (MM02, MM12). The rest of the matrix still holds
            // the last scaled draw, such as the 4x step of the L4 conversion, and does not apply.
            if(linearWritten) offsetOnly = false;
            else if(offsetWritten) offsetOnly = true;
            linearWritten = offsetWritten = false;
            var cp = GetReg(0x11c);
            var prim = (int)(cmd & 0xfu);
            if(!rasterLogged)
            {
                rasterLogged = true;
                CapLog(string.Format("raster started draws={0} codeptr=0x{1:x} cmd=0x{2:x} T0=0x{3:x} T1=0x{4:x} T2=0x{5:x}",
                    drawsRasterized, cp, cmd, GetReg(0x0), GetReg(0x10), GetReg(0x20)));
            }
            if(cp == 0x981f8000u || cp == 0x981e8000u)
            {
                ConvertPass(cp == 0x981f8000u);
                return;
            }
            if(cp == 0x941f801fu || cp == 0x941f8000u)
            {
                PanelCopy();
                return;
            }
            if(cp == 0x941f001fu)
            {
                // Panel clear shader writes the panel buffer directly (NEMA_BL_SRC), including alpha=0 black.
                FillDraw(prim, GetReg(0x12c) | 0xff000000u);
                return;
            }
            if(cp == 0x941d8000u || cp == 0x941e8000u)
            {
                var st = GetTex(1).Format;
                if(st == 0x34 || st == 0x35 || st == 0x09)
                {
                    TextureBlit(cp);
                    return;
                }
                FillDraw(prim, GetReg(0x12c));
                return;
            }
            if(cp == 0x941eb400u)
            {
                FillDraw(prim, GetReg(0x12c));
                return;
            }
            // Fallback: texture blits carry TEX1 A4/L8/L4; fills do not.
            var fmt = GetTex(1).Format;
            if(prim == 2 && (fmt == 0x34 || fmt == 0x35 || fmt == 0x09))
            {
                TextureBlit(cp == 0x941d8000u ? 0x941d8000u : 0x941e8000u);
            }
            else
            {
                FillDraw(prim, GetReg(0x12c));
            }
        }

        private void FillDraw(int prim, uint argb)
        {
            var d = GetTex(0);
            if(d.Format != 0x09) return;
            if(d.Height <= 0 || d.Width <= 0) return;
            if(d.Stride == 320 && d.Height == 480 && d.Base != lastCanvasBase)
            {
                lastPanelBase = d.Base;
                lastPanelSize = (long)d.Stride * d.Height;
            }
            else if(d.Height == 288 && d.Width == 576)
            {
                lastCanvasBase = d.Base;
                lastCanvasSize = (long)d.Stride * d.Height;
            }
            if(prim == 1)
            {
                FillLine(d, argb);
            }
            else if(prim == 2)
            {
                FillRect(d, argb);
            }
            else if(prim == 4 || prim == 5)
            {
                FillPoly(d, argb, prim == 4 ? 3 : 4);
            }
        }

        private void FillRect(TexDesc d, uint argb)
        {
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            int x0, y0, x1, y1, cx0, cy0, cx1, cy1;
            GetDrawRect(out x0, out y0, out x1, out y1);
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            if(x1 < x0) { var t = x0; x0 = x1; x1 = t; }
            if(y1 < y0) { var t = y0; y0 = y1; y1 = t; }
            x0 = Math.Max(0, Math.Max(x0, cx0)); y0 = Math.Max(0, Math.Max(y0, cy0));
            x1 = Math.Min(d.Width, Math.Min(x1, cx1)); y1 = Math.Min(d.Height, Math.Min(y1, cy1));
            var lum = Luminance(argb);
            var alpha = (int)((argb >> 24) & 0xffu);
            if(x1 <= x0 || y1 <= y0) return;
            fillPixels += (ulong)((x1 - x0) * (y1 - y0));
            for(var y = y0; y < y1; y++)
            {
                var idx = y * d.Stride + x0;
                if(alpha >= 255)
                {
                    for(var x = x0; x < x1; x++) arr[idx++] = (byte)lum;
                }
                else if(alpha > 0)
                {
                    for(var x = x0; x < x1; x++)
                    {
                        var dst = arr[idx];
                        arr[idx++] = (byte)((lum * alpha + dst * (255 - alpha) + 127) / 255);
                    }
                }
            }
        }

        private void FillLine(TexDesc d, uint argb)
        {
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            int x0, y0, x1, y1, cx0, cy0, cx1, cy1;
            GetDrawRect(out x0, out y0, out x1, out y1);
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            var lum = Luminance(argb);
            var alpha = (int)((argb >> 24) & 0xffu);
            if(alpha <= 0) return;
            cx0 = Math.Max(0, cx0); cy0 = Math.Max(0, cy0);
            cx1 = Math.Min(d.Width, cx1); cy1 = Math.Min(d.Height, cy1);
            var dx = Math.Abs(x1 - x0);
            var dy = Math.Abs(y1 - y0);
            var sx = x0 < x1 ? 1 : -1;
            var sy = y0 < y1 ? 1 : -1;
            var err = dx - dy;
            var guard = 0;
            while(guard++ < 100000)
            {
                if(x0 >= cx0 && x0 < cx1 && y0 >= cy0 && y0 < cy1)
                {
                    BlendL8(arr, d, x0, y0, lum, alpha);
                    fillPixels++;
                }
                if(x0 == x1 && y0 == y1) break;
                var e2 = err * 2;
                if(e2 > -dy) { err -= dy; x0 += sx; }
                if(e2 < dx) { err += dx; y0 += sy; }
            }
        }

        private static double RawPoint(uint raw)
        {
            return (double)(int)raw / 65536.0;
        }

        private void FillPoly(TexDesc d, uint argb, int n)
        {
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            int cx0, cy0, cx1, cy1;
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            cx0 = Math.Max(0, cx0); cy0 = Math.Max(0, cy0);
            cx1 = Math.Min(d.Width, cx1); cy1 = Math.Min(d.Height, cy1);
            if(cx1 <= cx0 || cy1 <= cy0) return;
            var xs = new double[n];
            var ys = new double[n];
            uint[] pxr = { 0x120, 0x130, 0x140, 0x150 };
            uint[] pyr = { 0x124, 0x134, 0x144, 0x154 };
            double minx = double.MaxValue, miny = double.MaxValue;
            double maxx = double.MinValue, maxy = double.MinValue;
            for(var i = 0; i < n; i++)
            {
                xs[i] = RawPoint(GetReg(pxr[i]));
                ys[i] = RawPoint(GetReg(pyr[i]));
                minx = Math.Min(minx, xs[i]); maxx = Math.Max(maxx, xs[i]);
                miny = Math.Min(miny, ys[i]); maxy = Math.Max(maxy, ys[i]);
            }
            var lum = Luminance(argb);
            var alpha = (int)((argb >> 24) & 0xffu);
            if(alpha <= 0) return;
            var bx0 = Math.Max(cx0, (int)Math.Floor(minx));
            var by0 = Math.Max(cy0, (int)Math.Floor(miny));
            var bx1 = Math.Min(cx1, (int)Math.Ceiling(maxx));
            var by1 = Math.Min(cy1, (int)Math.Ceiling(maxy));
            for(var y = by0; y < by1; y++)
            {
                for(var x = bx0; x < bx1; x++)
                {
                    var hits = 0;
                    for(var syi = 0; syi < 4; syi++)
                    {
                        var py = y + (syi + 0.5) / 4.0;
                        for(var sxi = 0; sxi < 4; sxi++)
                        {
                            var px = x + (sxi + 0.5) / 4.0;
                            var inside = false;
                            for(int i = 0, j = n - 1; i < n; j = i++)
                            {
                                var xi = xs[i]; var yi = ys[i];
                                var xj = xs[j]; var yj = ys[j];
                                var crosses = ((yi > py) != (yj > py)) &&
                                    (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
                                if(crosses) inside = !inside;
                            }
                            if(inside) hits++;
                        }
                    }
                    if(hits > 0)
                    {
                        var a = (alpha * hits + 8) / 16;
                        BlendL8(arr, d, x, y, lum, a);
                        fillPixels++;
                    }
                }
            }
        }

        private void TextureBlit(uint cp)
        {
            var d = GetTex(0);
            var s = GetTex(1);
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            if(s.Stride <= 0 || s.Width <= 0 || s.Height <= 0) return;
            var slen = s.Stride * s.Height;
            if(slen <= 0 || slen > 0x400000) return;
            byte[] src;
            try
            {
                src = ReadMemoryRange(s.Base, slen);
            }
            catch(Exception)
            {
                return;
            }
            int x0, y0, x1, y1, cx0, cy0, cx1, cy1;
            GetDrawRect(out x0, out y0, out x1, out y1);
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            if(x1 < x0) { var t = x0; x0 = x1; x1 = t; }
            if(y1 < y0) { var t = y0; y0 = y1; y1 = t; }
            x0 = Math.Max(0, Math.Max(x0, cx0)); y0 = Math.Max(0, Math.Max(y0, cy0));
            x1 = Math.Min(d.Width, Math.Min(x1, cx1)); y1 = Math.Min(d.Height, Math.Min(y1, cy1));
            if(x1 <= x0 || y1 <= y0) return;
            var m00 = GetMatrix(0); var m01 = GetMatrix(1); var m02 = GetMatrix(2);
            var m10 = GetMatrix(3); var m11 = GetMatrix(4); var m12 = GetMatrix(5);
            var modulate = cp == 0x941d8000u;
            var constAlpha = (int)((GetReg(0x204) >> 24) & 0xffu);
            var texColor = GetReg(0x1c);
            var texLum = Luminance(texColor);
            var fmt = s.Format;
            for(var y = y0; y < y1; y++)
            {
                for(var x = x0; x < x1; x++)
                {
                    var u = m00 * (x + 0.5) + m01 * (y + 0.5) + m02;
                    var v = m10 * (x + 0.5) + m11 * (y + 0.5) + m12;
                    var tx = (int)Math.Floor(u);
                    var ty = (int)Math.Floor(v);
                    if(tx < 0 || ty < 0 || tx >= s.Width || ty >= s.Height) continue;
                    int lum;
                    int alpha;
                    if(fmt == 0x34)
                    {
                        var idx = ty * s.Stride + (tx >> 1);
                        if(idx < 0 || idx >= src.Length) continue;
                        var b = src[idx];
                        var nib = (tx & 1) == 0 ? (b >> 4) : (b & 0x0f);
                        lum = texLum;
                        alpha = nib * 255 / 15;
                        if(modulate) alpha = alpha * constAlpha / 255;
                    }
                    else if(fmt == 0x35)
                    {
                        var idx = ty * s.Stride + (tx >> 1);
                        if(idx < 0 || idx >= src.Length) continue;
                        var b = src[idx];
                        var nib = (tx & 1) == 0 ? (b >> 4) : (b & 0x0f);
                        lum = nib * 17;
                        alpha = modulate ? constAlpha : 255;
                    }
                    else
                    {
                        var idx = ty * s.Stride + tx;
                        if(idx < 0 || idx >= src.Length) continue;
                        lum = src[idx];
                        alpha = modulate ? constAlpha : 255;
                    }
                    BlendL8(arr, d, x, y, lum, alpha);
                    blitPixels++;
                }
            }
        }

        private void ConvertPass(bool first)
        {
            var d = GetTex(2);
            var s = GetTex(1);
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            if(d.Format != 0x45) return;
            if(s.Stride <= 0 || s.Width <= 0 || s.Height <= 0) return;
            var slen = s.Stride * s.Height;
            if(slen <= 0 || slen > 0x400000) return;
            byte[] src;
            try
            {
                src = ReadMemoryRange(s.Base, slen);
            }
            catch(Exception)
            {
                return;
            }
            lastFb4Base = d.Base;
            int x0, y0, x1, y1, cx0, cy0, cx1, cy1;
            GetDrawRect(out x0, out y0, out x1, out y1);
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            if(x1 < x0) { var t = x0; x0 = x1; x1 = t; }
            if(y1 < y0) { var t = y0; y0 = y1; y1 = t; }
            x0 = Math.Max(0, Math.Max(x0, cx0)); y0 = Math.Max(0, Math.Max(y0, cy0));
            x1 = Math.Min(d.Width, Math.Min(x1, cx1)); y1 = Math.Min(d.Height, Math.Min(y1, cy1));
            if(x1 <= x0 || y1 <= y0) return;
            var m00 = GetMatrix(0); var m01 = GetMatrix(1); var m02 = GetMatrix(2);
            var m10 = GetMatrix(3); var m11 = GetMatrix(4); var m12 = GetMatrix(5);
            var fmt = s.Format;
            for(var y = y0; y < y1; y++)
            {
                for(var x = x0; x < x1; x++)
                {
                    var u = m00 * (x + 0.5) + m01 * (y + 0.5) + m02;
                    var v = m10 * (x + 0.5) + m11 * (y + 0.5) + m12;
                    var tx = (int)Math.Floor(u);
                    var ty = (int)Math.Floor(v);
                    if(tx < 0 || ty < 0 || tx >= s.Width || ty >= s.Height) continue;
                    if(fmt != 0x34 && fmt != 0x35) continue;
                    var sidx = ty * s.Stride + (tx >> 1);
                    if(sidx < 0 || sidx >= src.Length) continue;
                    var b = src[sidx];
                    var nib = (tx & 1) == 0 ? (b >> 4) : (b & 0x0f);
                    var didx = y * d.Stride + x;
                    if((uint)didx >= (uint)arr.Length) continue;
                    if(first) arr[didx] = (byte)((arr[didx] & 0x0f) | ((nib & 0x0f) << 4));
                    else arr[didx] = (byte)((arr[didx] & 0xf0) | (nib & 0x0f));
                    conversionPixels++;
                }
            }
        }

        private void PanelCopy()
        {
            var d = GetTex(0);
            var s = GetTex(1);
            byte[] arr;
            if(!BeginDest(d, out arr)) return;
            if(d.Format != 0x09 || s.Format != 0x09) return;
            if(s.Stride <= 0 || s.Width <= 0 || s.Height <= 0) return;
            var slen = s.Stride * s.Height;
            if(slen <= 0 || slen > 0x400000) return;
            byte[] src;
            try
            {
                src = ReadMemoryRange(s.Base, slen);
            }
            catch(Exception)
            {
                return;
            }
            lastPanelBase = d.Base;
            lastPanelSize = (long)d.Stride * d.Height;
            int x0, y0, x1, y1, cx0, cy0, cx1, cy1;
            GetDrawRect(out x0, out y0, out x1, out y1);
            GetClipRect(out cx0, out cy0, out cx1, out cy1);
            if(x1 < x0) { var t = x0; x0 = x1; x1 = t; }
            if(y1 < y0) { var t = y0; y0 = y1; y1 = t; }
            x0 = Math.Max(0, Math.Max(x0, cx0)); y0 = Math.Max(0, Math.Max(y0, cy0));
            x1 = Math.Min(d.Width, Math.Min(x1, cx1)); y1 = Math.Min(d.Height, Math.Min(y1, cy1));
            if(x1 <= x0 || y1 <= y0) return;
            var m02 = GetMatrix(2);
            var m12 = GetMatrix(5);
            for(var y = y0; y < y1; y++)
            {
                for(var x = x0; x < x1; x++)
                {
                    var tx = (int)Math.Floor(x + 0.5 + m02);
                    var ty = (int)Math.Floor(y + 0.5 + m12);
                    if(tx < 0 || ty < 0 || tx >= s.Width || ty >= s.Height) continue;
                    var sidx = ty * s.Stride + tx;
                    var didx = y * d.Stride + x;
                    if(sidx < 0 || sidx >= src.Length) continue;
                    if((uint)didx >= (uint)arr.Length) continue;
                    arr[didx] = src[sidx];
                }
            }
        }

        private void Write(long o, ulong value)
        {
            Trace(string.Format("W {0:x} {1:x}", o, value));
            mem[o] = value;
            if(o == 0xec)
            {
                var v = value & 0xFFFFFFFF;
                if((v & 0x4) != 0)
                {
                    kicks++;
                    done = true;
                    mem[0x148] = DONE_ID;
                    try
                    {
                        OnKick(v);
                    }
                    catch(Exception e)
                    {
                        this.Log(LogLevel.Warning, "Nema capture failed: {0}", e.Message);
                    }
                    try
                    {
                        Bus.WriteDoubleWord(NVIC_ISPR0, 1u << GPU_IRQ);
                    }
                    catch(Exception e)
                    {
                        this.Log(LogLevel.Warning, "Nema IRQ28 raise failed: {0}", e.Message);
                    }
                }
                else
                {
                    ringBase = v & ~0xFUL;              // ring init (ringbase|6) -> tail = base
                    tail = ringBase;
                    CapLog(string.Format("ring init 0xec=0x{0:x} base=0x{1:x}", v, ringBase.Value));
                }
            }
            else if(o == 0x148 && done)
            {
                mem[0x148] = DONE_ID;
            }
            else if(o == 0xff0)
            {
                try
                {
                    DumpFbs(outDir);
                }
                catch(Exception e)
                {
                    this.Log(LogLevel.Warning, "Nema fb dump failed: {0}", e.Message);
                }
            }
        }

        private ulong Read(long o)
        {
            var tv = ReadInner(o);
            Trace(string.Format("R {0:x} -> {1:x}", o, tv));
            return tv;
        }

        private ulong ReadInner(long o)
        {
            switch(o)
            {
            case 0x1ec:
                return HW_ID;
            case 0x1f0:
            case 0x15c:
                return 0;
            case 0xffc:
                try
                {
                    return (ulong)machine.LocalTimeSource.ElapsedVirtualTime.TotalMilliseconds & 0xFFFFFFFF;
                }
                catch(Exception)
                {
                    return 0;
                }
            case 0xff4:
                return kicks;
            case 0xff8:
                return lists;
            default:
                return Get(o);
            }
        }

        private readonly IMachine machine;
        private readonly long size;
        private readonly string outDir;
        private Dictionary<long, ulong> mem;
        private ulong kicks;
        private bool done;
        private ulong? ringBase;
        private ulong? tail;
        private ulong lists;
        private ulong? cl;
        private FileStream stream;
        private readonly bool traceEnabled;
        private readonly Dictionary<uint, uint> regs = new Dictionary<uint, uint>();
        private readonly Dictionary<ulong, byte[]> cachedMem = new Dictionary<ulong, byte[]>();
        private readonly HashSet<ulong> dirtyMem = new HashSet<ulong>();
        private bool linearWritten;
        private bool offsetWritten;
        private bool offsetOnly;
        private ulong drawsRasterized;
        private ulong fillPixels;
        private ulong blitPixels;
        private ulong conversionPixels;
        private ulong lastCanvasBase;
        private long lastCanvasSize;
        private ulong lastPanelBase;
        private long lastPanelSize;
        private ulong lastFb4Base;
        private bool rasterLogged;

        private const ulong HW_ID = 0x86362000;
        private const ulong DONE_ID = 0x7fffffff;
        private const ulong NVIC_ISPR0 = 0xE000E200;
        private const int GPU_IRQ = 28;
        private const long MAX_WALK_WORDS = 0x4000;
        private const ulong MAX_CL_WORDS = 0x20000;
    }
}
