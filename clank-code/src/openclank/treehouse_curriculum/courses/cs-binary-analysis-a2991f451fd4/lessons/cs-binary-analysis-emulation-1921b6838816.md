# Mediated execution and isolation

An emulator models a machine's behavior in software. For example, it can keep a number representing a simulated register and update it when a simulated instruction adds one. A virtual machine monitor manages guest machines.

- Dynamic binary translation converts blocks during execution; QEMU TCG translates target instructions for the host.
- Virtualization presents a guest machine using hypervisor facilities; emulation and virtualization can be combined.
- A behavioral sandbox observes execution within an isolated environment. VM introspection observes guest state from outside the guest; neither guarantees faithful behavior or perfect containment.

**Try:** Classify translating another CPU's instructions versus observing a guest's memory from the hypervisor. Name one possible environment mismatch.
