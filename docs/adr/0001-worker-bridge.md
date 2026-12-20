# ADR 0001: A Cloudflare Worker bridge

- Status: Accepted
- Date: 2026-12-20

## Context

An AI agent platform can hold a static credential in a secure vault and
present it at request time without revealing it to the model or the
transcript. SwitchBot's OpenAPI v1.1 instead requires a fresh HMAC-SHA256
signature per request, computed with a secret held in plain form at request
time. A vault that never reveals a secret cannot compute a signature with it,
so something the user controls has to do the signing. The question is what,
and where.

Constraints that shaped the answer: one user, one SwitchBot account, personal
use within SwitchBot's OpenAPI terms (including 10,000 calls per day), read
traffic that is small and sporadic, a secret that grants full account access
and therefore deserves a small, auditable home, and an operator who does not
want another always-on system to patch.

Prior art exists and was studied:
[reinforce-lab/muse-auth-bridge](https://github.com/reinforce-lab/muse-auth-bridge)
(MIT) bridges the same credential-model gap, with a broader surface. This
project takes the problem framing seriously because of that work, and then
chooses a narrower scope: one vendor, read-only first, no stored state.

## Decision

Deploy a single Cloudflare Worker, in the user's own Cloudflare account, that
holds the SwitchBot token and secret as Worker secrets, signs requests to the
fixed upstream `https://api.switch-bot.com/v1.1`, and exposes a small
allow-listed surface behind one static bearer token that the agent platform's
vault can present.

Zero runtime dependencies. No database, KV, queues, or scheduled jobs. No
state between requests. Manual deployment by default
([ADR 0004](0004-configuration-as-code.md)).

## Consequences

Good:

- The SwitchBot secret lives in exactly one runtime place, designed for
  secrets, and never enters a chat, a laptop script, or the agent platform.
- There is no server to patch, no disk to fail, no home network to expose, and
  no dynamic DNS or TLS certificate to maintain. The Worker is reachable over
  HTTPS from the agent platform by construction.
- The whole trusted codebase is small enough to read before deploying, and
  deleting the Worker deletes the deployment and its secrets together.
- Cost and capacity are non-issues at personal read volume, whatever the
  current plan details are.

Bad, accepted with eyes open:

- A public HTTPS endpoint now exists whose only gate is a static bearer token.
  The token can be replayed if leaked; there is no per-request signature, IP
  allow-list, or in-Worker rate limiting in v0.1. Mitigations are entropy,
  read-only scope ([ADR 0003](0003-read-only-first.md)), the kill switch, and
  rotation — not the pretense that the endpoint is hidden.
- Trust is placed in Cloudflare's secret storage and runtime isolation, and in
  the security of the user's Cloudflare account. Account compromise is bridge
  compromise.
- Availability now depends on Cloudflare and SwitchBot both being up. For
  reading a thermometer, that is fine. It is one more reason this bridge must
  not become load-bearing for anything safety-critical.
- Statelessness rules out some features (durable audit logs, shared rate
  limiting, caching) unless a future ADR accepts stored state deliberately.

## Alternatives considered

**Direct access from the agent platform.** The cleanest architecture on paper
and impossible under the credential model: signing needs the secret, and the
vault correctly refuses to reveal it. The workarounds — pasting the secret
into a chat, a file, or code the agent runs — are exactly the exposure this
project exists to prevent. If agent platforms gain vault-side signing for
arbitrary HMAC schemes, this bridge should be deleted with thanks.

**A third-party automation service (IFTTT and similar).** These can connect a
SwitchBot account to webhooks and applets, but they invert the trust and
control we want: account access is granted to another company, the readable
surface is whatever the service chooses to expose, request/response semantics
are built for triggers rather than an agent asking "what is the humidity right
now," and the operator cannot read the code that holds the access. Convenient,
and the wrong shape for a credential this broad.

**A home server.** A small machine at home running the same signing logic is a
genuinely good option, and for some threat models the best one: the secret
never leaves the house, and the endpoint can sit behind a private network.
The costs are operational — hardware, updates, backups, and a safe path for
the agent platform to reach it without exposing the home network — and they
are paid forever, for a workload of a few reads a day. Nephele chooses the
Worker for operators who will not maintain that server well; a badly
maintained home server is worse than a small Worker. Nothing in the route or
error design is Worker-specific in spirit, and a home-server port that keeps
the allow-list and read-only constraints would be a faithful sibling.

**A general secrets/signing proxy for many vendors.** Tempting, and rejected
for v0.1 scope. Every vendor added multiplies the audit surface of the one
component that holds broad credentials. One vendor, three routes, read it in
an evening.
