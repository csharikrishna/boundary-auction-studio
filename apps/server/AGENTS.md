<!-- boundary-docs:begin -->
# Backend agent instructions

Follow [root AGENTS.md](../../AGENTS.md). Start with [source map](src/README.md). Use NodeNext ESM imports with .js suffix in TypeScript server sources. Keep engine rules independent of transport, stage mutations before shared persistence, and preserve failure handling. New endpoints must preserve route ordering, authorization and response contracts; shared coordination is mandatory in production. Tests live in [tests](tests/README.md). Do not bypass tests or remove security controls for convenience.
<!-- boundary-docs:end -->
