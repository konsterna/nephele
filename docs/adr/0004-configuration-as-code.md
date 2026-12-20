# ADR 0004: Configuration as code without infrastructure-as-code tools

- Status: Accepted
- Date: 2026-12-20

## Context

Nephele's entire infrastructure is one Cloudflare Worker: a name, a
compatibility date, plain variables (notably the `NEPHELE_DISABLED` kill
switch), and three secrets. There is no database, no KV namespace, no queue,
no DNS record the project manages, and no second environment worth the name.

The reflexive modern answer is an infrastructure-as-code tool — Terraform,
Pulumi, or similar — with state storage, provider versions, and a plan/apply
workflow. The reflexive small-project answer is the opposite: click around the
dashboard, set variables by hand, and let the deployed state become folklore
that nobody can reproduce. Both are mismatched to one Worker, in opposite
directions.

Two failure modes matter here. First, **drift**: the kill switch flipped in
the dashboard during an incident, then silently flipped back by the next
deploy from a checkout that never heard about it. Second, **secret sprawl**:
credentials copied into configuration files, CI variables, and state files
because the tooling made that the path of least resistance.

## Decision

**`wrangler.jsonc` is the single source of truth for non-secret
configuration**, committed to the repository: Worker name, entry point,
compatibility settings, and plain variables including `NEPHELE_DISABLED`.
Wrangler is the only deployment tool. No Terraform, no Pulumi, no custom
deployment scripts.

- **Secrets are not configuration.** `SWITCHBOT_TOKEN`, `SWITCHBOT_SECRET`,
  and `NEPHELE_TOKEN` exist only as Worker secrets set interactively with
  `wrangler secret put`, plus the operator's password manager (and, for the
  bridge token, the agent platform's vault). They never appear in
  `wrangler.jsonc`, in the repository, in CI, or in any state file — one
  reason there is no state file.
- **Manual deploy is the default.** The operator runs `wrangler deploy` from
  their own machine with an interactive login, after reading the diff. The
  repository does not ship an enabled deployment workflow.
- **Dashboard changes are emergency measures, then reconciled.** Flipping the
  kill switch in the dashboard during an incident is correct and encouraged;
  afterward, `wrangler.jsonc` is updated to match reality before the next
  deploy, so deploys never silently undo an incident response. The same
  applies to one-off `wrangler deploy --var` overrides.
- **Account-specific values stay out of the public repository.** No account
  IDs, no real `workers.dev` subdomain, no resource IDs in committed
  configuration. A fresh clone must deploy into a fresh account without first
  deleting someone else's identifiers.

## Consequences

Good:

- The deployment is reproducible from the repository plus three secrets, and
  the configuration diff in a pull request is the whole infrastructure diff.
- There is no state file to store, lock, leak, or corrupt, and no provider
  ecosystem to keep current for a single Worker.
- The kill switch has a defined home and a defined reconciliation rule, which
  is what makes it trustworthy in an incident.
- A new operator's mental model is one file and one CLI, both documented by
  Cloudflare better than we could document a bespoke layer.

Bad, accepted:

- Manual deploys depend on the operator's machine and attention. There is no
  automatic deployment on merge, and a security fix ships when a human ships
  it. For a personal bridge updated a few times a year, that is proportionate;
  it would not be for a fleet.
- Wrangler configuration is not a general infrastructure language. If Nephele
  ever grows real infrastructure — stored state, multiple Workers, managed
  DNS — this ADR should be revisited rather than stretched.
- Drift is prevented by discipline, not by tooling. Nothing technically stops
  an operator from editing variables in the dashboard and forgetting to
  reconcile; the operations guide names the rule because the tool cannot
  enforce it.

## Alternatives considered

**Terraform or Pulumi.** Real tools solving real problems this project does
not have. They would add state storage (which tends to attract sensitive
values), provider version management, and a second configuration language, to
describe one Worker that `wrangler.jsonc` already describes completely. If the
infrastructure grows, revisit; do not pre-pay.

**Dashboard-only configuration.** Zero files, and zero reproducibility. The
deployed state becomes unreviewable, the kill switch state becomes a rumor,
and "what changed?" becomes unanswerable. Rejected for everything except
emergency actions, which are then reconciled into code.

**GitHub Actions deployment by default.** Possible, documented as an option in
[operations.md](../operations.md#updating-nephele), and not enabled. CI deploy
means a Cloudflare API token living in CI, trusted to replace the code that
holds the SwitchBot secret, plus trust in workflow definitions and every
action they invoke. That trade can be right for an operator who deploys often
and scopes the token narrowly; as a default for a personal credential bridge,
it expands the trusted environment to save one command a few times a year.
CI that only builds and tests, with no deploy credentials, has none of these
problems and is welcome.

**Secrets in an encrypted file in the repository** (SOPS, age, and similar).
A sound pattern for teams, and unnecessary here: there is one operator, one
deployment, and a password manager already in the loop. An encrypted secrets
file would add key management to protect values that Worker secrets and the
password manager already hold, and would put ciphertext of account
credentials in a public repository for no operational gain.
