import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
public class BranchTo extends GhidraScript {
 public void run() throws Exception {
  Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x72dd0);
  Address lo2 = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x72dd1);
  Address lo3 = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x7325c);
  Address lo4 = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x7325d);
  InstructionIterator it = currentProgram.getListing().getInstructions(true);
  int n=0;
  while(it.hasNext()) {
   Instruction ins = it.next();
   FlowType ft = ins.getFlowType();
   for (int i=0;i<ins.getNumOperands();i++) {
    for (Object o : ins.getOpObjects(i)) {
     if (o instanceof Address) {
      Address a=(Address)o;
      if (a.equals(lo)||a.equals(lo2)||a.equals(lo3)||a.equals(lo4)) {
       println("BRANCH " + ins.getAddress() + " : " + ins);
       n++;
      }
     }
    }
   }
  }
  println("COUNT="+n);
 }
}
