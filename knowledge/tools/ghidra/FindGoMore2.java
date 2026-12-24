import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.mem.*;
import ghidra.program.model.symbol.*;
import ghidra.program.model.scalar.Scalar;
import ghidra.app.decompiler.*;
import java.util.*;

public class FindGoMore2 extends GhidraScript {
    public void run() throws Exception {
        println("PROGRAM " + currentProgram.getName() + " lang=" + currentProgram.getLanguage().getLanguageID() + " min=" + currentProgram.getMinAddress());
        Memory mem = currentProgram.getMemory();
        for (MemoryBlock mb : mem.getBlocks()) println("BLOCK " + mb.getName() + " " + mb.getStart() + "-" + mb.getEnd() + " init=" + mb.isInitialized());
        String[] needles = {"gomore pKey len is err", "pKey.bin", "[RING]gomore store pKey", "AT^EP_ALGO", "algo_reset"};
        AddressSpace sp = currentProgram.getAddressFactory().getDefaultAddressSpace();
        for (String needle : needles) {
            byte[] pat = needle.getBytes("ASCII");
            Address a = mem.findBytes(currentProgram.getMinAddress(), pat, null, true, monitor);
            if (a == null) { println("NOT FOUND " + needle); continue; }
            println("STRING " + needle + " @ " + a);
            ReferenceIterator ri = currentProgram.getReferenceManager().getReferencesTo(a);
            while (ri.hasNext()) println("  DIRECT REF " + ri.next());
        }
        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        int n=0;
        while (it.hasNext()) {
            Instruction ins = it.next();
            for (int i=0;i<ins.getNumOperands();i++) {
                for (Object o : ins.getOpObjects(i)) {
                    if (o instanceof Scalar) {
                        long v = ((Scalar)o).getUnsignedValue();
                        if (v >= 0x72f80 && v <= 0x731c0) {
                            println("SCALAR at " + ins.getAddress() + " : " + ins + " val=" + Long.toHexString(v));
                            n++;
                        }
                    }
                }
            }
        }
        println("SCALARS=" + n);
        // dump functions around any instruction referencing range; also resolve low/high target via findBytes near string
    }
}
