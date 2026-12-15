# Correcting a predicted position

To make a button feel responsive, your game can show your move before the server confirms it. Keep each move's number. If the server corrects your position, start at its confirmed position and apply only the moves it has yet to count.

- Predict local input immediately for responsive control. Keep numbered inputs until the authority acknowledges them.
- Correction says “state x=4 after input 10.” Restore that state, discard acknowledged inputs and replay later inputs once.
- Example pending inputs 11:+2, 12:−1 yield x=5. Replaying input 10 again would double-count it.
- Ease the picture from the old position toward the corrected one if a sudden jump looks distracting. Use the corrected position immediately for gameplay checks.

**Self-check:** The server confirms x=7 after input 20. Starting there, apply input 21 (−2), input 22 (+3), and input 23 (+1). Where do you end up? Which inputs should remain in the queue, and why?
