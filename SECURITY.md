# Security Policy

## Supported versions

Schnittwerk 3D is in public beta. Security fixes are made only for the latest release.

| Version | Supported |
| ------- | --------- |
| Latest beta (currently 0.1.0-beta.2) | Yes |
| Older versions | No |

## Reporting a vulnerability

Please do **not** report security issues through public issues, discussions or pull requests.

Report them privately through GitHub instead:

1. Open the [Security tab](https://github.com/GreenPlots3D/SchnittWerk3D/security) of this repository.
2. Click **Report a vulnerability**.
3. Describe the issue, the affected version and, if possible, the steps or a sample file to reproduce it.

Only the maintainers can see the report. You will get a first response as soon as possible, usually within a few days. Once a fix is released, the issue will be disclosed in the release notes, with credit if you want it.

## Scope

Schnittwerk 3D is an offline desktop application. It sends no telemetry and opens no network connections. Relevant reports include, for example:

- Code execution or file access triggered by opening a crafted STL, 3MF, STEP or project file
- Ways around the Electron sandbox, the Content Security Policy or the navigation and permission restrictions
- Problems with the Windows installer or the published release files

Windows SmartScreen warnings about the unsigned installer are known and are not a vulnerability.
