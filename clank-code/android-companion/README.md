# Open Clank Companion

For Android 12 or newer. Pair one account at a time. See [Pair a phone](../docs/android-companion.md).

**Companion 0.21 (unreleased)** adds Internet and system volume panels and keeps alarm, overlay and file access settings available after setup. Thanks to [@quackadoodlegpt](https://github.com/quackadoodlegpt) for the Android controls and typed assistant work in [PR #18](https://github.com/Plaer1/open-clank/pull/18).

On Linux, install JDK 21, Node.js 22+, unzip, woff2_decompress, Android SDK Platform 37.0 and Build Tools 35.0.0. Set ANDROID_HOME and run `bash android-companion/build.sh` from clank-code. OUT selects the output directory. Keep the generated debug keystore private and reuse it for updates. For distribution set `COMPANION_RELEASE_KEY` and `COMPANION_STORE_PASS_FILE` to the private keystore and password file outside the checkout. A release build cannot update a debug installation in place.

The build downloads ZXing Core 3.5.3 from Maven Central and checks its SHA-256. ZXING_JAR may point to an offline copy. License and notices are included in assets.

Remote device actions start off. Leaving the foreground suspends polling unless you start **Allow while locked**. Stop background access from Companion or the ongoing notification. Open Clank Companion has no web session, browser control, remote root or ADB bridge. Android may retain a chosen folder grant until you stop sharing or forget this phone. Uploads create a new file. Check for partial files after a storage error.

Before pairing, the app follows Android light or dark mode. After pairing it follows the account palette. The build uses Open Clank’s shared logo, Comic Clank fonts and theme definitions. Backgrounds use low-power static patterns. The app never imports web content, uploaded wallpaper or browser-only overrides.

Confirm matching numbers on both screens. Wait for **Connected**. If pairing expires, forget it on the phone and scan a fresh code. A phone confirmation alone does not complete pairing.

**Share phone storage** offers mounted shared storage including Download and volume roots. Grant Android All files access locally, reopen the picker and confirm one folder. **Share via Android folder picker** uses a narrower grant, including folders exposed by a root-aware document provider. Companion does not request root for file sharing. Sharing starts read-only. Stop sharing to change folders. Revoke All files access separately in Android Settings.

## Phone tools

Open **Linux and phone tools** for disk space, memory, uptime, kernel, identity, CPU count, page size and inode usage. BusyBox falls back to Toybox. Phones with accessible su offer reviewed battery, thermal and Magisk BusyBox reports. Choose **Android Terminal commands** or **Termux commands** to prepare a report or tmux session. Review, copy and paste in the selected terminal. Stopping the VM ends its sessions.

**My alarms** works locally. Choose **Add alarm** to set a time, name and optional repeat days. Tap an existing alarm to edit, enable, disable or delete it. Allow notifications and exact alarms. **Manage Companion alarms** separately permits the paired account to manage all Companion alarms, including existing ones. To silence a ringing alarm, use its Stop notification.

**Float Buddy** needs notifications and display over other apps. Drag anywhere. Tap for Explain this and Companion controls. Charge reminders run only while Buddy floats. Buddy displays Companion events and does not read other apps’ notifications.

**Explain this** opens missing notification, overlay and Accessibility settings for floating Buddy. Select **Buddy screenshot** yourself. Return to the content and tap Buddy again to capture. No root required. To skip Accessibility, share an Android screenshot to **Explain this**.

The matching host must support capture. See [screen sharing and Explain](../docs/gribble-protocol.md#companion-screen).

## Assistant and device tools

Version 0.18 bundles Tesseract4Android and the English tessdata_fast model. The build checks both SHA-256 digests before packaging. OCR needs no account, network or Google Play Services. The English model is shared by the image picker, Android Share, assistant screenshots and Buddy. The default assistant and notification listener are separate Android choices. See [phone controls and limitations](../docs/android-companion.md#assistant-and-device-tools).

For a local debug update, use `adb -s SERIAL install --no-incremental -r PATH_TO_APK`. Open Companion after installing. Verify the system assistant gesture opens Buddy, even if Android still lists Companion as the default. See [update recovery](../docs/android-companion.md#after-an-update).
