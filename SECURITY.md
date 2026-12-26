# Security

## In place
- Passwords hashed with scrypt; session tokens stored as SHA-256 hashes; HttpOnly, SameSite=Strict cookies (Secure when `PUBLIC_HOST` is set).
- Login, password change and Git Basic auth: 10 failures per minute per IP and username, 50 per IP.
- Git and filesystem calls use no shell. Repository folders are named by numeric ID.
- Host header check; JSON-only POST bodies; framing blocked.

## Known gaps
- `main` protection is opt-in per repository, covers only `main`, and can be switched off by the repository owner.
- With required approval, someone who pushed commits to another person's pull request can approve that pull request.
- Forks of private repositories cannot be made public, but anyone who can read a repository can still copy its code elsewhere.
- No personal access tokens: Git clients send the account password.
- No full Content-Security-Policy for scripts (the UI uses inline script).
- No audit log, account recovery UI, or storage quotas. A single push is capped at 100 MB, total storage is not.
- Registration is not rate limited (it is closed by default when `PUBLIC_HOST` is set).
- This is a code review with targeted tests, not a penetration test.

## Before exposing to the internet
1. Set `PUBLIC_HOST` and serve only over HTTPS (see `docker-compose.yml`).
2. Behind a reverse proxy set `TRUST_PROXY=1` and never publish the app port directly. Without it, all users share the proxy's limit.
3. Keep `ALLOW_SIGNUP` off unless you want open registration.
4. Back up `storage/` regularly and protect the backups: they contain password hashes.
