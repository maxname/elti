# Proposal: a versioned extension API for Elti

**Status:** design for a later release. Theme files in the current gallery are data and need no extension runtime.

## First extension point

Start with declarative contributions: a package can register named terminal palettes. A manifest declares a stable package ID, version, supported API major versions and the relative paths of its contributions. The installer validates each palette against the same RGB and size constraints as imported themes before exposing it in Settings. Identify a contribution by package ID plus contribution ID; never use the display name as a persistent reference.

## Lifecycle and user control

Installation is explicit. Show the publisher, version and contributions before enabling a package. Stage updates separately and swap them in only after validation. Unsupported versions or malformed packages leave the last working version installed. Disabling or removing a palette makes affected hosts and profiles inherit the global palette; no session should have to restart. Report errors by package and contribution, without logging terminal contents.

## If executable extensions are needed

Add a separate opt-in capability model rather than extending the palette format with scripts. Run code outside the UI and SSH core, with a bounded message channel, deadlines, memory limits and a stop switch. Grant individual capabilities for named contributions; access to a terminal stream, credential, SSH agent, network or filesystem is never implicit. Keep password entry and vault unlocking outside extension events. Ask again on upgrade when requested capabilities change.

## Compatibility and acceptance

Version host messages and negotiate a common API major version before activating a package. Unknown optional fields are ignored; unknown capabilities are denied. Before shipping a runtime, test malformed manifests, duplicate IDs, interrupted updates, revocation during execution and a crashing extension while a terminal session is open. Distribution, signatures and recovery from a compromised publisher need a separate decision before a public registry.
