# Architecture Decision Records

Short records of the decisions that shape Nephele, written when the decisions
were made so that future changes argue with the reasoning, not with a vague
memory of it. Each record uses the same format: context, decision,
consequences, and the alternatives that were considered.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-worker-bridge.md) | A Cloudflare Worker bridge, not direct access, an automation service, or a home server | Accepted |
| [0002](0002-allow-list-not-proxy.md) | An allow-list of routes, not a proxy | Accepted |
| [0003](0003-read-only-first.md) | Read-only first, and the constraints on any future write access | Accepted |
| [0004](0004-configuration-as-code.md) | Configuration as code without infrastructure-as-code tools | Accepted |
| [0005](0005-write-access.md) | Write access for a closed set of devices, under a separate token | Accepted |

Dates are ISO 8601. A decision that changes gets a new record that supersedes
the old one; accepted records are not quietly rewritten.
