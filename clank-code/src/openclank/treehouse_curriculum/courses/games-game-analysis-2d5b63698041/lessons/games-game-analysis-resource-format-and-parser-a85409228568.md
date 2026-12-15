# Reading the bytes in a toy save file

A saved game stores numbers as bytes. A parser reads those bytes in an agreed order. If the file says a room number follows but ends before that byte, the reader needs to stop before using it.

- Each save is exactly six bytes. Starting at position 0, the first two bytes spell `GQ` in ASCII. Byte 2 must hold version 1. Bytes 3 and 4 hold an unsigned coin count. In little-endian order, the first of these is worth its value, and the second is worth 256 times its value. Byte 5 holds the room number.
- Sample hex `47 51 01 02 01 03` means coins=258, room=3. This is a declared teaching format, not an inferred real-game format.
- Before using the save, the reader checks its length, the identifying letters (the “magic” bytes), the version, and the allowed values. Try a complete valid save, a shortened save, an unfamiliar version, and an invalid room.
- Archive extraction, editor reconstruction and runtime code analysis answer different questions. Recovering a texture does not recover its material graph, source license or gameplay behavior.

**Self-check:** Read this six-byte save: `47 51 01 05 00 02`. Give its version, coin count, and room. Make two invalid saves and name the check that should reject each. Valid room numbers run from 0 through 3.
