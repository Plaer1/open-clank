# Checking neighboring tiles and reachable exits

Optional practice.

Write each cell's allowed tiles in pencil. Whenever a neighbor forces a choice, cross out the tiles that can no longer fit. An empty list means this set of choices cannot work.

Number three cells from 0 to 2. Neighboring tiles must differ. The allowed tiles are {A}, {A,B}, {A} from left to right. Narrow the middle set using each neighbor. Try again with {B} in the last cell.

Now check movement on two maps. On a three-row map, the rows are `S..`, `###`, and `..E`. S is the start, E the exit, # a wall, and a dot an open cell. Move up, down, left, or right. Open the rightmost wall in the middle row.

On a separate 5×5 map, a wall fills column x=2. Start at (0,2) and finish at (4,2). Open a doorway in the wall at (2,2). Follow the available route on each map.

**Self-check:** List the tiles still allowed in each cell for both setups. Trace a path through each opened map. Explain the difference between two tiles fitting together and a player being able to reach the exit.
