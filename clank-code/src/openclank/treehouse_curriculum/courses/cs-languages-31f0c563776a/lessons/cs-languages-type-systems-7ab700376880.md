# Types and checking time

A type describes the kind of value a program uses. A type checker may reject adding text to an integer. An integer calculation can still produce an incorrect integer, so testing also needs an expected result.

- Static checking rejects selected programs before execution; dynamic checks inspect values during execution. Implementations may use both.
- Type inference discovers types without requiring every annotation. It does not mean checks are dynamic.
- A function returning an integer can still return the wrong integer; types express only the properties their system models.

**Try:** Classify a rejected integer-plus-text operation and a wrong but integer result from double(3). What extra evidence does the second need?
