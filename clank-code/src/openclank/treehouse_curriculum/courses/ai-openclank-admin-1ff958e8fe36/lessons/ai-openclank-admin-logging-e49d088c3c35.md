# State what the log actually captured

A log entry can tell you what the application recorded at a given time. If logging stopped at noon, an empty search for a 12:05 event leaves the outcome unknown. Note the capture period and any fields the log hides.

- Logs have time, scope and redaction boundaries. Missing data can mean capture ended before an event, not that the event failed.

**Practice example**

request q1 starts at 09:00. Log capture ends 09:01 with no result entry. Independent same-resource readback at 09:02 shows the requested green revision. A shareable diagnostic excerpt retains q1, timestamps and redacted error/status fields, but removes credentials and private content.

Use the readback for the later resource state; do not invent a log entry that was never captured.
