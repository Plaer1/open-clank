# Delivery rules for different game messages

A late position update may be useless once a newer one has arrived. A late inventory purchase still matters. Decide what should happen for each kind of message if it arrives late, twice, or out of order.

- A command, snapshot and chat message have different lifetimes. A newer position can replace an old one; a purchase needs a unique transaction identity and a definite result.
- TCP delivers bytes in order. With UDP the game decides how to handle missing or out-of-order messages. QUIC provides reliable streams and can also send messages without guaranteed delivery through its DATAGRAM extension.
- Count game steps (tick rate) separately from messages sent per second. A game can take 60 steps each second and send fewer than 60 snapshots. Measure data per second, travel time, variation in arrival times, and missing messages separately.
- Both ends need an agreed message format and version. The schema says what each field means. The encoding says which bytes carry it. Rounding a position to the nearest centimeter (quantization) gives up precision. Compression saves space by taking advantage of repetition. Sending only a change (a delta) works if both ends know the starting value.

**Self-check:** A game sends 20 updates per second with 100 bytes of game data per update. How many bytes of game data does it send each second, before network overhead? For a position, a chat message, and an inventory purchase, say whether each must arrive and when an old message should be discarded.
