# Import work and memories

Open **Settings → Integrations → Import work** for conversations or **Settings → Memery → Import memory** for memory notes. Choose the harness and a file from your computer, then preview the file before confirming the import under your account.

## Conversations

| Harness | File to select |
|---|---|
| GitHub Copilot | The session’s `events.jsonl`. |
| Claude Code | The conversation’s JSONL transcript. |
| Codex | The session’s rollout JSONL. |
| OpenClaw or Pi | A session JSONL file. Separate branches can produce separate chats with shared earlier turns. |
| Hermes | A session export in JSONL, such as `hermes sessions export backup.jsonl`. |
| Letta Code | Exported user and assistant message records in JSON or stream JSON. |
| Empryo | `messages.jsonl`. When the file lacks tab identifiers, messages retain file order. |
| OpenCode or MiMo Code | The session’s JSON export containing its session info, messages and parts. |

For a readable text or Markdown transcript, mark speakers with `User:` and `Assistant:` or the headings `## User` and `## Assistant`. Plain notes belong under Memories.

Imported conversations contain historical user and assistant text. Tool actions, reasoning and system instructions in structured records are excluded. Text quoted inside a user or assistant message remains part of that message. Review the preview for private information. Importing a conversation does not run it or send a turn to a model. Imported chats appear in Chats. Repeating the same import under the same account reuses the existing chat when the harness, imported title and messages match.

A conversation file can be up to 8 MiB, with up to 20,000 input records and 100 conversations. Each chat can contain up to 5,000 messages; each message can be up to 1 MiB. Export smaller sessions if you reach a limit.

## Memories

Select a UTF-8 Markdown or text file containing the notes you want to bring over. For Letta, you can also select a JSON export of memory blocks with `label` and `value`. Empryo also accepts JSON rows from its memories table and includes only current, visible entries. Pi accepts a session JSONL file containing a compaction summary for the final branch. If that branch has later context edits, select a reviewed text note instead. Check the source file before submitting it; the selected note is sent in full. A single batch can process up to 20 sections of 15,000 characters each. Split a longer note across imports.

Memory import uses your configured Memery model to extract suggestions. It requires Memery enabled, permission to manage memory and a working model connection. Open the resulting batch in Memery to review the suggestions before saving them. If no suggestions appeared or extraction failed, check the batch status and model connection before retrying.
