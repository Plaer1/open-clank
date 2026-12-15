# What no general algorithm can decide

An algorithm decides a question when it always finishes with the correct yes-or-no answer. A program that counts down from 3 to 0 clearly stops. Predicting termination for every possible program and input is a stronger claim.

A Turing machine is a mathematical model with a fixed set of control rules and a tape that can grow as needed. The tape lets us ask what a computation could do without choosing a physical memory limit.

Imagine a program H(P,x) that always answers whether program P stops on input x. Build another program D(P) that asks H(P,P) for a prediction. If H predicts a stop, D runs forever. If H predicts an endless run, D stops.

Now give D its own description as input. Either prediction makes D do the opposite. The contradiction rules out a predictor that always answers correctly for every program and input.

**Try:** Explain both cases of D(D), then say why this does not prevent deciding a particular simple loop.
