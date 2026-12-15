# Game updates and display frames

The game can update a position and draw a picture on different schedules. If a piece moves two squares each game step, showing an extra picture between steps should not move it another two squares.

- A simulation step updates game state; a rendered frame displays a view of it. They need not happen at the same rate.
- At velocity 6 units/second and a fixed step of 0.1 seconds, each step advances 0.6 units. Ten steps advance 6 units.
- A fixed step simplifies repeatable update logic, but does not alone guarantee deterministic physics across machines.
- To smooth movement, draw an in-between position between two game steps. Keep using the actual step positions when deciding whether two objects collided.

**Self-check:** Start at x=2 and show the position after each of three game steps. If the game draws twice as many pictures during that time, why should the distance traveled stay the same?
