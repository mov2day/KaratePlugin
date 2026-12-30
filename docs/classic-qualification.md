# Classic 2.6.0 qualification ledger

Release decision is **hold**. The baseline and implementation are under review.
The following table lists remaining work before ticket acceptance. No ticket
has been independently signed off. See [workflows](classic-workflows.md) for
the supported subset and [baseline](classic-baseline.md) for provenance.

| Tickets | Current evidence | Remaining work |
| --- | --- | --- |
| FN01, FN03 | Pure scenario, planning, quality and evidence functions with Node tests | Complete versioned record validators, operation and assertion edges, editor parity tests |
| FN09 | Java and runner inspection | Verify supported editors, provider consent and capability fallbacks |
| FN02, FN04, FN07 | Command trust checks, minimized selective records, bounded root queue | Central dispatch policy, all-surface redaction tests and shared resource accounting |
| FN08 | Pinned summaries, 30-day filtering, staged native edits | Durable journal, migration copies, interrupted-write recovery and rollback |
| FN05 | No unattended launch path in Classic | Qualify a restricted execution worker with a positive contained run |
| TM02, TM03, TD03 | Runtime inspector, profiles, alias and variable validation | Offline remediation tests, secret references, environment diffs and bindings |
| TM01, TM04 | Manifest integration, disposable CLI row probe, cancellation and root serialization | Prove exact rows in an installed editor, priority/dependency scheduling, restart recovery |
| MA01, MA05 | Reverse traversal, previous index, staged and merge-base selections | Operation and row filters, multi-module preview, rename fixture against real Git history |
| MA02, MA03, MA04 | Literal proposals, preview and guarded workspace edits | Parameterized blocks, XML and Examples, conflict recovery and pre/post execution comparison |
| TD01, TD02, TD04 | Validated synthetic subset, constrained pair coverage, local data trace | Negative partitions, decimal boundaries, cross-feature dependencies and cleanup |
| SV01, SV02, SV03, SV04 | Loopback CRUD, HTTP status, reset, precedence and ordinal fault tests | Karate feature generation, lifecycle and collision UI, response conformance, seed snapshots |
| PF01, PF02, PF03 | Rank, regression and absolute budgets | Operation-level sampling, source separation, warm-ups and warning rules |
| QI01, QI02, QI03 | History navigation, comparable evidence and assertion hints | Integrated contract freshness, trend visualization, decoration lifecycle and verified remapping |
| PF04 | Shared request subset and omission list | Correlation, bodies, compile and one-user smoke tests for both targets |
| FI01, FI02, FI03 | Cohort filtering, failure grouping and transitions | Recorder and CI identity joins, retries, split/merge and contradictory evidence |
| QI04, QI05 | Shared evaluator, CLI, report generation and local follow-up checks | Evidence provenance and decision IDs, ranked recommendations and dismissal expiry |
| FN12 | Package inventory and installed command probe | C01–C07, performance baseline, upgrade and rollback, platform matrix and final digest |

Re-run the Classic fixtures after compilation. The static package inventory alone
cannot establish that the exact VSIX activates or executes in each supported editor.
Keep release metadata unchanged until qualification.
