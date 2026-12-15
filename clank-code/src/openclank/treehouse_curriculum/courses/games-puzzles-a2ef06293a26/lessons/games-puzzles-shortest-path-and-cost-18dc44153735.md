# Counting moves in a shortest puzzle solution

Count what the rules call one move before comparing solutions. If each move shifts one piece one square, sliding three squares costs three moves. A rule that counts the entire slide as one move asks a different question.

- Exercise input: a 3×3 board; A is a horizontal 2×1 block at (0,0), B a 1×1 block at (2,1), origin upper left. Goal: A at (1,2). One move shifts one named piece one cell orthogonally, without rotation, overlap or leaving the board. The [text board and legal-move example](#treehouse-unit=games%3Apuzzles%3Aklotski-state-and-moves) are always available.
- Treat each valid configuration as a node and each legal one-cell move as a cost-1 edge. General BFS and queues live in Programming.
- For the miniature, moving A down, down, right reaches the goal while B stays fixed. A must change its anchor by two rows and one column, giving a three-move lower bound under this rule.
- If an unobstructed multi-cell slide costs one move instead, the same route uses two moves. “Shortest” is meaningless without the move rule and cost.
- Keep piece identities explicit. Merging interchangeable pieces is valid only when the puzzle's rules and goal treat them as equivalent.

**Self-check:** Show the board after each move in the sequence down, down, right. Why can no shorter sequence reach the goal if one square costs one move? What changes if an entire slide counts as one move?
