# Measuring delay and missing messages

Write the send time and arrival time beside each message. Subtract to find how long that message spent traveling. Even when messages leave at regular intervals, their gaps on arrival can vary.

- Capacity limits how much data fits per second. Delay is travel time; delay variation changes spacing. Loss means a delivery never occurs. A fast connection can still have a long path.
- Synthetic clocks are synchronized. Packets 0–3, each 100 bytes, leave at 0, 50, 100, 150 ms. Observation ends at 350 ms.

| Trace | Arrivals for IDs 0,1,2,3 (ms) |
|---|---|
| A | 100,150,200,250 |
| B | 100,180,205,310 |
| C | 100,150,not delivered,250 |

- In this example we know packet 2 in C was dropped. In a live match, a packet you have not yet seen might still arrive.
- Another request leaves at 10 ms; its reply returns at 210 ms.

**Self-check:** Describe the arrival pattern in A, B, and C. For B, find each packet’s delay and subtract the smallest delay from the largest. Find the payload bytes sent per second at 20 updates per second and the time for the separate request and reply (round-trip time, or RTT). When would half the RTT be a good estimate of one-way delay?
