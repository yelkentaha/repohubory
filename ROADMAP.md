# Roadmap

Done: audit of the backend and main UI; first foundation pass (see CHANGELOG.md).

## Next, in order
1. Personal access tokens with scopes for Git and API.
2. Split `src/server.mjs` into route modules with shared validation and error codes.
3. Pagination for repositories, issues, pull requests, commits (currently capped at 50).
4. Then: collaboration features, search (FTS5), webhooks, UI redesign, Actions (needs an isolated runner host), packages.

## Smaller items found in the audit
- Files or diffs over 2 MB show as "not found".
- A release cannot be added to a tag that was pushed with Git.
- Developers cannot label or close others' issues.
- Deleting a repository is several statements without a transaction.
- New translations need review by native speakers. Counts are not pluralized.
- A rejected push to protected `main` shows Git's generic "deny updating a hidden ref".
- `web/` (Next.js) is a partial, Turkish-only second UI; decide whether to keep it.
