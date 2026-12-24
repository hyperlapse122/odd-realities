import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import ghidra.app.decompiler.*;
public class RefsTo extends GhidraScript {
    public void run() throws Exception {
        String[] targets = {"72dd0","72dc8","7325c","73114","72db2","72da8"};
        DecompInterface di = new DecompInterface(); di.openProgram(currentProgram);
        for (String t : targets) {
            Address a = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(t);
            println("## REFS TO " + t);
            ReferenceIterator ri = currentProgram.getReferenceManager().getReferencesTo(a);
            while (ri.hasNext()) {
                Reference r = ri.next();
                Address from = r.getFromAddress();
                Function f = currentProgram.getFunctionManager().getFunctionContaining(from);
                println("  from " + from + " type=" + r.getReferenceType() + " func=" + (f==null?"null":f.getEntryPoint()+" "+f.getName()));
                if (f != null) {
                    DecompileResults res = di.decompileFunction(f, 60, monitor);
                    if (res.decompileCompleted()) println(res.getDecompiledFunction().getC());
                }
            }
        }
    }
}
