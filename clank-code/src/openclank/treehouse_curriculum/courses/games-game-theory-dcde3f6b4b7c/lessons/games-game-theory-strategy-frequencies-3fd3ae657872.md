# How a strategy’s popularity changes its payoff

Optional practice.

Here p is the share of players using A. If A is rare, an A player seldom meets a partner that earns it points. For each update, multiply each group's share by its average points, then divide A's result by the two groups' combined result.

Each encounter pairs two players. Two A players earn 3 each, two B players earn 2 each, and a mixed pair earns zero. The share using B is 1−p. So the average points per A player are fA=3p, and the average per B player are fB=2(1−p).

In this model the next generation's share using A is p_next=(p×fA)/(p×fA+(1−p)×fB), provided the denominator is positive. For a second update, use the share you just calculated as the new p.

**Self-check:** Start with half the players using A and calculate its share after two updates. Start again at 1/10 and calculate one update, then do the same at 2/5. Why can A lose players when rare even though two A players earn more together?
