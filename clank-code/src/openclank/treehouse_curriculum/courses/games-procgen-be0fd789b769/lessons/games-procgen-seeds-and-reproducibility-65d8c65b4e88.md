# Repeating a generated map with the same seed

A seed is the starting number for a sequence of choices. Write down the starting number and the rule that turns one number into the next. Someone else needs both to reproduce the same rooms or terrain.

- Reproduce output with the same algorithm version, seed, parameters and relevant input data. A seed alone cannot describe a changed generator.
- Tiny illustrative generator: `next = (5×state+1) mod 16`. Starting at 3 gives 0,1,6,15. This small generator is for tracing, not production randomness.
- Use a value to choose content through an explicit distribution. Mapping values 0–3 to rare loot and the rest to common loot defines a rule you can audit.
- Separate random choices from stable identifiers. Adding one random draw earlier can shift all later results.

**Self-check:** Start with 4 and trace four values using the given rule. Write down everything someone would need to get the same results. If you change the divisor used to take the remainder, why might starting at 4 now give different results?
