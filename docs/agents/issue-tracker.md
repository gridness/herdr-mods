# Issue tracker

Track issues and specs in GitHub Issues for `gridness/herdr-mods`. Run `gh` from the repo root. Before filing the first issue in a session, check that `gh repo view --json nameWithOwner` identifies `gridness/herdr-mods`.

- Publish a ticket or spec with `gh issue create --title "..." --body-file <file>`.
- Fetch a ticket with `gh issue view <number> --json number,title,body,labels,comments`.
- List open tickets with `gh issue list --state open`. Use `--label` to filter by triage role.
- Apply or remove a label with `gh issue edit <number> --add-label <label>` or `--remove-label <label>`.
- Link a child ticket with `gh issue create --parent <parent>` or `gh issue edit <parent> --add-sub-issue <child>`.
- Record a dependency with `gh issue edit <child> --add-blocked-by <blocker>`. A ticket is unblocked when all its blockers are closed.
- Post the resolution with `gh issue comment <number> --body-file <file>`, then close the ticket with `gh issue close <number>`.

**PRs as a request surface: no.**

## Wayfinder

Use one issue labeled `wayfinder:map` for the map. Link its tickets as sub-issues and label each by type, such as `wayfinder:research` or `wayfinder:task`. Claim the first open, unassigned child in map order whose blockers are closed with `gh issue edit <number> --add-assignee @me`. When it is resolved, comment, close it, and add the result and ticket link to the map's decisions.
