# Cooperation across repeated rounds

Optional practice.

C means cooperate and D means defect. If both cooperate, each earns 3 this round. To compare a quick gain with future losses, multiply next round's points by δ, the round after by δ squared, and so on. A larger δ gives future rounds more weight.

Each round, both players choose at the same time. Two players who cooperate earn 3 each. If one defects, that player earns 5 and the other earns 0. If both defect they earn 1 each. There is no known final round, and each player sees the other's choices accurately.

Suppose both follow the same rule: cooperate until someone defects, then defect every round afterward. Keeping the agreement pays 3 now and 3 in every later round, worth 3/(1−δ) today. Breaking it once pays 5 now and then 1 per round, worth 5+δ/(1−δ). Substitute each value of δ into both totals before deciding.

**Self-check:** Compare the two totals when δ is 1/4, 1/2, and 3/4. What changes if players sometimes misread each other's moves, or if they know which round is the last?
