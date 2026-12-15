Start by choosing the item you need to recover. Then inspect which backup or history actually includes it.

- Portable account export, installation snapshot, document History/Lore and TreeHouse definitions cover different data. Inspect the actual inventory and recovery destination before a real restore.

**Fictional inventory:** portable account export A includes curated memories, presets, skills, settings/features/preferences and achievement ledger, with documented sanitization. It excludes raw conversation turns, pending/rejected memory candidates, quarantine and graph overlays. Its import merges supported account data; it is not a whole-installation replacement.

Installation helper snapshot B covers the repository data directory and its captured SQLite files. The configured native root N, an external database X, History root H, Lore L and files in external location F sit outside that directory and are not automatically included. A database and its corresponding encryption key must be recovered together. TreeHouse database data is covered only if actually inside the captured tree. A Copal vault needs its complete metadata/files/media, not just a database name. Browser storage, OS credential stores and arbitrary logs are not guaranteed contents. Per-SQLite coherence is not a transaction across every database; stop relevant writers and inventory locations before a real complete snapshot.

History H contains D's saved blue/green revisions; Lore L contains the separately preserved red preimage. TreeHouse package T contains course definitions and declared included media, not all account answers or linked private file F. Role learner lacks admin backup/import controls.

**Try on paper:** choose an artifact for D's red preimage, a curated preference, course definitions, and external file F. **Check:** L, A, T, and none of these inventories respectively. A merged import cannot promise old raw chats, and the unavailable admin role cannot be bypassed. Use [the maintained guide](https://github.com/Plaer1/open-clank/blob/main/clank-code/docs/backup-restore.md) and Settings → Help → Recovery; no destructive restore is required.
