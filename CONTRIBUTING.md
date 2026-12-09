<!-- boundary-docs:begin -->
# Contributing

Read [AGENTS.md](AGENTS.md) and [module contracts](docs/MODULE-CONTRACTS.md) and the relevant folder README before making changes.

1. Start from the requested base; inspect existing PRs and preserve unrelated work.
2. Capture baseline behavior and relevant measurements. Split changes by responsibility; preserve public contracts.
3. Add or update tests for the changed behavior. Run `npm run verify:docs`, `npm run verify:architecture`, `npm run verify:data`, `npm run typecheck`, `npm test`, `npm run test:load` and `npm run build`.
4. Update the nearest README and canonical documentation; preserve historical reports and existing link paths.
5. Review dependency boundaries, security, data privacy and resource consumption. Report measured results, not estimates as measurements.
6. Require exact-head Boundary CI and Final release integration success before merging. Production deployment requires separate authorization.

Use the repository's existing merge strategy. Never commit keys, generated builds, temporary logs or unsupported datasets. Changes to public contracts must include compatibility and recovery tests.
<!-- boundary-docs:end -->
