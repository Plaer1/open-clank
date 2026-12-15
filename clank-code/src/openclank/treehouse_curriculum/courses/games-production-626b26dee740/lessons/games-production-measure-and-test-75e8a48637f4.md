# Writing test cases for a game build

A test pairs an action with an expected result. For a pickup, start with score zero, collect the item once, and expect the score to become one. Repeat from a known starting point when checking a fix.

- A functional test checks that a feature behaves as intended. A regression test repeats a case that once failed, so you notice if it breaks again. Also consider running on different devices, playing for a long time, and changing network conditions.
- Measure frame time and spikes, memory and load time on the target. 60 frames/second corresponds to about 16.67 ms per frame, but a good average can hide hitches.
- Before changing code for speed, find out where the game waits: the main processor, the graphics processor, reading or writing data, or one operation waiting for another. To check whether players understand a rule, watch someone play.
- Write an acceptance claim with evidence: “restart restores score and position after timeout on this build/platform.” Keep observed scope and remaining gaps.

**Self-check:** For a small game, write four test cases: ordinary success, an input at a limit, restarting after failure, and a sudden slowdown. For each case, say what you would do and what you expect to happen.
