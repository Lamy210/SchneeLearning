# ADR-0028: ローカル同期とバックアップはGitとSQLiteバックアップAPIで行う

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0006, `docs/architecture/data-flow.md`, `docs/architecture/recovery.md` |

## Context

Knowledge is shared via Git, but local events, candidates, sessions and usage history live only in SQLite. WAL files must not be synced across machines. Users need backup, restore, migration and disaster recovery without a cloud service.

## Decision

- Knowledge/skills/policies/approvals: Git push/pull.
- SQLite: `schnee backup` using the SQLite Online Backup API (WAL-consistent), stored outside the repo or in a user-chosen directory; `schnee restore` + `sync` + `index rebuild`.
- No cross-device sharing of `schnee.db` or `-wal`/`-shm` files.
- Cross-device transfer of sessions: explicit export/import (JSON), not DB copy.
- Organization sync (P1) uses an explicit protocol with authorization and encryption; it never syncs the WAL.
- Schema migrations are versioned, forward-only by default, with mandatory backup before destructive changes.

## Alternatives

| Alternative | Pros | Cons / Why not |
| --- | --- | --- |
| Copy the DB file | Simple | WAL/inconsistent, locks, corruption |
| Cloud sync (Dropbox/iCloud) of DB | Convenient | Concurrent writers, WAL, corruption |
| Git for everything | Auditable | Huge/binary/sensitive |
| SQLite backup API + Git (adopted) | Consistent, offline, minimal deps | Two mechanisms |
| libSQL replication | Built-in | External dependency, P1+ only |

## Consequences

- Good: Safe, offline, no required cloud.
- Bad: Users must schedule backups; restore is manual.
- Mitigation: `doctor` reminders, documented RPO/RTO, verification command.

## Security Considerations

- Backups contain local events/sessions: protect with file permissions and optional encryption.
- Do not commit backups to Git.
- Restore validates integrity and approval hashes.

## Reconsideration Conditions

- A managed sync product becomes a requirement (P1 org sync).
- SQLite backup API limitations in the chosen driver.

## References

- `docs/architecture/data-flow.md` 第5節
- `docs/architecture/recovery.md`
