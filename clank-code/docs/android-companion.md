# Android Companion

Install [Open Clank Companion](https://github.com/Plaer1/open-clank/releases/latest) on Android 12 or later. Pairing connects one phone to one account. It does not sign you in to the browser.

## Pair your phone

1. Sign in at https://openclank.dev or an HTTPS subdomain. Open **Settings → Devices → Pair a device**.
2. On the phone, tap **Scan pairing code** or enter the site and code manually. Tap **Review connection**.
3. Check the site, account and six digits. If they match, tap **Confirm on phone**, then **Confirm pairing** on the computer within two minutes. If the code expires, start again.
4. Enable only the actions you want on the phone. In a saved chat, open **+ → Choose a device → Use device**. After changing permissions, refresh and select the phone again.

## After an update

Open Companion again. If you used **Float Buddy** or **Allow while locked**, tap those buttons to restart them. **Hide Buddy** and **Stop background access** mean they’re already running.

If the assistant gesture does nothing, open **Assistant and device tools** and tap the default assistant setting. If Companion is already selected, choose **None**, then select **Open Clank Companion** again. Try the gesture before changing other permissions.

## Alarms and files

Open **My alarms** and allow notifications and exact alarms. Choose **Add alarm**, set the time and name, then choose repeat days or leave all days blank for a single reminder. Tap a saved alarm to edit, enable, disable or delete it. Editing a disabled alarm leaves it off. Enable **Manage Companion alarms** only if the paired account should manage these alarms too. These alarms are separate from Clock and survive disconnection.

Use **Share phone storage** or **Share via Android folder picker** to select a folder. Browse it in **Files → Locations → Phone files**. Enable **Allow new files in shared folder** for uploads. Use **Stop sharing folder** to withdraw access.

## Ask Buddy

Tap floating Buddy or hold your Android assistant shortcut, then choose **New chat**. Your browser opens a blank chat on the paired instance. It uses the account signed in there. Sign in if prompted. This shortcut sends no screen content or selected text.

Sign in to the paired site in your phone browser first. Tap **Float Buddy**, allow display over other apps, then tap Buddy and choose **Explain this**. Enable **Buddy screenshot** in Android Accessibility when prompted, or share a screenshot to **Explain this**. Drag and resize the box, then tap **Explain area**. Only the crop goes to the host for local text recognition.

For selected text, choose **Explain this** from the selection or Share menu, then **Explain text**. Review the text in the browser before starting a chat. If the link expires or asks you to sign in, sign in first and repeat the selection.

## Share the screen

For live viewing, tap **Share screen** on the unlocked phone and approve Android’s prompt. Open **Settings → Devices → View screen**. Stop from the notification or tap **Stop sharing**. Sharing ends after ten minutes. Protected windows may appear blank.

## Phone tools

Open **Linux and phone tools** to see what is available. Under **Phone permissions**, enable battery status, diagnostics, timers or settings panels individually. Opening Termux or Linux Terminal requires the corresponding app or environment on the phone.

**On any phone**, pick a check and tap **Run as app**. Check disk space, memory, uptime, kernel version, identity, CPU count, page size or free inodes. Companion uses an accessible BusyBox when available and falls back to Android Toybox. Only disk space, memory and uptime can be requested by a paired host with diagnostics enabled.

**On a rooted phone**, Companion shows two extra controls when it finds `su`.

- **Review root check** runs the selected check with elevated privileges after you review the command and tap **Run once**.
- **Root reports** adds battery and thermal reports, a list of Magisk BusyBox tools and a storage report using Magisk BusyBox. The last two require Magisk’s bundled binary.

Elevated results stay on the phone. Pairing grants no root shell or access to private system folders. If you see **Superuser did not start the check**, review Companion’s entry in your root manager before retrying. The command never ran. If you see **Report failed**, check the command and error shown below it.

**Termux and Android Terminal** work independently of phone root. Root inside the Linux VM applies only inside that VM.

Use **Android Terminal commands** for the Linux VM or **Termux commands** for Termux. Choose **Find tools**, **System report**, **List sessions** or **Start or resume clank**. Review the command, tap **Copy and open**, then paste it in the terminal. Install tmux in that environment first. To detach, press Ctrl+B then D. Shutting down the VM ends its sessions.

## Background access and disconnection

Keep Companion open or tap **Allow while locked** for alarms, status and shared files. Android may delay requests during sleep. Use **Stop background access** to end it. Restart access after a reboot or update. Screen sharing and opening apps require an unlocked phone.

**Disconnect and revoke** ends access. **Forget on this phone** clears only the local pairing. Revoke the old entry in **Settings → Devices** too.


[Build Companion from source](../android-companion/README.md) · [Connection protocol](gribble-protocol.md)

## Assistant and device tools

Open **Assistant and device tools** on the phone. These tools run locally. Pairing does not grant the host your notifications, SMS, administrator rights or permission to install apps.

- **Choose default assistant** opens Android’s picker. Select Open Clank Companion to use the system assistant gesture. **Ask Clank** accepts typing or Android dictation. Choose **Review question**, then **Review in browser**. In the signed-in browser, choose **Open chat draft** and send when ready. **Explain this** still treats selected text as a quotation. Dictation requests offline recognition, but availability depends on your speech provider. Android decides whether to supply the screenshot or selected words. Turn on **Use screen and app data** if you want that context. Protected screens can block it.
- **Read a screenshot** opens a local image. You can also share an image or tap Buddy → **Explain this**. Tap **Select text** to read the screen locally in English. Draw a box first to limit recognition. Long-press and move the handles to choose words. Check names and numbers before sending. **Explain text** sends only those words, or the full edited text when nothing is selected, up to 2,000 characters. **Back to image** returns to cropping. **Explain area** sends the crop to your paired host. Without pairing, use **Copy text**.
- **Notifications** needs notification access. Read active items, snooze, dismiss or review a reply where supported. Android may hide sensitive content. Companion asks again before sending a reply. **Playback controls** uses the same access for active media sessions. Use **Change media output** for Android’s output picker. For another player, use the system volume panel or that player’s output menu. Android reserves direct cross-app routing for paired watch apps.
- **Focus** uses Modes access on Android 15 and newer. **Full-screen alarms** and the screen wake toggle control ringing Companion alarms. Android can show a banner instead while unlocked. **Floating stopwatch** uses picture-in-picture independently of Buddy.
- **Files and media** can browse shared storage locally, request trash for selected local media, or open Android’s installer for a chosen APK. Use the paired folder controls on the main screen to share a folder. Local browsing does not publish a folder.
- **System volume** under **Files and media** opens Android’s volume panel even when no player is running. **Internet** under **Phone and connections** opens Android’s connectivity panel. Use **Wi-Fi** to go straight to networks.
- **Special app access** lets you review **Alarms and reminders**, **Display over other apps** and **All files access** even after granting them. Android may ask you to select Companion from a list. If a shortcut fails, search Android Settings for the name shown by Companion.

- **Phone and connections** has display settings, usage estimates, Wi-Fi and Data Saver controls, input device testing and screen lock. The optional administrator can only lock the phone. Remove it here before uninstalling. Direct preference switches depend on Android providing a writable settings service. Otherwise use Android Settings.
- **Compose SMS** opens your messaging app. You choose the recipient and approve any charges there. **NFC** writes a launch shortcut to an empty writable NDEF tag. It contains no pairing code. On VR-capable devices the optional VR helper hides Buddy during immersive activity.

Change or revoke access in Android Settings → Apps → Special app access. Device admin, notification access, Accessibility and the default assistant have separate Android settings.
