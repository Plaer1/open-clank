# Choose operations before storage

An interface says which operations callers can use and what they do. A waiting line needs an operation to add an arrival and one to serve the oldest arrival. Several storage designs can provide those operations.

The set of operations and their promised behavior is an abstract data type. Its representation is the storage used to carry out those operations. A set supports membership checks and keeps each member only once. A sequence preserves order and permits repeated entries.

Think about the work that will happen most often. If you repeatedly need the item with the smallest priority, a priority queue directly provides that operation.

**Try:** For a waiting line and a unique-username collection, choose an interface and explain one necessary operation.
