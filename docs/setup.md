# Setup

This guide takes you from nothing to an agent that can read your SwitchBot
devices, with each secret handled in a way that keeps it out of shell history,
chat transcripts, and version control. It is longer than the quickstart in the
[README](../README.md#quickstart) because the secret handling is the part
worth doing slowly.

A reminder before you start: **v0.1 was verified against a live SwitchBot
account on 2026-12-20**, on top of its mock-based test suite — but that was
one account and a few device types, not all of them (the
[README](../README.md#status) lists the exact scope). Treat your own first
deployment as a test anyway and work through
[section 8](#8-first-live-test-sequence) in order.

Throughout, `https://nephele.<your-subdomain>.workers.dev` stands for your
real Worker URL, and device IDs like `000000000000` are obviously fake
placeholders.

## 1. Prerequisites

- A SwitchBot account with at least one device, and the SwitchBot app on your
  phone. Devices that communicate over Bluetooth need Cloud Services enabled
  in the app before the OpenAPI can see them; SwitchBot's documentation calls
  this out, and a device missing from the list is usually this, not the
  bridge.
- A Cloudflare account. The Worker itself is tiny and personal read traffic is
  small; check Cloudflare's current Workers pricing and limits for the plan
  you are on rather than relying on numbers quoted in third-party guides.
- Node.js and [pnpm](https://pnpm.io/) on the machine you deploy from. The
  repository pins its toolchain expectations; if `pnpm install` complains
  about versions, believe it over this guide.
- `git`, `curl`, and `openssl` (present by default on macOS and most Linux
  distributions).
- A password manager. You are about to create a token that can read your
  home's telemetry; it needs a real home.
- An agent platform that can register a custom HTTP connector and hold a
  bearer token in a secure vault. This guide uses Muse as the running
  example, described by intent rather than by button names, so the steps
  transfer to any platform with the same capability.

## 2. Get your SwitchBot token and secret

SwitchBot's OpenAPI v1.1 authenticates with an open token plus an
HMAC-SHA256 signature keyed by a secret. Both values come from the app.

For app version **V9.0 or later**, per the official documentation at
[OpenWonderLabs/SwitchBotAPI](https://github.com/OpenWonderLabs/SwitchBotAPI):

1. Open the SwitchBot app and sign in.
2. Go to **Profile → Preferences → About**.
3. Tap **App Version** 10 times. **Developer Options** appears.
4. Tap **Developer Options**, then **Get Token**.

On older app versions the path is Profile → Preferences, then the same
10 taps; you need V6.14 or later to get a secret key at all, so updating the
app first is the simplest move.

You now have two values: an **open token** and a **secret key**. Save both in
your password manager immediately. Understand what they are: together they
grant full OpenAPI access to your account, including device commands. Nephele
only ever uses them for three read routes, but the credentials themselves are
not read-only. They go into exactly two places: your password manager and your
Worker's secrets. Never into a chat, a repository, a `.env` file you might
commit, or a command line.

Also note SwitchBot's terms, stated in the same official documentation: the
OpenAPI is for personal use, with a limit of **10,000 calls per day**, and
exceeding the limit returns an authorization error. That last detail matters
when troubleshooting later; see [operations.md](operations.md#vendor-rate-limit).

## 3. Clone and install

```sh
git clone <repository-url> nephele
cd nephele
pnpm install
```

Before deploying code that will hold your SwitchBot secret, read it. That is
not boilerplate advice here: the Worker is intentionally small, with zero
runtime dependencies, precisely so that a careful person can read the whole
thing in one sitting. Check that the upstream host is fixed to
`api.switch-bot.com`, that the route allow-list matches the
[README](../README.md#routes), and that nothing logs secret values. Run the
test suite while you are at it (`pnpm test`); the tests use mocks and never
touch the network.

Configuration lives in `wrangler.jsonc` and is the single source of truth for
the Worker name, compatibility settings, and plain variables such as the kill
switch (see [ADR 0004](adr/0004-configuration-as-code.md)). You may rename the
Worker there if you like; the name becomes part of your `workers.dev` URL.
Secrets never go in this file.

## 4. Log in to Cloudflare

Wrangler is Cloudflare's CLI for Workers, installed as a project dependency,
so run it through pnpm:

```sh
pnpm exec wrangler login
```

This opens a browser to authorize Wrangler against your Cloudflare account.
Confirm you are in the account you intend to deploy to:

```sh
pnpm exec wrangler whoami
```

If this is your first Worker, Cloudflare may walk you through choosing a
`workers.dev` subdomain during your first deploy. Pick something you are
comfortable having in a URL forever; it is not a secret, and the bridge's
security must never depend on the URL being unguessable.

## 5. Generate the bridge token and set the secrets

### Generate `NEPHELE_TOKEN`

```sh
openssl rand -hex 32
```

This prints 64 hex characters (256 bits of entropy). Save the value in your
password manager as the Nephele bridge token, then clear it from your screen
if your terminal keeps scrollback you share with anyone. Do not reuse a
password, do not shorten it, and do not generate it with anything that seeds
from the clock. The token is the only thing standing between the internet and
your device list; its entropy is the security model.

### Why secrets are typed at a prompt

Anything you type as part of a shell command is typically saved in your shell
history file, may be visible in process listings while the command runs, and
tends to get copied into notes and screenshots. `wrangler secret put` avoids
all of that when used interactively: you name the secret on the command line
and paste the value at a prompt that does not echo it into history.

So: never `export TOKEN=...` with a real value, never pass a secret as a
command argument, and never put one in a `curl` command line. The smoke tests
below show the safe pattern for the one case where you do need a token in a
request.

### Set the three secrets

```sh
pnpm exec wrangler secret put SWITCHBOT_TOKEN
pnpm exec wrangler secret put SWITCHBOT_SECRET
pnpm exec wrangler secret put NEPHELE_TOKEN
```

Paste each value from your password manager at the prompt. Per Cloudflare's
documentation, `wrangler secret put` creates a new version of the Worker and
deploys it immediately, and secret values are not visible afterward in
Wrangler or the dashboard — if you lose a value, you rotate it, you do not
look it up.

One ordering caveat: if Wrangler objects that the Worker does not exist yet,
deploy once first (section 6), then come back and set the secrets. A Worker
deployed without secrets is safe; it answers `/health` and returns
`503 not_configured` for the read routes rather than guessing.

## 6. Deploy

```sh
pnpm exec wrangler deploy
```

Wrangler prints your Worker URL, something like
`https://nephele.<your-subdomain>.workers.dev`. Note it in your password
manager entry next to the bridge token.

Deployment is manual by default, from your machine, with your interactive
login. Deploying from GitHub Actions is possible but not enabled in this
repository, because it means storing a Cloudflare API token in CI and trusting
that environment with the ability to replace the code that holds your
SwitchBot secret. The trade-off is spelled out in
[ADR 0004](adr/0004-configuration-as-code.md) and
[operations.md](operations.md#updating-nephele); make that choice deliberately
if you make it at all.

## 7. Smoke tests

Set the base URL (not a secret, fine in history):

```sh
NEPHELE_URL="https://nephele.<your-subdomain>.workers.dev"
```

For authenticated requests, read the token into a variable without echoing it
and without putting it in history. In bash or zsh:

```sh
read -rs NEPHELE_TOKEN   # paste the token, then press Enter; nothing echoes
echo                     # just to get your prompt back on a fresh line
```

Then pass it to `curl` through a header read from standard input, so the value
never appears in the command line or process list:

```sh
printf 'Authorization: Bearer %s\n' "$NEPHELE_TOKEN" | \
  curl -sS -H @- "$NEPHELE_URL/switchbot/devices"
```

(`-H @-` tells curl to read headers from stdin.) When you are done testing,
`unset NEPHELE_TOKEN` and close the terminal.

If your bridge token lives in 1Password, the 1Password CLI can inject it
without any paste at all. Store a *secret reference* — `op://` followed by
your vault, item, and field names — instead of the value, and run the request
through `op run`:

```sh
export NEPHELE_URL="https://nephele.<your-subdomain>.workers.dev"
export NEPHELE_TOKEN='op://<vault>/<item>/<field>'
op run -- sh -c 'printf "Authorization: Bearer %s\n" "$NEPHELE_TOKEN" | \
  curl -sS -H @- "$NEPHELE_URL/switchbot/devices"'
```

The reference itself is not a secret, so it is safe in shell history; `op run`
resolves it only in the child process's environment and masks resolved secret
values if they appear in output. The single quotes matter: they stop your
outer shell from expanding the variables before `op` sees them. The header
still reaches `curl` through stdin, so the value never appears in a command
line. Other password managers have equivalents; the properties to keep are
resolution at run time, no value in history or arguments, and nothing on disk.

An alternative some people prefer is a header file with tight permissions
(`chmod 600`, outside the repository, deleted afterward) passed as
`-H @/path/to/header`. The stdin pattern above leaves nothing on disk, which
is why this guide leads with it.

### The tests, in order

**Health, no auth:**

```sh
curl -sS -i "$NEPHELE_URL/health"
```

Expect `200` and `{"status":"ok"}`.

**No token, expect rejection:**

```sh
curl -sS -i "$NEPHELE_URL/switchbot/devices"
```

Expect `401` with code `unauthorized`. If this returns devices, stop and do
not proceed; something is deeply wrong.

**Wrong token, expect the same rejection:** repeat the authenticated pattern
with a token you make up on the spot. Expect `401 unauthorized`, with no hint
about how close you were.

**Device list:**

```sh
printf 'Authorization: Bearer %s\n' "$NEPHELE_TOKEN" | \
  curl -sS -H @- "$NEPHELE_URL/switchbot/devices"
```

Expect SwitchBot's JSON unchanged: `statusCode` 100, a `body` containing
`deviceList` (physical devices) and `infraredRemoteList` (virtual infrared
remotes). Note a real `deviceId` from `deviceList` for the next test. If a
Bluetooth device is missing, check Cloud Services in the app before debugging
the bridge.

**One device status** (replace the fake ID):

```sh
printf 'Authorization: Bearer %s\n' "$NEPHELE_TOKEN" | \
  curl -sS -H @- "$NEPHELE_URL/switchbot/devices/000000000000/status"
```

Expect `statusCode` 100 and a `body` whose fields depend on the device type —
a meter reports things like `temperature` and `humidity`, a curtain reports
things like `slidePosition` and `moving`. Status is for physical devices;
infrared remotes have no state to report.

**Scenes:**

```sh
printf 'Authorization: Bearer %s\n' "$NEPHELE_TOKEN" | \
  curl -sS -H @- "$NEPHELE_URL/switchbot/scenes"
```

Expect `statusCode` 100 and a `body` array of `sceneId` / `sceneName` pairs
(possibly empty). v0.1 lists scenes only; it cannot run them.

**Unknown route and wrong method:** a `GET` to `$NEPHELE_URL/switchbot/commands`
with your token should return `404 not_found`, and a `POST` to a real route
should return `405 method_not_allowed`. These confirm the allow-list is an
allow-list.

Anything else you see, look up by code in
[operations.md](operations.md#troubleshooting-by-error-code). Remember the
rule of thumb: 4xx, 500, and 503 are the bridge or your request; 502 and 504
are the vendor side.

## 8. First live test sequence

The core of this sequence is what verified v0.1 against a live account on
2026-12-20: health, an unauthenticated `401`, devices, status, scenes (an
empty list in that account), plus `404` for an unknown route and `405` for a
wrong method. Two honest gaps in that run: a wrong token and the kill-switch
drill in step 5 were not exercised live, so do not skip either on yours. The
full sequence is still the recommended first run for your own deployment; run
it deliberately rather than wiring the bridge straight into an agent and
hoping:

1. **Health.** `GET /health` returns `200 {"status":"ok"}`. This proves the
   Worker is deployed and the kill switch is off, and nothing more.
2. **401.** An unauthenticated `GET /switchbot/devices` returns
   `401 unauthorized`, and so does a wrong token. Authentication is verified
   before any real credential is exercised.
3. **Devices.** The authenticated device list returns `statusCode` 100. This
   is the moment signing is proven against the real API: if the HMAC, headers,
   or timestamp handling were wrong, this is where it shows up, most likely as
   `502 vendor_auth_error`. Compare the list with the app; note any device
   that is missing (Cloud Services) or named differently than you expected.
4. **Status, scenes, and the allow-list.** Read one physical device you can
   physically verify — a meter in the room you are sitting in is ideal — and
   check the values against the app or the device itself. Note which fields
   your models actually return; SwitchBot's status fields vary by device type
   and firmware, and the [agent skill](../skills/nephele/SKILL.md) is written
   to expect that variance rather than a fixed schema. Then list scenes
   (`statusCode` 100, possibly an empty array) and confirm that, with your
   token, an unknown route returns `404` and a wrong method returns `405`.
5. **Kill-switch drill.** Set `NEPHELE_DISABLED` to `"true"` (in
   `wrangler.jsonc` and redeploy, or through the dashboard; see
   [operations.md](operations.md#if-a-token-leaks) for both paths and which to
   use when). Confirm `/health` now returns `503 bridge_disabled` and the read
   routes refuse even with a valid token. Then turn it back off and confirm
   recovery. Do this drill now, while nothing is wrong, so the first time you
   use the kill switch is not during an incident.
6. **Only then** register the connector with your agent platform.

If a step fails, stop there. The error code tells you which side of the bridge
to debug, and [operations.md](operations.md#troubleshooting-by-error-code)
lists what to check for each one.

## 9. Register the connector in your agent platform

The goal state is simple, whatever the platform calls its screens: a custom
connector that knows your Worker URL, knows the three read routes, and holds
the bridge token in the platform's secure vault so it can present
`Authorization: Bearer …` without the value ever entering a chat.

In Muse, that means creating a custom connector for an HTTP API with a
bearer credential, and entering the token only in the secure credential flow
the platform provides for that purpose. Concretely, by intent:

1. Start the platform's flow for adding a custom connector or API access, and
   give it the base URL `https://nephele.<your-subdomain>.workers.dev`.
2. When asked how the API authenticates, choose a bearer token in the
   `Authorization` header.
3. When the secure credential capture appears, paste the bridge token there —
   from your password manager, into that capture surface only. **If any step
   asks you to paste the token into a chat message, a document, or a code
   file, stop; that is the failure mode this whole project exists to avoid.**
4. Describe the connector using
   [skills/nephele/connector-template.md](../skills/nephele/connector-template.md),
   filled in with your URL (never the token), and give the agent the
   [Nephele skill](../skills/nephele/SKILL.md) so it knows the routes, the
   response shapes, the polling limits, and how to report errors.
5. Ask the agent for one read you can verify, such as listing devices or
   reading the meter you tested in section 8. Confirm the answer matches the
   app, and confirm the token appears nowhere in the conversation.

The SwitchBot token and secret are never given to the agent platform. If the
platform ever seems to need them, something has gone wrong with the setup;
the Worker is the only component that holds them.

## 10. Verification checklist

- [ ] `GET /health` returns `200 {"status":"ok"}` with no credentials.
- [ ] Read routes return `401 unauthorized` with no token and with a wrong
      token.
- [ ] Device list, one device status, and scenes all return `statusCode` 100,
      and the values match the SwitchBot app.
- [ ] With your token, an unknown route returns `404` and a wrong method
      returns `405`; without it, both return `401`.
- [ ] The kill switch has been drilled: on (`503 bridge_disabled` everywhere)
      and back off.
- [ ] `NEPHELE_DISABLED` in `wrangler.jsonc` matches the deployed state, so
      the next deploy does not silently change it.
- [ ] The bridge token exists in exactly three places: password manager,
      Worker secret, agent platform vault. The SwitchBot token and secret in
      exactly two: password manager, Worker secrets.
- [ ] No secret appears in shell history, the repository, a chat, or a
      screenshot. (Check `git status` and your history file if you improvised
      anywhere above.)
- [ ] The agent can do one verified read, and the token never appeared in the
      conversation.
- [ ] You know where [operations.md](operations.md) is, especially
      [leak response](operations.md#if-a-token-leaks).

## Write access (optional)

Everything above is the read bridge, and stopping there is a complete,
supported deployment. This section adds commands for an allow-listed few
devices, behind a separate token. Read
[ADR 0005](adr/0005-write-access.md) first; in particular, v0.2's write path
has not been verified against live hardware yet, and two vendor details are
undocumented (see the [README](../README.md#status)). Do your first live test
with someone in the room.

### Generate the write token

```sh
openssl rand -hex 32
```

A new value, not the read token reused — the bridge refuses to open writes
when both tokens are the same, and refuses one under 32 characters. Save it in
your password manager as a separate entry. The write token is write-only: it
reads nothing, and the read token commands nothing.

### Write the allow-list

`NEPHELE_WRITE_ALLOWLIST` is one JSON document naming the exact (device,
command) pairs that exist. No wildcards; an empty `devices` list denies
everything; anything the parser does not exactly understand — an unknown
type, field, or command, a command the declared type does not have, a
duplicated id — disables writes entirely while reads continue. Device ids
below are fake placeholders; take real ones from `GET /switchbot/devices`.

```json
{
  "devices": [
    { "id": "000000000000", "type": "color-bulb",
      "commands": ["turnOn", "turnOff", "setBrightness", "setColorTemperature"] },
    { "id": "02-000000000000-00000000", "type": "infrared-air-conditioner",
      "commands": ["setAll", "turnOff"] },
    { "id": "02-000000000000-00000001", "type": "infrared-customize",
      "buttons": ["Power", "Night"] }
  ]
}
```

The types are the whole vocabulary: `color-bulb` (`turnOn`, `turnOff`,
`setBrightness`, `setColor`, `setColorTemperature` — no `toggle`),
`infrared-air-conditioner` (`setAll`, `turnOff`), and `infrared-customize`,
whose buttons are named exactly as they stand in the SwitchBot app. List only
what the agent should reach: leaving `setColor` out is a real boundary, not a
preference. You declare each device's type; a declaration that does not match
the hardware is answered by the vendor's own type error.

The list is a Worker secret rather than a committed file because device ids
are account-specific and this repository is public — a compromise recorded in
ADR 0005. Keep the canonical copy in your password manager, where its history
is kept; that entry is your diff.

### Set the write secrets

Interactively, as in section 5:

```sh
pnpm exec wrangler secret put NEPHELE_WRITE_TOKEN
pnpm exec wrangler secret put NEPHELE_WRITE_ALLOWLIST
```

If your password manager can inject secrets into a command's environment —
1Password's `op run` is one example — the allow-list never has to be pasted
anywhere. Keep references, never values, in an env file:

```sh
# nephele.env -- references only, safe to keep with your checkout
NEPHELE_WRITE_TOKEN=<redacted>
NEPHELE_WRITE_ALLOWLIST=<redacted>
```

```sh
op run --env-file=nephele.env -- sh -c \
  'printf %s "$NEPHELE_WRITE_ALLOWLIST" | pnpm exec wrangler secret put NEPHELE_WRITE_ALLOWLIST'
op run --env-file=nephele.env -- sh -c \
  'printf %s "$NEPHELE_WRITE_TOKEN" | pnpm exec wrangler secret put NEPHELE_WRITE_TOKEN'
```

Adapt the vault, item, and field names to your own; the point is that the
values travel from the password manager to Wrangler's stdin without entering
shell history, a file, or a chat.

One local-development quirk, documented by Cloudflare: because
`wrangler.jsonc` declares `secrets.required`, undeclared keys in `.dev.vars`
are ignored by `wrangler dev`, so the optional write secrets will not load
from a local file. Deployed secrets set with `wrangler secret put` are
bindings regardless. To exercise writes locally, use a local-only copy of the
configuration without the `secrets` block; do not add the write secrets to
`secrets.required`, which would make every read-only deployment fail
validation.

### First live write test

In this order, with the devices in sight, stopping at the first surprise.
Present tokens the same safe way as the smoke tests in section 7 — from the
password manager into the request, never typed into a command line.

1. **Refusals first.** The read token on
   `POST /switchbot/devices/:id/commands` returns `403 insufficient_role`; the
   write token on `GET /switchbot/devices` returns the same; a device that is
   not allow-listed returns `403 command_not_allowed`. None of these reaches
   SwitchBot.
2. **One bulb.** `turnOn`, then confirm with a status read; `setBrightness`
   to 50; `setColorTemperature`; `turnOff`; status again. If brightness or
   color temperature answers a vendor error with `statusCode` 190, you have
   found the undocumented parameter type the README warns about — please
   report it rather than retrying in a loop.
3. **The air conditioner, off first.** `turnOff`; then one modest `setAll`
   suited to the season, confirmed on the unit or its remote by eye; then
   `turnOff`. Infrared has no feedback: the bridge can only say the command
   was sent.
4. **One learned button.** Check the button's exact name in the app, send it
   once, and watch. Some learned remote types are not documented by the
   vendor at all; a refusal here is information, not a reason to resend.
5. **Drill both kill switches.** `NEPHELE_WRITE_DISABLED` = `"true"` stops
   commands (`503 write_disabled`) while reads continue; the global switch
   stops everything. Reconcile `wrangler.jsonc` with the state you leave
   deployed.

Never resend a command that answered `504 command_outcome_unknown` to see if
it works this time. It may already have executed; check the device, or its
status where one exists, and decide from evidence.

### Register the write connector

Agent platforms that hold one credential per connector need a second
connector for the write token, pointing at the same Worker and describing
only the command route. That separation is the boundary working as designed:
the read connector's credential cannot operate anything even if its client
is confused. Enter the write token only into the platform's secure capture,
exactly as in section 9, and give the agent the updated
[Nephele skill](../skills/nephele/SKILL.md), which carries the confirmation
rules.

## Where to go next

- Day-to-day running, rotation, and teardown:
  [operations.md](operations.md).
- Why it is built this way: [the ADRs](adr/README.md).
- What the agent is told: [skills/nephele/SKILL.md](../skills/nephele/SKILL.md).
