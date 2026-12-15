# Vertices, edges, representations

A graph represents things and their connections. Drawing A → B means a connection goes from A to B. In a prerequisite graph, this can mean that a learner must finish A before starting B.

- A graph has vertices and edges. Directed edges have an orientation; weights add costs, not direction.
- Adjacency lists store neighbors; matrices store each possible vertex pair. Sparse graphs often favor lists.
- A DAG has no directed cycle. A topological order places each prerequisite before its dependent.

**Try:** For A→B, A→C, B→D, C→D, list neighbors and a topological order. Add one edge that makes a cycle.
