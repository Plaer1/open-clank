# Reserve context for the work

Think of the context window as the amount of material the model can use in one request. Instructions, messages and tool results all take space. When a limit covers both input and output, leave space for the answer too.

- Keep the evidence needed for the decision, not every page found. A supported maximum is not a quality guarantee.

For a 10,000-token limit, suppose instructions and tool definitions use 2,000 tokens, selected evidence uses 4,000 and you reserve 1,500 for the reply. That leaves 10,000 − 2,000 − 4,000 − 1,500 = 2,500 tokens for other material.
