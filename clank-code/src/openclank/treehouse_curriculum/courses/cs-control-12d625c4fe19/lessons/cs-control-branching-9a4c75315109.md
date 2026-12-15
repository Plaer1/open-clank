# Decisions and errors

A branch lets a program choose what to do next. The choice depends on a yes-or-no question, called a predicate. For a rule that admits ages 18 and up, “is 18 at least 18?” is true, so an 18-year-old qualifies.

In Python, `if age >= 18: label = "adult"` assigns the label when age is at least 18. Using `>` instead would leave out a person aged exactly 18.

A missing age gives you no number to compare. Decide how the program should report an unknown age before applying the cutoff.

**Try:** Write cases for age 17, 18, and missing. State an error or unknown result for missing data.
