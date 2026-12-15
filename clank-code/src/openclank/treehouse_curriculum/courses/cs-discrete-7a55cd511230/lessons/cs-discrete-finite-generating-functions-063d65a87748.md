# Count with polynomial coefficients

Use a power of z as a label for a total. If each of two slots contributes 0 or 1, multiplying (1 + z)(1 + z) gives 1 + 2z + z². The coefficient 2 counts the pairs (0,1) and (1,0) totaling 1.

- A slot allowing counts0 or1 contributes `1+z`; the exponent records the count chosen.
- Multiply one factor per distinguished slot. Products combine choices; adding coefficients counts ways with the same total.
- Three slots each allow0 or1, so use `(1+z)^3`. This is a finite polynomial: no convergence question is needed.

**Try:** Expand it and explain the coefficient of z² by listing triples. Change only the last slot's options to {0,2}; write and expand the new product, then list its total-two triples.
