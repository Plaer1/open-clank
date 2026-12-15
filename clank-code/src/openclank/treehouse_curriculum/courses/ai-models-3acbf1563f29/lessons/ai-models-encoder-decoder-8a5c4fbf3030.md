# Represent input or generate output

An encoder can read a sentence and produce numbers that represent it for a later task, such as classifying its topic. A decoder can generate a reply one piece at a time. Some systems combine both jobs.

- An encoder produces contextual representations of supplied input. BERT is an encoder-oriented example.
- An autoregressive decoder generates successive tokens from the available prefix.
- An encoder–decoder system represents an input and conditions output generation on that representation.

A document classifier needs a label; a translator needs a new sequence. Either task can have several valid implementations, so the task alone does not uniquely identify an architecture.
