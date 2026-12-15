# Joining a party and playing a match

Joining a friend and playing a match involve several jobs. The party keeps the friends together, matchmaking picks opponents, and a game server runs the match. A download can finish successfully while a later job still fails.

- A client downloads a 120 MB patch, authenticates, joins party P, queues, receives a match and region, plays a 10-minute authoritative match, stores its result, then releases capacity.
- A content delivery network (CDN) distributes files. The account service checks identity. A lobby holds the party, a matchmaker groups players, and a placement service allocates a server. The game server runs the match. A results service saves the outcome, then the allocator frees the server.

| Player | Region R1 latency | Region R2 latency |
|---|---:|---:|
| P1 | 40 ms | 120 ms |
| P2 | 50 ms | 110 ms |
| P3 | 190 ms | 40 ms |

- Every matched player must have latency ≤100 ms. Party {P1,P2} must stay together.
- A match hosted by a player may end if that player leaves. Dedicated servers need someone to run and maintain enough machines. Community servers also need decisions about versions and moderation.

**Self-check:** For each step from patch download through releasing the server, name the service that does the work. Choose a region for the party and decide whether all three players can join under the latency rule. For either a trusted co-op game or a competitive game, pick a hosting arrangement and explain one drawback.
