# Compare a description with the pixels

For a question about a photo, confirm the model received the intended image. Compare the answer with visible features and distinguish what the picture shows from what a viewer might infer. A model that can describe an image may still lack the ability to create one.

**Offline input:** a 16 × 16 image, every pixel opaque blue; alt text Solid blue square. Route V1 accepts image+text and returns text, available. Route V2 is unavailable. V1's supplied reply says `A red triangle`.

The reply contradicts the supplied pixels. Preserve the input identity and inspect or correct the result; do not turn an unsupported description into source truth.

Before retrying, check the actual attachment receipt and whether the chosen route received the pixels. A plausible caption alone cannot establish image inspection.
