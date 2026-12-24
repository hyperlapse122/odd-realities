import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
public class DecompileAddr extends GhidraScript {
    public void run() throws Exception {
        String[] a = getScriptArgs();
        Address addr = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(a[0]);
        Function f = currentProgram.getFunctionManager().getFunctionContaining(addr);
        println("addr="+addr+" func="+(f==null?"null":f.getName()+ " entry="+f.getEntryPoint()));
        if (f != null) {
            DecompInterface di = new DecompInterface(); di.openProgram(currentProgram);
            DecompileResults r = di.decompileFunction(f, 60, monitor);
            if (r.decompileCompleted()) println(r.getDecompiledFunction().getC());
            else println("decompile failed "+r.getErrorMessage());
        }
    }
}
