# Three ways to learn generation

Different image generators learn different tasks. One learns to produce samples that a second network struggles to distinguish from examples. Another learns how to remove noise. Look for the training task as you compare the families below.

- A GAN trains a generator against a discriminator that distinguishes generated from training samples.
- A VAE learns a probabilistic latent representation together with a decoder, supporting reconstruction and sampling.
- A diffusion model learns denoising behavior used to produce samples from noise.

These approaches can generate similar kinds of output while using different training mechanisms. “Creates pictures” does not identify which one a product uses.
