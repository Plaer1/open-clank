# Checking for a route across a generated map

Imagine placing floor tiles that fit all their neighbors, then finding a wall across the hall. Check the finished map by starting at the entrance and marking every square you can actually reach under the movement rules.

- WFC-style generation propagates local compatibility: choosing one tile narrows neighbors' possibilities. Contradictions require a defined restart/backtracking policy.
- A grid can satisfy every local tile rule yet isolate the exit. Flood-fill or graph search tests reachability under actual movement rules.
- Add keys, one-way doors or jump limits to the state model when they affect traversal. Geometry alone may not describe what the player can do.
- Use a bounded attempt count and a known valid fallback. An exhausted search budget means “not found within this bound,” not “impossible.”

**Self-check:** The three map rows are `S..`, `###`, and `..E`. Can you get from S to E by moving up, down, left, or right? Change one cell to open a route. Why would two open cells that touch only at their corners be insufficient?
