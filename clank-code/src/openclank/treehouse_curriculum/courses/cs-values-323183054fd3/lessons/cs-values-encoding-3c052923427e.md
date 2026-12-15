# Text, code points, bytes

A Unicode code point identifies a character such as é. An encoding specifies how to represent it in bytes. The single code point é uses two bytes in UTF-8, while the single code point e uses one.

A visible character can also be made from more than one code point. The letter é can be represented as U+00E9 or as an e followed by a combining acute accent. They may look alike on screen, but the second form has two code points. By comparison, A is U+0041 and takes one byte in UTF-8.

Files and network messages carry bytes. The reader needs to know the encoding to recover the text. Using a different encoding can change the decoded text or cause an error.

**Try:** Explain why a 10-byte limit is not a 10-character limit. Give one example with different byte and code-point counts.
