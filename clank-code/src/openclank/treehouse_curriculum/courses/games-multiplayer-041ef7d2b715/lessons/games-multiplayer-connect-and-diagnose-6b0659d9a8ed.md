# Troubleshooting multiplayer connections and movement

First ask whether the players can join each other at all. Then ask what happens after they join. A successful connection followed by jumpy movement gives you a different starting point from a connection that never opens.

- DNS locates named services; ports and transports distinguish endpoints. General protocol details live in Programming.
- STUN helps discover addressing, TURN relays traffic and ICE checks candidate paths. Discovery alone does not guarantee a usable peer connection.
- Matchmaking finds other players who can play together. The lobby keeps the group together while they wait. Placement chooses a machine and region, then the game server runs the match. A nearby region can still be full.
- A game may send account requests over HTTP and keep a WebSocket connection open for messages. Voice needs sound delivered in time to follow a conversation. A single game can use different protocols for these jobs.
- Check whether the service name resolves to an address, the connection opens, the account signs in, both ends speak compatible protocol versions, and the player joins the session. After joining, measure delay, loss, and how much arrival times vary under load. A secure connection still needs game rules that check requested actions.

**Self-check:** Players can join the match, but their characters jump unexpectedly when packets are lost. Name two things to measure and one change that would be a poor first step. How would this differ from a player behind network address translation (NAT) whom other players cannot reach at all?
