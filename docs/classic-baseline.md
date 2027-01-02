# Classic 2.6.0 baseline

The starting point is [main and tag v2.5.0](https://github.com/mov2day/KaratePlugin/commit/f361d2cfeade91058533562e8982213f90f80af4),
tree `594cb80c62ef6558867e7e7c3086452a7d89e6d8`.
[CI run 83](https://github.com/mov2day/KaratePlugin/actions/runs/51857438925)
passed on PR 27 head `679ec344797ec9338c57a090f25600ff9dc098a3`.
The merge revision had no returned workflow runs at inspection.
Check the new branch's own CI before accepting BASE.
Verify actual Marketplace and Open VSX packages before upgrade qualification.
Exercise both 2.4.0 and 2.5.0 data pending store confirmation.

## Reproduce

Run `npm ci`, `npm run compile` and `npm run test:classic`.
The snapshot records the 2.5 activation event, command IDs, configuration schemas,
native run profile, execution types and MCP tool inputs. Keep it immutable.
Review changed contracts explicitly. Adding commands and settings is permitted.
The snapshot checks declarations. Existing runtime tests remain necessary.

Open `scripts/fixtures/classic/shipments.code-workspace` to inspect the two roots.
The hand-written expected tuples contain root name, relative file, one-based scenario
line and one-based example line (null for a plain scenario). These coordinates
identify a scenario within a revision. They cannot establish cross-revision identity.
The ignored helper is callable but excluded from the runnable list.
The static manifest only supports ordinary pipe tables. Unresolved outlines need
runtime discovery before selection. This fixture does not yet test HTTP execution.

Run `node scripts/test-installed.cjs candidate.vsix` after packaging.
The second window loads a disposable copy of the workspace. Its probe passes
editor buffers through a separately bundled copy of the core and checks the same
expected IDs as Node. The probe records whether activation already occurred and
how long it waited. This is a smoke measurement. The five warm runs on 1,000
features, actual Test Explorer discovery and installed execution remain open.
