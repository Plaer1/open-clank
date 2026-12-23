# Open Clank Companion

For Android 12 or newer. Pair one account at a time. See [Pair a phone](../docs/android-companion.md).

On Linux, install JDK 21, Node.js 22+, woff2_decompress, Android SDK Platform 35 and Build Tools 35.0.0. Set ANDROID_HOME and run `bash android-companion/build.sh` from clank-code. OUT selects the output directory. Keep the generated debug keystore private and reuse it for updates. For distribution set `COMPANION_RELEASE_KEY` and `COMPANION_STORE_PASS_FILE` to the private keystore and password file outside the checkout. A release build cannot update a debug installation in place.

The build downloads ZXing Core 3.5.3 from Maven Central and checks its SHA-256. ZXING_JAR may point to an offline copy. License and notices are included in assets.

All device actions start off. Leaving the foreground suspends polling unless you start **Allow while locked**. Stop background access from Companion or the ongoing notification. Open Clank Companion has no web session, browser control, remote root or ADB bridge. Android may retain a chosen folder grant until you stop sharing or forget this phone. Uploads create a new file. Check for partial files after a storage error.

Before pairing, the app follows Android light or dark mode. After pairing it follows the account palette. The build uses Open Clank’s shared logo, Comic Clank fonts and theme definitions. Backgrounds use low-power static patterns. The app never imports web content, uploaded wallpaper or browser-only overrides.

Confirm matching numbers on both screens. Wait for **Connected**. If pairing expires, forget it on the phone and scan a fresh code. A phone confirmation alone does not complete pairing.

**Share phone storage** offers mounted shared storage including Download and volume roots. Grant Android All files access locally, reopen the picker and confirm one folder. **Share via Android folder picker** uses a narrower grant, including folders exposed by a root-aware document provider. Companion does not request root for file sharing. Sharing starts read-only. Stop sharing to change folders. Revoke All files access separately in Android Settings.

## Phone tools

Open **Linux and phone tools** to check disk, memory, uptime, kernel or identity. Use an accessible BusyBox or the built-in Toybox fallback. Root checks require local review every time. The separate Debian VM opens in Android Terminal. **Prepare a Linux session** copies a command for you to paste there. Install tmux in the VM first. Stopping the VM ends the session.

**My alarms** works locally. Allow notifications and exact alarms. **Manage Companion alarms** separately permits the paired account to manage all Companion alarms, including existing ones. To silence a ringing alarm, use its Stop notification.

**Float Buddy** needs notifications and display over other apps. Drag anywhere. Tap for Explain this and Companion controls. Charge reminders run only while Buddy floats. Buddy displays Companion events and does not read other apps’ notifications.

**Explain this** opens missing notification, overlay and Accessibility settings for floating Buddy. Select **Buddy screenshot** yourself. Return to the content and tap Buddy again to capture. No root required. To skip Accessibility, share an Android screenshot to **Explain this**.

The matching host must support capture. See [screen sharing and Explain](../docs/gribble-protocol.md#companion-screen).
