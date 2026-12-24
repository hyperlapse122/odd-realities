# Alert 2, Renode LE Encrypt compatibility

Keep the controller model unchanged. G2Iom.BuildHciCommandComplete handles
opcode 0x2017 by taking exactly one 16-byte key and one 16-byte plaintext
block, reversing each from HCI byte order, encrypting one block without
padding and reversing the result. This emulates the controller primitive
used during pairing. It never chains blocks or encrypts application messages.
Adding an IV or padding would change the controller response.

The Rust peer checks the FIPS 197 AES-128 example in aes128_fips_197_vector.
The firmware integration test in renode_g2_io.rs checks that pairing issues
the command. To check the C# handler independently, I compiled its unchanged
method body in a .NET 8 console harness and compared the entire response to
the same known-answer vector in HCI byte order. The bytes matched.

| Packet | Hex |
| --- | --- |
| Command | `011720200f0e0d0c0b0a09080706050403020100ffeeddccbbaa99887766554433221100` |
| Command Complete | `040e14011720005ac5b47080b7cdd830047b6ad8e0c469` |

This disposition applies only to the single-block controller command.
