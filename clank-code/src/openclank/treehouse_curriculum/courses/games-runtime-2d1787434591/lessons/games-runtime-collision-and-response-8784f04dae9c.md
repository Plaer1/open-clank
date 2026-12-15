# Detecting contact and responding to it

First decide whether two shapes touch. Then decide what the game should do about it. Touching a coin can increase the score and remove the coin. Touching a wall can stop movement while leaving the wall in place.

- A collider describes a test shape. A trigger reports overlap; a solid-body solver can also compute response. A visible sprite alone does neither.
- For circles with radii 2 and 3, centers 4 units apart overlap because 4 < 2+3. Decide separately whether touching at 5 counts.
- First, quickly rule out objects too far apart to touch. This is the broad phase. In the narrow phase, test the shapes of the remaining pairs more carefully.
- A fast object can be on one side of a thin wall at one update and on the other side at the next. Shorter steps, tests along the traveled path, or the engine's continuous collision mode can help. Try the approach with your actual movement speeds and wall sizes.

**Self-check:** Check whether the two shapes touch when the distance between their centers is 4, 5, or 6. Count touching edges as contact. Then describe what should happen on contact with a collectible and on contact with a wall.
