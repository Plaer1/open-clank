# Different ways to express work

A programming paradigm is a way of organizing a computation. For [2, −1, 3], a running total of positives goes from 0 to 2 to 2 to 5. Filtering positives first makes [2, 3], which also sums to 5.

Updating the running total step by step is imperative programming. Passing the values through filter and then sum is a functional style, where the result of one operation becomes the input to the next.

An object can keep a total and offer a method for updating it. A declarative query can request the total of positive values and leave the choice of steps to the system running the query. A language may support several of these styles. Actual performance depends on the program and its implementation.

**Try:** Describe 'sum positive numbers' as a loop and as filter-then-sum. State where intermediate state is visible.
