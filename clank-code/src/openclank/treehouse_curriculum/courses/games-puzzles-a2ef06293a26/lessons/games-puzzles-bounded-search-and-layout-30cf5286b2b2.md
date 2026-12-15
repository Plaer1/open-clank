# Searching puzzle positions and drawing their connections

Think of each legal board position as a dot. Draw a line between two dots if one legal move joins them. You can move the dots around on the page without changing the number of moves the puzzle takes.

Use a 3×3 board with the origin at the upper left. A is a horizontal 2×1 block starting at (0,0). B occupies one cell at (2,1). The goal is for A's upper-left corner to reach (1,2). Each move shifts one piece one cell up, down, left, or right. Keep every piece on the board, with no rotation or overlap. See the [text board and legal-move example](#treehouse-unit=games%3Apuzzles%3Aklotski-state-and-moves).

A has six possible positions. Once A is placed, seven cells remain for B. That makes 42 possible boards before you check which ones a player can reach. Record each as (Ax,Ay,Bx,By). Skip a board you have already visited. For each new one, record the board you came from so you can retrace the route.

Limit the search to 256 distinct states. This limit is larger than the 42 possible boards here. To see how an incomplete search behaves, imagine stopping after just two states. Stopping early leaves open whether there is a path.

A drawing can place connected dots near each other. Count the moves along the connections. For players who use text or a keyboard, provide a text board, controls for legal moves, state identifiers, the path taken, a reset, and a message explaining when the search reached its limit.

**Self-check:** What should the explorer display when it finds the goal, when it has checked every reachable board without finding the goal, and when it has checked only as many boards as its limit allows? Explain why zooming the drawing cannot change the fewest moves needed.
