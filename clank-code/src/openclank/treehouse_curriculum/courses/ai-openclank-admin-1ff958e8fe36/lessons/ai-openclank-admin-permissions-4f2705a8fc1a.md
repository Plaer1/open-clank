# Check resource permission and OS confinement

Opening a file requires the right access at more than one level. Check whether Open Clank allows the requested operation on that resource and whether the operating system lets the process reach it.

- App-level grants govern the app operation. The host operating system is the process-confinement boundary; an app permission does not replace it.

**Practice example**

user A has write permission in workspace P and read-only permission in R. Requested destination is R/result.md. The app denies the write. P/result.md is an authorized alternative if appropriate to the task. A plugin's presence does not change either resource grant.

Preserve the output as a draft or choose a permitted destination. Do not weaken a rule merely to make a task pass.
