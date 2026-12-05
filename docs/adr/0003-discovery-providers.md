# Proposal: cloud and inventory discovery providers

Discovery providers are read-only adapters returning a candidate list. AWS uses the user-selected `~/.aws` profile and regions with `ec2:DescribeInstances`; Hetzner and DigitalOcean use list-only tokens; Proxmox uses a read-only API token and guest-agent addresses; Tailscale uses `tailscale status --json` or a read-only API; Ansible accepts INI/YAML inventory and host variables. No provider receives SSH credentials or SSM commands.

Each candidate has a stable provider/source identity, address, display name, groups, tags and provenance. Preview matches existing hosts by canonical address and port and never creates duplicates. Refresh records the previous candidate set, marks vanished records, and requires a separate user confirmation before removal. API failures retain the last successful set and never delete hosts.

Tokens stay in the vault, are redacted from logs and are sent only to the provider endpoint selected by the user. Providers run with bounded requests, pagination limits, timeouts and cancellation. Adding a new provider requires fixture tests, scope documentation and a migration-safe source identifier.
