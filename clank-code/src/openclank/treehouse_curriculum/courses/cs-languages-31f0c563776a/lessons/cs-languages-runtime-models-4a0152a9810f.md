# Compile, interpret, execute

Source code is text written for people and a language tool. A compiler translates it into another representation. A virtual machine can run instructions written for that virtual machine rather than directly for the processor.

- A compiler translates representations; an interpreter executes according to a representation's rules. A VM supplies an abstract execution target.
- A JIT compiles during execution. A language implementation can combine bytecode, interpretation, and native compilation.
- Garbage collection, explicit ownership, and manual allocation are different memory-management approaches; none fixes every resource bug.

**Try:** Sketch source→bytecode→VM and source→native machine code. Explain why 'interpreted language' is an incomplete description.
