# Objects, address spaces, resources

A process is a running program with its own view of memory. A virtual address identifies a location in that view. Address 100 in one process and address 100 in another can map to different storage.

The operating system manages each process's mappings. Parts of its address space can hold instructions, library code, active function calls on a stack, or objects in dynamically allocated storage called a heap. Some regions can map to files.

An address also has a lifetime. Once a program frees an object's storage, that location can be used for something else. Using the old pointer assumes the former object is still there. Operating systems enforce process and privilege boundaries. Calling a function inside the same process does not establish another such boundary.

**Try:** Explain why the same numeric address in two processes need not refer to the same data. Identify a use-after-free assumption.
