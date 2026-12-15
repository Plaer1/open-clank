# Adjusting difficulty from player attempts

A game might widen a timing window after several misses. It can count the misses, but cannot tell from that count alone whether the player is struggling, experimenting, or simply away from the controls.

- A game can watch the number of misses, time taken, or damage received. Each gives an incomplete picture of skill.
- Separate state, observation, decision and action. If a learner pauses to read, elapsed time may rise while their skill is unchanged.
- Update gently and test delayed responses. Changing difficulty every instant can make the system chase its own effects.
- Ask how much work the system does for each result, whether it helps the player, and how well it handles unexpected events. A system using all its capacity may have trouble recovering from a sudden change.

**Self-check:** Design a timing assist that waits for three attempts before adjusting. Give an example of three attempts that could mislead it. Set a limit on the adjustment and explain how a player can override it.
