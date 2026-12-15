# Measure growth and assumptions

An algorithm is a sequence of steps for solving a problem. To measure its growth, keep the steps the same and increase the input size. Visiting every pair from two lists of length 3 takes 3 × 3 = 9 visits.

- Choose input size n and count relevant work. A scan touches at most n items; a nested all-pairs loop touches n² pairs.
- O is an eventual upper bound, Ω a lower bound, Θ both. Specify worst, best, expected, or amortized case separately.
- Time and space differ. Constant factors, allocation, and cache behavior still matter for real inputs.

**Try:** For a loop that visits every ordered pair of n items, state time growth. If it stores only one running total, state extra-space growth.
