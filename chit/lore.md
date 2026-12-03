## Required Behavior

- Run all account profiles within a single deployment container. Isolate their CLI homes and keyrings, and enforce workspace access outside the CLI process so a shell follows the same rules as an agent.
- Assign projects independently of their chat account. Reassignment changes where new chats start and retains the original account of existing chats. The unassigned group has no writable account.
- Only a session for the assigned account and selected project receives a writable project mount. Every other project is visible read-only. Prevent reassignment, rename and deletion while the affected project has live terminals so stale mounts remain impossible.
- A project rename changes the actual directory and its saved workspace metadata across account histories. Project deletion removes its local chats, including archives, across all profiles.
- Download official provider executables at runtime. Keep executable packages outside published image layers.

## Compatibility Workarounds

- On Ubuntu hosts with restricted unprivileged user namespaces, use the Utaru-specific AppArmor and seccomp profiles. Keep Docker's masked procfs mounted read-only in each session so nested sandboxes can start without exposing Docker's hidden procfs paths.
