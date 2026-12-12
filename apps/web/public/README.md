# public

<!-- boundary-docs:begin -->
## Module ownership

Public static assets and service worker.

sw.js caches only bounded same-origin hashed raster portraits; cross-origin CDN requests use HTTP caching; _headers defines static delivery policy. All contents are public; never store private data or credentials here.

See [repository architecture](../../../docs/ARCHITECTURE.md) and [agent instructions](../../../AGENTS.md).
<!-- boundary-docs:end -->

The PWA manifest and two PNG app icons support installation. `sw.js` caches only public portraits and generates a generic network-failure page for app navigations; it never caches private room HTML or queues gameplay mutations.
