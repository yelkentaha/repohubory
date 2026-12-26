# Changelog

## Unreleased
### Fixed
- Parallel requests could bypass the login attempt limit.
- Signing out ended every session of the user; it now ends only the current one.
- Editing a file in the web UI removed its executable bit.
- Binary and non-UTF-8 files could be corrupted by saving them in the web editor; they are now read-only.
- Deleting a pattern or folder path created an empty commit and reported success.
- New issues and pull requests in organization repositories notified nobody.
- Repositories with very many files failed to load.
- A failed repository creation could leave a folder behind that blocked that ID.
- Git HTTP now applies backpressure and stops the child process when the client disconnects.

### Added
- Optional protection of `main`: no direct push, force-push, deletion or web edit; changes go through pull requests.
- Optional required approval, valid only for the latest commit.
- Forks of private repositories stay private.
- 16 more languages (20 total), with right-to-left layout for Arabic and Persian.
- Six more themes (midnight, solarized, forest, sepia, rose, high contrast).
- Versioned database migrations with automatic pre-upgrade backup, and indexes.
- Security headers, expired-session cleanup, `TRUST_PROXY`.
