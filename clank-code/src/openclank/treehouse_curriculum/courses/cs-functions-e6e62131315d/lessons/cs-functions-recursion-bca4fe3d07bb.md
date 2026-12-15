# Recursive calls

A recursive function calls itself on a smaller part of the same problem. To total 1 through 2, add 2 to the total through 1. The smallest case needs a direct answer so the calls can stop.

- Recursion solves a problem using smaller instances. A base case returns without another recursive call.
- For n≥0: `sum_to(0)=0`; `sum_to(n)=n+sum_to(n−1)`.
- The decreasing n explains termination over this domain. Negative n would never reach zero under this rule.

**Try:** Expand sum_to(3), then state the input domain and why it matters.
