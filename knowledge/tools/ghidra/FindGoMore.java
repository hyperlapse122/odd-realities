import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.mem.*;
import ghidra.program.model.symbol.*;
import ghidra.app.decompiler.*;
import java.util.*;

public class FindGoMore extends GhidraScript {
    public void run() throws Exception {
        Memory mem = currentProgram.getMemory();
        String[] needles = {"gomore pKey len is err", "gomore store pKey success", "gomore store data len"};
        AddressFactory af = currentProgram.getAddressFactory();
        AddressSpace sp = af.getDefaultAddressSpace();
        for (String needle : needles) {
            byte[] pat = needle.getBytes("ASCII");
            Address found = mem.findBytes(sp.getMinAddress(), pat, null, true, monitor);
            if (found == null) { println("NOT FOUND " + needle); continue; }
            println("STRING " + needle + " @ " + found);
            ReferenceIterator refs = currentProgram.getReferenceManager().getReferencesTo(found);
            int n=0;
            for (Reference r : refs) {
                Address from = r.getFromAddress();
                Function f = currentProgram.getFunctionManager().getFunctionContaining(from);
                println("  ref from " + from + " func=" + (f==null?"null":f.getName()+ " entry="+f.getEntryPoint()));
                if (f != null && n<1) {
                    DecompInterface di = new DecompInterface();
                    di.openProgram(currentProgram);
                    DecompileResults res = di.decompileFunction(f, 60, monitor);
                    if (res.decompileCompleted()) println(res.getDecompiledFunction().getC());
                    n++;
                }
            }
        }
    }
}
