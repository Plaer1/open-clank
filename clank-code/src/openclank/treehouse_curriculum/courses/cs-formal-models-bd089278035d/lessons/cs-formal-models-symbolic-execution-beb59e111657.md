# Path conditions

Instead of choosing a number immediately, you can follow a branch with a placeholder x. Passing a test x > 0 adds a condition to your list. A later test x < 2 leaves just 1 as an integer that fits both.

- Symbolic execution represents input as a symbol and accumulates branch constraints.
- For `if x>2: if x<5: hit()`, the hit path requires 2<x<5. The allowed domain is integers.
- Many branches can cause path explosion. Concolic testing combines concrete runs with symbolic constraints.

**Try:** Find an integer input for the path; change the second condition to x<3 and explain the result.
