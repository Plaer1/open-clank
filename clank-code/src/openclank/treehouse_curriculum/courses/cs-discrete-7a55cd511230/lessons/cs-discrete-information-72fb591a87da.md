# Information and compression

A fair coin has two equally likely outcomes. Learning its result resolves one bit of uncertainty. A coin known always to land heads starts with zero uncertainty. Entropy measures this average uncertainty for a given distribution.

- A fair binary outcome needs one bit to distinguish its two equally likely cases; a certain outcome adds no uncertainty.
- Shannon entropy averages surprise: H=−Σp log₂p. It describes a distribution, not truth or importance.
- Compression exploits structure. A lossless code must let the decoder reconstruct each allowed message uniquely.

**Try:** Compare entropy of a fair bit and a constant bit. Explain why all arbitrary n-bit strings cannot each have a shorter lossless binary encoding.
