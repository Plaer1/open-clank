# Replaying a round after a late input

A tick is one step of the game clock. When a late input disagrees with a guess, restore the saved state before that tick and run the steps again. A hit sound already heard during the first run needs separate handling.

- Lockstep waits for the inputs needed for a tick. Rollback predicts missing input, then restores and re-simulates when a prediction differs.
- Replaying requires the relevant saved state: positions, timers, random-generator state and other simulation inputs. Fixed steps alone do not guarantee matching results.
- When judging a shot, the server can look back at an earlier moment. Choosing whose view to use affects fairness. This is a separate decision from rerunning a player's own moves after receiving a correction.
- Presentation needs event handling too: re-simulating a tick should not play the same sound or award the same external purchase again.

**Self-check:** Start at x=0 and predict a move of +1 at each of three ticks. You learn that the actual second move was −1. Go back to the position after tick 1 and work forward through tick 3 again. Name one fact you need to restore and one effect you must avoid triggering twice.
