# Pay for occasional expensive work

A queue serves the oldest arrival. A stack gives back its newest item first. If A arrives before B, moving B and then A from one stack onto another puts A on top, ready to leave first.

Call the input stack I and the output stack O. To enqueue an item, push it onto I. To dequeue, pop from O. If O is empty, first move every item from I to O. This transfer reverses their order exactly once.

A transfer of n items costs work proportional to n, written O(n). Over a sequence starting with an empty queue, each item is pushed and popped at most once on each stack. That bounds the total work for m operations by O(m). Dividing that bound by m gives constant amortized work per operation, even for a deliberately chosen sequence.

**Try:** Trace enqueue A,B,C; dequeue twice. Count how many times A changes stacks and explain the sequence bound.
