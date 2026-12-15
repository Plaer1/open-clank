# Trees and priorities

A tree connects parents to children. In a min-heap, each parent is no larger than its children. For example, a root of 1 can have children 6 and 3. Their left-to-right order need not be sorted.

- A tree has a unique simple path between each pair of vertices when viewed as a connected undirected graph.
- A binary search tree orders keys by subtrees; balanced height supports logarithmic search. A badly skewed tree can have linear height.
- A min-heap keeps each parent no greater than its children. It exposes the minimum, not a fully sorted sequence.

- For this zero-based array, root is index 0. The children of i are at 2i+1 and 2i+2 when present. Parent of i>0 is floor((i−1)/2). Thus the parent-child connections 0→1,2 and 1→3,4 define this five-item tree.

**Try:** Does array [1,4,2,8,5] satisfy min-heap parent order? Can you binary-search it as a sorted array? Explain.
