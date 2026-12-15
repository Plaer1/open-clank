# Tracking coins over several turns

Write your coin balance at the start of a turn. Add what you earn and subtract what you spend. If the shop price depends on your starting balance, keep that old number nearby until the calculation is finished.

- The coins you have are a stock. Earning and spending are flows into and out of that stock. The next balance equals the old balance plus earnings minus spending.
- Starting at 10, earning 3 and spending 2 per turn gives 11,12,13 after three turns. Constant positive net flow keeps accumulating in this toy model.
- Reinforcing feedback makes a change grow: more coins buy equipment that earns still more coins. Balancing feedback pushes back: a larger inventory might increase a fee that removes coins. Game designers call a way of taking resources out a sink.
- If the shop adjusts its fee a turn late, the player's balance may already have changed again. Trace several turns before deciding whether the rule settles down.

**Self-check:** Start with 10 coins and trace three turns. Each turn earns 3 coins and spends the starting balance divided by 4, rounded down. Record each new balance. Name one factor a real game's economy might also need.
