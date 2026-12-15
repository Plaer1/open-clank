# Cache computation, not knowledge

When a model writes a second word, it still needs information about the words it has already processed. A key/value (KV) cache keeps intermediate numbers for that text so the model can reuse earlier calculations. Some serving systems also reuse work across requests with the same beginning.

- A KV cache reuses attention states from an already-processed prefix during generation.
- Prompt caching can reuse processing across requests with eligible matching context. Provider rules determine matching, retention and accounting.
- A cache hit neither trains the model nor removes the material from context. Application memory decides what to supply again; caching may reduce repeated work.

Saving a preference is memory. Reusing processing for an unchanged supplied prefix is caching.
