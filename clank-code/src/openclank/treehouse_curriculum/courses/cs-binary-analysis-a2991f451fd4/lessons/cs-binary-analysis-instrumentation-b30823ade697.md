# Observe by adding measurements

Instrumentation adds a measurement to a running program. A counter starting at zero and incrementing at entry to a helper reads 3 after three calls. The extra work can itself affect elapsed time.

- Instrumentation records events such as calls, coverage, allocation, or timing. It can be inserted at build time or during execution.
- Logging each loop iteration adds work and can alter scheduling. Compare with a baseline and define what is measured.
- Process injection places code in another process's execution context; it is a different authority boundary, not a prerequisite for ordinary logging.

**Try:** Design a count of calls to an owned helper. Name an overhead/bias and a baseline comparison.
