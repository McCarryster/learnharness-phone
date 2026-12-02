LearnHarness phone sync - setup (one time)

PC
 1. Close LearnHarness, run LearnHarness-Windows-phone-enabled-setup.exe (upgrades your install in place;
    your chats/graph/keys in %APPDATA%\learnharness are kept). Automatic updates are OFF in this build.
 2. Install Tailscale (tailscale.com/download), sign in. In the Tailscale admin console > DNS:
    enable MagicDNS and HTTPS Certificates.
 3. Start LearnHarness as usual. Menu (File/app menu) > "Phone Access..." shows the address + password.

Android
 4. Install Tailscale on the phone, same account.
 5. Copy LearnHarness-Android.apk to the phone, open it, allow "install unknown apps".
 6. Open LearnHarness, enter the address + password from step 3. Done - it reconnects by itself afterwards.

Source: src\ (app + electron\phone-remote.cjs), android\ (Android project).
