# Greedy choices and search

A greedy algorithm commits to the choice that looks best now. When choosing items totaling 6 from 4, 3 and 3, taking 4 first leaves an impossible remainder of 2. Backtracking lets you undo that choice and try 3.

- Greedy commits to a locally attractive choice; correctness needs a property that makes such choices safe.
- Backtracking explores choices, then undoes a choice when it cannot lead to a solution. Prune only with a justified rule.
- With coins {1,3,4}, greedy largest-first makes 6 as 4+1+1; 3+3 uses fewer coins.

**Try:** Show the failed greedy choice, then outline a backtracking state and a valid pruning rule for a target sum.
