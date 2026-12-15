# Tokens are encoded units

Models receive text as numbered pieces called tokens. One token might represent a word, part of a word, or punctuation. To count a message accurately you need the tokenizer used by that particular model.

- Word counts and character counts are not reliable token limits. Images/audio can have their own accounting.
- Input, output and cached-input counters answer different questions. Missing counters mean unknown, not zero.

Synthetic receipt: input 800, output 120, cached input 500 included in input. Fresh input is 300; total input remains 800.
