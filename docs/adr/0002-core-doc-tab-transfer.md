# Transfer tabs via `herdr-core` `herdr-app` document and terminal labels

Herdr App's `tab.move` command only reorders tabs within a single space, while `terminal.park`/`terminal.keep` or recreating tabs would discard split layouts, mod panes, custom tab names, or running agent processes. We perform a **Tab Transfer** in `tab-drag` by updating the machine's versioned `herdr-app` document through `herdr-core` (`doc.get`/`doc.set` over `hc connect` with optimistic-concurrency retries) and updating `herdr.space` labels on the tab's terminals via `hc label`.

## Consequences

- Entire live tabs (running terminals, coding agents, sub-agents, split trees, pane names, mod panes, and tab names) move between spaces on the same local or remote machine without restarting processes.
- Transfers rely on Herdr's `herdr-app` core document schema and `hc connect` JSON-RPC availability, so future Herdr releases that add a native cross-space `tab.move` command can supersede this transport cleanly.
- Cross-machine transfers remain impossible for live processes and are explicitly disallowed as drop targets.
