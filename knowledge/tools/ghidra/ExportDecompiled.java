// Export decompiled C for functions matching a name regex or all exports; writes to a file given via script arg or stdout.
//@category Analysis
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;
import ghidra.program.model.symbol.SourceType;
import java.io.PrintWriter;
import java.io.File;
import java.util.regex.Pattern;

public class ExportDecompiled extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String pattern = args.length > 0 ? args[0] : ".*";
        String outPath = args.length > 1 ? args[1] : "/tmp/decompiled.txt";
        int max = args.length > 2 ? Integer.parseInt(args[2]) : 200;
        Pattern p = Pattern.compile(pattern, Pattern.CASE_INSENSITIVE);
        DecompInterface di = new DecompInterface();
        di.openProgram(currentProgram);
        PrintWriter pw = new PrintWriter(new File(outPath));
        int n = 0;
        FunctionIterator it = currentProgram.getFunctionManager().getFunctions(true);
        while (it.hasNext() && n < max) {
            Function f = it.next();
            String nm = f.getName();
            if (!p.matcher(nm).find()) continue;
            DecompileResults res = di.decompileFunction(f, 60, monitor);
            pw.println("=== " + nm + " @ " + f.getEntryPoint() + " ===");
            if (res.decompileCompleted()) pw.println(res.getDecompiledFunction().getC());
            else pw.println("(decompile failed: " + res.getErrorMessage() + ")");
            pw.println();
            n++;
        }
        pw.println("TOTAL_MATCHED_EXPORTED=" + n);
        pw.close();
        println("Exported " + n + " functions to " + outPath);
    }
}
