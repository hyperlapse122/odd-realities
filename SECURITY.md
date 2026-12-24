# Security

Keep reports private. Use GitHub private vulnerability reporting if the repository
offers it. Otherwise request a private contact from the maintainer without posting
technical details. A dedicated reporting channel must be verified before release.
Include the affected version, platform, impact and a minimal synthetic reproduction.
Omit tokens, addresses, device serial numbers, health data and manufacturer files.
Revoke exposed credentials immediately. Removing a commit cannot invalidate a secret.

Only test authorized devices. Treat bridge endpoints and BLE traffic as untrusted.
Keep emulator listeners local unless a controlled test requires LAN access.
A cached file hash establishes identity against the recorded digest. It does not
establish safety or grant redistribution rights.
