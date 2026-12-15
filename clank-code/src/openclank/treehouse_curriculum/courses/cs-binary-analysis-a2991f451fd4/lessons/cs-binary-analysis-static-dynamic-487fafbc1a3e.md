# Potential paths and observed runs

Static analysis inspects a program without running it. Dynamic analysis observes a particular run. Seeing the text “ready” in a file tells you it is present. Recording “ready” on screen also tells you that run displayed it.

- Static analysis studies artifacts without relying on a particular target execution: headers, strings, imports, instructions, and control flow.
- Dynamic analysis records what happened for selected inputs and environment. It can reveal values unavailable in the file.
- A string's presence does not prove it was used; an unobserved branch is not necessarily unreachable.

**Try:** A binary contains 'denied' but one run prints 'ok'. State what each observation supports and one next experiment.
