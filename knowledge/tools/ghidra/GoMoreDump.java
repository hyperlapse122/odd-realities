import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import java.util.*;

public class GoMoreDump extends GhidraScript {
    public void run() throws Exception {
        Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x72000);
        Address hi = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x73400);
        FunctionManager fm = currentProgram.getFunctionManager();
        DecompInterface di = new DecompInterface(); di.openProgram(currentProgram);
        for (Function f : fm.getFunctions(lo, true)) {
            if (f.getEntryPoint().compareTo(hi) > 0) break;
            println("=== FUNC " + f.getEntryPoint() + " " + f.getName() + " [" + f.getBody().getMinAddress() + "-" + f.getBody().getMaxAddress() + "]");
            ReferenceIterator ri = currentProgram.getReferenceManager().getReferencesTo(f.getEntryPoint());
            while (ri.hasNext()) println("  CALLREF " + ri.next().getFromAddress());
            DecompileResults res = di.decompileFunction(f, 90, monitor);
            if (res.decompileCompleted()) println(res.getDecompiledFunction().getC());
            else println("DECOMP FAIL " + res.getErrorMessage());
        }
    }
}
