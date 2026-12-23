# Android Companion

Install [Open Clank Companion](https://github.com/Plaer1/open-clank/releases/latest) on Android 12 or later. Pairing connects one phone to one account. It does not sign you in to the browser.

## Pair your phone

1. Sign in at https://openclank.dev or an HTTPS subdomain. Open **Settings → Devices → Pair a device**.
2. On the phone, tap **Scan pairing code** or enter the site and code manually. Tap **Review connection**.
3. Check the site, account and six digits. If they match, tap **Confirm on phone**, then **Confirm pairing** on the computer within two minutes. If the code expires, start again.
4. Enable only the actions you want on the phone. In a saved chat, open **+ → Choose a device → Use device**. After changing permissions, refresh and select the phone again.

## Alarms and files

Tap **Set up Companion alarms**, allow notifications and exact alarms, then enable **Manage Companion alarms**. Use **My alarms** to enable, disable or delete them. These alarms are separate from Clock and survive disconnection.

Use **Share phone storage** or **Share via Android folder picker** to select a folder. Browse it in **Files → Locations → Phone files**. Enable **Allow new files in shared folder** for uploads. Use **Stop sharing folder** to withdraw access.

## Ask Buddy

Sign in to the paired site in your phone browser first. Tap **Float Buddy**, allow display over other apps, then tap Buddy and choose **Explain this**. Enable **Buddy screenshot** in Android Accessibility when prompted, or share a screenshot to **Explain this**. Drag and resize the box, then tap **Explain area**. Only the crop goes to the host for local text recognition.

For selected text, choose **Explain this** from the selection or Share menu, then **Explain text**. Review the text in the browser before starting a chat. If the link expires or asks you to sign in, sign in first and repeat the selection.

## Share the screen

For live viewing, tap **Share screen** on the unlocked phone and approve Android’s prompt. Open **Settings → Devices → View screen**. Stop from the notification or tap **Stop sharing**. Sharing ends after ten minutes. Protected windows may appear blank.

## Phone tools

Open **Linux and phone tools** to see what is available. Under **Phone permissions**, enable battery status, diagnostics, timers or settings panels individually. Opening Termux or Linux Terminal requires the corresponding app or environment on the phone.

## Background access and disconnection

Keep Companion open or tap **Allow while locked** for alarms, status and shared files. Android may delay requests during sleep. Use **Stop background access** to end it. Restart access after a reboot or update. Screen sharing and opening apps require an unlocked phone.

**Disconnect and revoke** ends access. **Forget on this phone** clears only the local pairing. Revoke the old entry in **Settings → Devices** too.


[Build Companion from source](../android-companion/README.md) · [Connection protocol](gribble-protocol.md)
