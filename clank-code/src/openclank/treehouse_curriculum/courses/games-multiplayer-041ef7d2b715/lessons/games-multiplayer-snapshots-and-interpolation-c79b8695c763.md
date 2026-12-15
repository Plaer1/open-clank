# Drawing movement between position updates

A snapshot records where something was at a particular time. With two snapshots you can draw an in-between position. Halfway through the time between positions 2 and 6, straight-line movement puts the object at 4.

- Remote snapshots describe an earlier authoritative state. Buffering lets the renderer interpolate between known samples despite uneven arrival times.
- Samples (time=100 ms,x=2) and (time=200 ms,x=6) give x=4 at 150 ms under linear interpolation.
- Extrapolation guesses beyond the newest sample; a sudden turn can make that guess wrong. Buffering trades additional display delay for fewer gaps.
- Send an object to a player when it matters to them (relevancy). If an object has stopped changing, the server may pause its updates (dormancy). Decide what update to send when the object returns to view or changes again.

**Self-check:** Calculate the position shown at 125 ms. If the 200 ms position never arrives, describe what the renderer could show and what you give up by choosing that approach.
