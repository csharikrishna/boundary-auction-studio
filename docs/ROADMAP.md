# Release roadmap — feature freeze

The original starter roadmap is historical; use the [architecture](ARCHITECTURE.md), [core integrity audit](CORE-INTEGRITY-AUDIT.md) and [operations](OPERATIONS.md) for current implementation and limitations.

PR #20 completed repository-level smoke and lifecycle acceptance. PR #21 is the final planned feature release: targeted performance, evidence consistency, conservative identity generation and AI correctness. A further PR is allowed only for an independently demonstrated release blocker. After merge, freeze new features and major refactors. Maintenance, security and reproducible user-reported bugs remain in scope.

Release requires exact-head CI and integration verification. Hosted preflight, verified database backups/migrations, licensed assets, physical-device testing and real multiplayer acceptance remain operator gates. No automatic production changes or capacity guarantees are implied by local benchmarks.

Do not introduce a generic-game rewrite, additional paid infrastructure, or speculative engagement features into this release.
