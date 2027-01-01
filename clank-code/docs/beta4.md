# Open Clank Beta 4.2.1

The application reports version `1.4.21`. Include **Beta 4.2.1**, your platform and your installer filename when reporting an issue.

## New in this release

- Windows 11 x64 installers return. Opening or restoring a native chat now has a 60-second timeout on Windows. Both editions passed a two-turn chat in Edge with a local test provider.
- Choose desktop and mobile window managers independently. The existing layouts are ClankerOS and ClankerMobile.
- Use [Learn](learning.md) in a saved conversation, visit Den in [Clankshop](clankshop.md), or read the handbook in French.

## Work in the orb

Open **Copal → Editor** and choose **Split** to keep two views side by side. Each pane has its own controls. Double-click empty space in the tab strip to open Files. Use the Journal and Wiki graph views to explore their links separately.

## Follow a chat

Open chat status to see context usage, compaction, changes and subagents. Open a worker to read its conversation. Chat status floats over the top right of the workspace.

The server queues follow-up messages. Wait for the queued confirmation before closing the tab. When you return, reopen the conversation to see which turns finished. Choose a model’s reasoning level from its menu when the provider supports it.

## Customize your workspace

Use Buddy’s picker to select a word, adjust the selection handles or drag across a region. Confirm the selection to ask about it. In Appearance, Clanker Starfield supports point, emoji and ASCII heads. Advanced settings can show both interface and background frame rates.

## Choose a download

Companion 0.21 is a separate Android 12+ APK. It uses a release signing key and cannot update an existing debug install in place. Removing a debug install clears its local data and requires pairing again. [Pair a phone](android-companion.md)

Find the Beta 4.2.1 entry on [GitHub Releases](https://github.com/Plaer1/open-clank/releases/tag/v1.4.21-beta.4.2.1). Each installer has a matching `.sha256` file. The smaller edition uses regular emoji. The larger one includes the offline Kitchen artwork.

| Platform | Smaller download | With Kitchen artwork |
| --- | --- | --- |
| Linux x86_64 | `Open-Clank-Beta-4.2.1-linux-x86_64-no-emoji.AppImage` | `Open-Clank-Beta-4.2.1-linux-x86_64-with-emoji.AppImage` |
| Windows 11 x64 | `Open-Clank-Beta-4.2.1-windows-x64-no-emoji-Setup.exe` | `Open-Clank-Beta-4.2.1-windows-x64-with-emoji-Setup.exe` |
| Apple Silicon | `Open-Clank-Beta-4.2.1-macos-arm64-no-emoji-Setup.dmg` | `Open-Clank-Beta-4.2.1-macos-arm64-with-emoji-Setup.dmg` |

[Setup](setup.md) · [Upgrading](upgrading.md) · [Backup and restore](backup-restore.md) · [Known limits](known-limits.md) · [Minimal on Linux](minimal.md)

## Maintenance credits

Thanks to [@quackadoodlegpt](https://github.com/quackadoodlegpt) for the Beta 4.20 bug reports, reproductions and fixes across search, contacts, calendar, chat, compaction and startup, including the work to make CSV imports and exports round-trip correctly.

## Companion 0.21

Thanks to [@quackadoodlegpt](https://github.com/quackadoodlegpt) for the typed assistant and Android controls in [PR #18](https://github.com/Plaer1/open-clank/pull/18). This Companion build adds shortcuts for Internet and system volume and lets you review special access after setup. See [Android Companion](android-companion.md).
