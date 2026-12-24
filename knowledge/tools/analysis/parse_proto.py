#!/usr/bin/env python3
import re, sys, os, json, glob

args = [arg for arg in sys.argv[1:] if arg != '--all']
if len(args) > 1:
    raise SystemExit('usage: parse_proto.py [--all] [blutter_out]')
OUT = args[0] if args else 'blutter_out'
all_packages = '--all' in sys.argv[1:]
if all_packages:
    files = sorted(glob.glob(os.path.join(OUT, 'asm/**/*.pb.dart'), recursive=True))
else:
    files = sorted(glob.glob(os.path.join(OUT,'asm/even_connect/g2/proto/generated/**/*.pb.dart'), recursive=True))
    files += sorted(glob.glob(os.path.join(OUT,'asm/even_connect/g1/proto/generated/**/*.pb.dart'), recursive=True))

def specialized_aqs():
    path = os.path.join(OUT, 'asm/protobuf/src/protobuf/internal.dart')
    try:
        text = open(path, errors='replace').read()
    except OSError:
        return False
    match = re.search(r'^  _ aQS\([^\n]*\) \{(.*?)^  \}', text, re.M | re.S)
    if not match:
        return False
    body = match.group(1)
    return (re.search(r'\br16 = 2\b', body) is not None
            and re.search(r'\br16 = 130\b', body) is not None
            and '"name"' in body and 'BuilderInfo::add' in body)

AQS_NAME_TAG_ONE = specialized_aqs()

def read_instrs(lines, start, end):
    """Parse blutter asm lines [start,end) into instructions {addr,text,raw}."""
    out=[]; pending=None
    for l in lines[start:end]:
        mh = re.match(r'    // 0x([0-9a-f]+): ?(.*)$', l)
        mr = re.match(r'    //     0x([0-9a-f]+): ?(.*)$', l)
        if mh:
            addr=int(mh.group(1),16)
            pending={'addr':addr,'text':mh.group(2).strip(),'raw':''}
            out.append(pending)
        elif mr:
            addr=int(mr.group(1),16); raw=mr.group(2).strip()
            if pending is not None and pending['addr']==addr:
                pending['raw']=raw
                pending=None
            else:
                out.append({'addr':addr,'text':'','raw':raw})
    # blutter prints many raw instructions as 'high-level' lines with no paired raw line
    mn = re.compile(r'^(ldr|ldrb|ldrh|ldrsb|ldrsw|ldur|str|strb|strh|stur|mov|movk|add|sub|and|orr|eor|lsl|lsr|asr|cmp|b\.|b\s|bl\s|blr|ret|stp|ldp|sbfx|ubfx|csel|cset|cbnz|cbz|tbz|tbnz|tst|mvn|mul|neg|nop|sxtw|uxtw|fmov|fadd|fsub|fmul|fdiv|fcvt|scvtf|frint|sqrt|fcmp|fabsl|fnmsub|fmla|fms|ldar|stlr)')
    for x in out:
        if not x['raw'] and x['text'] and mn.match(x['text'].strip()):
            x['raw'] = x['text'].strip()
    return out

def pp_str(s):
    m = re.search(r'\[pp\+0x[0-9a-f]+\]\s*(.*)$', s)
    if m: return m.group(1)
    m = re.search(r'; \[[^\]]+\]\s*(.*)$', s)
    if m: return m.group(1)
    return s

