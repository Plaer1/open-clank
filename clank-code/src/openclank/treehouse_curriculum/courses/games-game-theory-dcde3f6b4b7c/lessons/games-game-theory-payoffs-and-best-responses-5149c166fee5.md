# Reading a payoff table

Choose a row for the first player's move and a column for the second player's move. Where they meet, the first number belongs to the row player and the second to the column player. Start with the upper-right cell and name who earns 5.

Game theory describes decisions where one player's result depends on another's choice. The numbers below describe what each player prefers in this example.

| | Cooperate | Defect |
|---|---|---|
| Cooperate | 3,3 | 0,5 |
| Defect | 5,0 | 1,1 |

Hold the other player's move fixed and compare your own scores. Your highest-scoring choice against that move is a best response. A choice that earns more than every alternative for every opposing move is strictly dominant.

Now find a cell where neither player can improve their own score by switching alone. That pair of choices is a Nash equilibrium. Add the two scores to see how the pair did together.

**Self-check:** For each choice the other player might make, mark which move earns you the most. Do this for both players. Find the equilibrium and compare the two players' combined score there with their combined score if both cooperate.
