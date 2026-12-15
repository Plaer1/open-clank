# What the harness supplies

Ask a chat assistant to read a note. The language model can suggest opening the file. The surrounding program, called the harness, finds the available tools, checks whether the read is allowed, and gives the result to the model. The model can then use the note in its answer. The harness also stores the conversation state and decides whether another step is needed.

- Changing tool access or instructions can change the system's behavior without changing the model.

Trace: request → model proposes a file read → harness checks scope → tool returns bytes → model explains them.