def parse_messages(path):
    lines = open(path, errors='ignore').read().splitlines()
    classes=[]
    for idx,l in enumerate(lines):
        m = re.match(r'class (\w+) extends GeneratedMessage', l)
        if m: classes.append([m.group(1), idx, len(lines)])
    for k in range(len(classes)):
        if k+1<len(classes): classes[k][2]=classes[k+1][1]
    res=[]
    for name,a,b in classes:
        seg=lines[a:b]
        st=None
        for j,l in enumerate(seg):
            if re.match(r'\s*static BuilderInfo _i\(\)', l): st=j; break
        if st is None: continue
        en=len(seg)
        for j in range(st+1, len(seg)):
            if re.match(r'  \}', seg[j]): en=j; break
        ins=read_instrs(seg, st+1, en)
        # find BuilderInfo::X calls
        fields=[]; cur=[]
        for idx,inst in enumerate(ins):
            combined = inst['raw'] + ' ' + inst['text']
            mm = re.search(r'BuilderInfo::(\w+)', inst['raw'])
            if mm:
                meth=mm.group(1)
                if meth not in ('BuilderInfo','oo'):
                    ctx = cur + [inst]
                    # helper: get pp string content of an instruction
                    def ppc(x):
                        s = pp_str(x['raw']) if x['raw'] else x['text']
                        m2 = re.search(r'\[pp\+0x[0-9a-f]+\]\s*(.*)$', x['raw'])
                        if m2: s=m2.group(1)
                        return s
                    # name: last String pp ref in ctx
                    fname=None; tag=None; kind=None; ftype=None
                    for x in reversed(ctx):
                        cand = x['raw'] or x['text']
                        ms = re.search(r'\[pp\+0x[0-9a-f]+\]\s*"([^"]+)"', cand)
                        if ms and fname is None:
                            fname=ms.group(1)
                        mt = re.search(r'TypeArguments: <([^>]+)>', cand)
                        if mt and ftype is None: ftype=mt.group(1).strip()
                        mc = re.search(r'Closure: \(\) => (\w+)', cand) or re.search(r'Instance_(\w+)', cand)
                        if mc and ftype is None: ftype=mc.group(1)
                    # tag
                    # aOS/aOB/aInt64/pPS pass the tag in x2/r2, not x0.
                    if meth in ('aOS','aOB','aInt64','pPS','aI','aD'):
                        for x in reversed(ctx):
                            mt=re.match(r'mov\s+x2,\s*#(0x[0-9a-fA-F]+|\d+)', x['raw'])
                            if mt: tag=int(mt.group(1),0); break
                    elif meth == 'pc':
                        # Repeated field with enum/closure: the first mov x0 before the
                        # name is the field tag; the later mov x0 (0x206=518) is the
                        # protobuf kind argument, not a tag.
                        nameidx=None
                        for i2 in range(len(ctx)-1,-1,-1):
                            if re.search(r'\[pp\+0x[0-9a-f]+\]\s*"[^"]+"', ctx[i2]['raw']):
                                nameidx=i2; break
                        if nameidx is not None:
                            for j2 in range(nameidx-1,-1,-1):
                                mt=re.match(r'mov\s+x0,\s*#(0x[0-9a-fA-F]+|\d+)', ctx[j2]['raw'])
                                if mt: tag=int(mt.group(1),0); break
                    else:
                        # find instruction that stores name+tag (stp x16,x0,[SP,#8]) or for aOM/e: mov x0,#tag followed by name load
                        for i2 in range(len(ctx)-1,-1,-1):
                            r2=ctx[i2]['raw']
                            if re.search(r'stp\s+x16,\s*x0,\s*\[SP, #8\]', r2):
                                for j2 in range(i2-1,-1,-1):
                                    mt=re.match(r'mov\s+x0,\s*#(0x[0-9a-fA-F]+|\d+)', ctx[j2]['raw'])
                                    if mt: tag=int(mt.group(1),0); break
                                break
                        if tag is None:
                            # aOM/e pattern: find 'mov x0,#N' after 'stp lr,x16' or directly before name
                            # find name instruction index
                            nameidx=None
                            for i2 in range(len(ctx)-1,-1,-1):
                                if re.search(r'\[pp\+0x[0-9a-f]+\]\s*"[^"]+"', ctx[i2]['raw']):
                                    nameidx=i2; break
                            if nameidx is not None:
                                for j2 in range(nameidx-1,-1,-1):
                                    mt=re.match(r'mov\s+x0,\s*#(0x[0-9a-fA-F]+|\d+)', ctx[j2]['raw'])
                                    if mt: tag=int(mt.group(1),0); break
                    if meth == 'aQS' and AQS_NAME_TAG_ONE:
                        # In this Dart protobuf implementation aQS takes no
                        # caller-supplied name or tag. Its body registers
                        # the required string field named 'name' with tag 1.
                        fname, tag, ftype = 'name', 1, 'string'
                    # kind
                    if meth in ('a','p','pc','pPS','aInt','aInt64'):
                        for i2 in range(len(ctx)-1,-1,-1):
                            if re.match(r'str\s+x0,\s*\[SP(?:, #0)?\]', ctx[i2]['raw']):
                                for j2 in range(i2-1,-1,-1):
                                    mt=re.match(r'mov\s+x0,\s*#(0x[0-9a-fA-F]+|\d+)', ctx[j2]['raw'])
                                    if mt: kind=int(mt.group(1),0); break
                                break
                    fields.append({'name':fname,'tag':tag,'type':ftype,'kind':kind,'meth':meth})
                cur=[]
            else:
                cur.append(inst)
        # postprocess
        for f in fields:
            m=f['meth']
            if m=='aOS': f['type']='string'
            elif m=='aOB': f['type']='bool'
            elif m in ('aInt','aInt64','aI'): f['type']='int64' if m=='aInt64' else 'int'
            elif m=='aD': f['type']='double'
            elif m=='pc': f['type']=f['type'] or 'message'
            elif m=='pPS': f['type']='string'
            elif m=='p':
                f['type']=f['type'] or 'int'
            f['repeated'] = m in ('pc','pPS','p') or (f.get('kind') is not None and (f['kind'] & 0x06)==0x06 and m=='a')
            if f.get('kind') is not None: f['kind_hex']=hex(f['kind'])
        res.append({'class':name,'file':os.path.relpath(path,os.path.join(OUT,'asm')),'fields':fields})
    return res

allmsgs=[]
for f in files:
    try: allmsgs.extend(parse_messages(f))
    except Exception as e:
        import traceback; traceback.print_exc(); print('ERR', f, e, file=sys.stderr)
filename = 'proto_schema_all_raw.json' if all_packages else 'proto_schema_raw.json'
json.dump(allmsgs, open(os.path.join(OUT, filename),'w'), indent=1)
print('messages', len(allmsgs), 'fields', sum(len(m['fields']) for m in allmsgs))
