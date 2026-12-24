//@category Analysis
import ghidra.app.script.GhidraScript;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolIterator;
import ghidra.program.model.symbol.SymbolType;
import java.io.PrintWriter;
import java.io.File;

public class ListExports extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args.length > 0 ? args[0] : "/tmp/exports.txt";
        PrintWriter pw = new PrintWriter(new File(outPath));
        SymbolIterator it = currentProgram.getSymbolTable().getAllSymbols(true);
        int n = 0;
        for (Symbol s : (Iterable<Symbol>) () -> it) {
            if (s.isExternalEntryPoint() || s.getSymbolType() == SymbolType.FUNCTION) {
                if (s.isGlobal() || s.isExternalEntryPoint()) {
                    pw.println(s.getAddress() + "\t" + s.getName(true));
                    n++;
                    if (n > 5000) break;
                }
            }
        }
        pw.println("TOTAL=" + n);
        pw.close();
        println("Listed " + n + " symbols to " + outPath);
    }
}
