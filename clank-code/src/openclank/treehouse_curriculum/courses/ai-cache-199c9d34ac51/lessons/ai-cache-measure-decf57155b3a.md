# Measure useful cost, not guessed savings

If a receipt lists 1,000 input tokens including 600 cached tokens, count 400 at the fresh-input rate and 600 at the cached-input rate. Add output and any separately billed work. Check how the provider defines each field before doing the arithmetic.

- Read the provider's usage fields and current rates. Determine whether cached tokens are a subset and whether writes have separate accounting.
- Compare latency and outcome quality too. A cheaper wrong answer is not a useful result.

Toy rates per 1,000 tokens: fresh input 2 credits, cached input 0.5, output 4. Receipt: input 1,000 including 600 cached; output 100. Cost = 0.4×2 + 0.6×0.5 + 0.1×4 = 1.5 credits. These are invented exercise rates.
