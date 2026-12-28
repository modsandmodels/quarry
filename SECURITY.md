# Security

Report a vulnerability in private, from the repository's **Security** tab, **Report a vulnerability**. Please do not open a public issue for it. Only the latest version receives fixes.

## What Quarry guards against

- The server listens on `127.0.0.1` and refuses requests that come from websites, including through DNS rebinding.
- Other users of the same computer are refused, on Linux and on Windows. On Windows a program counts as yours when it runs in your desktop session or under your account. On a Mac users are not told apart.
- Models and engine packages are checked against the SHA-256 published with them. An engine that comes without one is checked by size only.
- A package cannot write outside its own folder, nor fill the disk. Adding an engine runs nothing of it, and nothing its author wrote reaches your coding agents.
- Descriptions and release notes written by others are shown without scripts, images or styles.

## What it does not

- **Engines are programs.** They run with your permissions. Quarry checks that a package arrived as its author published it, not that its author is honest. Building from the sources also runs the project's build scripts.
- Any program you run can use Quarry's API: there is no password between programs of the same user.
