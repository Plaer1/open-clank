# Tests that challenge a claim

A test compares an observed result with an expected one. Boundary cases include an empty collection or the first place where a match can occur. For a list with repeated values, a test can distinguish returning the first match from returning the last.

`first_index(items, x)` promises the position of the first match or None when no match exists. It also promises to leave the input alone. For `first_index([2, 2], 2)`, the expected position is 0. A function that returns the last match gives 1, so this test catches that mistake.

Look for groups of cases that might behave differently: empty lists, a single item, repeated entries, absent targets and values near a limit. Include invalid input when the contract defines its behavior. Passing these tests gives evidence about the cases you tried.

**Try:** Write three high-value tests for first_index, including empty input and duplicates, with expected outcomes.
