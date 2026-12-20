# dsh-remote-workspace

Remote workspaces for DeepSeek Harness. Browse a host, add a remote directory as
a workspace, bind sessions automatically by cwd, and read/write files on the
remote side — without mirroring anything locally.

> Status: `0.1.0-alpha.0` scaffold. Nothing is registered yet; the family probe
> arrives in Phase 2.

## What it will do

- **Browse a host** — list directories on a remote host; never preselected, never
  an implicit global active host.
- **Add workspace** — a remote directory becomes a workspace whose local
  placeholder holds one marker file only. No user files are copied.
- **Bind sessions** — a session whose cwd falls inside a bound root is routed to
  that host; a failed route rejects instead of silently falling back to local.
- **Read/write remote files** — explicit errors, version-checked writes, no
  automatic overwrite, no binary content in the text channel.

## Invariants

- The built-in file tree, preview and search are untouched when this plugin is
  disabled or removed.
- Every path is checked against the binding root (component boundaries, no link
  following unless the root itself is a link).
- Nothing is guessed: an unknown host shape reports `supported:false`.

## Install

```console
dsh plugin add @drscrewdriver/dsh-remote-workspace
```

Requires DSH `>=0.3.0-alpha.1 <0.4.0-0`.

## License

MIT
