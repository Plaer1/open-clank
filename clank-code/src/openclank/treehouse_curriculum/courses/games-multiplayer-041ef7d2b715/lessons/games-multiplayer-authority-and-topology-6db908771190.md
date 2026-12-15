# Deciding which computer settles a move

Imagine both players try to pick up the same coin. Their screens may show the pickup at different times. The game needs a rule for whose record decides who owns it. That decision is called authority.

- Topology describes connections: dedicated server, player-hosted listen server or peers. Authority describes whose decision is accepted; it is not the same question.
- Clients can send intent: “move right at tick 12.” The authority checks turn, speed, resources and current state before applying it.
- Ownership names who controls an entity; it need not give that client permission to set its health.
- Cooperative, competitive, asynchronous and persistent games need different timing and trust choices. Pick those requirements before a transport.

**Self-check:** Draw or list the connections in a two-player game. Identify which computer decides a player's position and which decides what is in their inventory. Give a rule the game could use to turn down one impossible action.
