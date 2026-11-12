# Approval/question answering + Host+Client plugin packaging — evidence note

Can a paired phone (a) answer DSH tool approvals and agent questions, and (b) how do we ship a Host+Client plugin
bundle with a desktop pairing/settings panel. Read-only research against the installed Desktop build
`C:\Program Files\DeepSeek Harness Desktop\resources\dsh\`. `pkg/...` cites are relative to
`...\resources\dsh\node_modules\@deepseek-ai\`. Live Client slot inspection timed out (no page connected), so §4
slot keys come from installed type/catalog artifacts, not an observed page.

## 1. Approval path

### 1.1 The one extension point: `approval/request` waterfall

`ApprovalService` (ctx key `approval`) exposes one host-side seam:

- Event `approval/request`, **mode waterfall**, Agent-scoped: `(this: Scoped<Agent>, req: ApprovalRequestEvent,
  next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>` — `dsh-user-approval/lib/types/types.d.ts:72-83`.
- Dispatch: `ctx.waterfall(scopeTarget(req.agent, req.agent), 'approval/request', req, () => 'unavailable')`
  — `dsh-user-approval/lib/index.js:176`. Terminal base is `'unavailable'`, so no answerer fails closed.
- Returning an outcome claims it; `next()` delegates (`cordis/lib/types/events.d.ts:70-77`). `{ prepend: true }`
  runs first (`events.d.ts:101-105`) but cannot bypass a `never` policy (checked pre-dispatch,
  `dsh-user-approval/README.md`); a throw or non-vocabulary return becomes `'unavailable'` (`lib/index.js:176`).

```ts
// dsh-user-approval/lib/types/types.d.ts:55-71
interface ApprovalRequestEvent {
  agent: Agent; toolName: string; callId?: ToolCallId
  reason?: string                  // logged WHY
  displayReason?: { en: string; [locale: string]: string } // localized presentation only
  signal?: AbortSignal
}
```

**No tool arguments** — explicit limitation (`README.md` "Known Limitations"): a mobile UI sees tool name + reason
only unless the bridge resolves the call itself. Outcomes (closed): `allowed-once | rejected | cancelled |
unavailable` (`types.d.ts:26`, `lib/index.js:30-35`); no allow-always/revocation. Callers: tools pipeline maps
`ask` one-to-one and passes `signal: exec.signal` (`dsh-tools/lib/index.js:3535-3583`, request at `:3551-3558`);
sandbox escalation builds reason/`displayReason` (`dsh-sandbox/lib/index.js:99-123`). Policy is per-session
`ask`/`never` via `setPolicy` (`lib/index.js:98-109`), also written by presets
(`dsh-permission-presets/lib/index.js:223,297`).

### 1.2 Timeouts and cancellation

**No approval-specific timeout exists.** Only two bounds: `signal` abort ⇒ `'cancelled'` immediately, late answer
discarded (`lib/index.js:174,177-188`; `lib/types/index.d.ts:84-88`); policy `never` ⇒ immediate `'rejected'`
before dispatch (`lib/index.js:175`). Practical bound is the tool call's signal (user cancel / turn abort / timeout
policy). Audit: `approval/asked` + `approval/decided` on the requesting session, requiring an **open turn** or the
caller throws (`lib/index.js:49-56,128-144`; event types `types.d.ts:37-51`).

### 1.3 What the Web UI does, and the owner-only constraint

`API_REMOTE_FORWARDED_EVENTS` allowlists `{event:'approval/request', mode:'waterfall'}`
(`dsh-api-remotes/lib/index.js:27-29`); the Host BFF registers a listener per Client stream (`:165-175`,
`forwardWaterfall` `:233-250`). The Gateway:

- creates pending events only for **owner** peers — `answers: peer.principal.kind === 'owner'`
  (`dsh-api-gateway/lib/index.js:1011`; `$events` requires `interactions === 'answer'`, `:980-1025`);
- **fans one pending waterfall to every answering owner client** (`:1105`), settles on the **first**
  `$events/result` (`:1115-1125`) (late answers dropped), then pushes `{type:'cancel', eventId}` to the remaining
  deliveries so their panels close (`:1144-1155`); non-owner `$events/result` is refused (`:962-970`).

Browser side: `ctx.remote.$on('approval/request', (request, next) => ...)`
(`dsh-client-ui-approval/lib/client.js:355`), composer takeover (`:344-354`), one pending lock with
`answer/delegate/abort` (`:200-251`), returns `allowed-once` or `rejected` only (`:257-271`).

**Owner-only, precisely** (`dsh-api-remote-access/README.md:84`): non-owner `$events` streams receive only
policy-allowed broadcast emit frames — never waterfall frames — and cannot post `$events/result`; ordinary Remote
methods remain callable subject to `remoteAccess.decide` (`dsh-api-gateway/lib/index.js:1175-1190`). It blocks
*Peers*, not **Host plugins**: a plugin's own `ctx.on('approval/request', ...)` answerer lives in the owner plane.
Shipped precedent: `dsh-acp/lib/index.js:1158-1181` forwards approvals over ACP and returns
`allowed-once|rejected|cancelled`, or `next()` for agents it does not own.

| Bridge | Mechanism | Owner-only impact |
|---|---|---|
| **B1 native owner client** | phone authenticates as owner browser/API peer, opens `$events`, answers like the shipped UI | Needs owner: `browserPeer` is owner + `interactions:'answer'` (`dsh-client-connection/README.md:49`); `/connect?token=...&interactions=answer` mints an owner API peer. Race/cancel handled already (§1.3). |
| **B2 plugin answerer** | Host plugin prepends an answerer forwarding to the phone over its own transport | No Peer involved; phone is just a socket client, owner-only fully bypassed. |

B1's catch: `dsh web --host 0.0.0.0` is rejected (one concrete interface literal only,
`dsh-host-webserver/README.md:33-39`), non-loopback authorities need `--trusted-host`
(`dsh-web-app/README.md:65-79`), the token re-mints per process and the cookie is authority-bound 30 days
(`dsh-client-connection/README.md`). The Desktop GUI stays loopback, so B1 needs a user config change; B2 doesn't.

### 1.4 Questions (separate seam)

Answerer `user-questions/request`, same Agent-scoped waterfall (`dsh-user-questions/lib/typert.host.js` events;
dispatch `lib/index.js:326-327,681`), Web UI via `ctx.remote.$on('user-questions/request', ...)`
(`dsh-client-ui-user-questions/lib/client.js:1932`). Blocking `ask()` waits indefinitely; opt-in `mode: timed`
returns `{pending:true, callId}` at the deadline and the question **stays answerable**
(`dsh-tool-ask-user/README.md`; `dsh-user-questions/lib/index.js:613-640`, `TimedQuestionWait` `:308-373`). The UI
settles the waterfall with `ASK_TIMED_OUT` and later answers a *continued* question through RPC
`userQuestions/answer(agent, callId, answer)` (`dsh-client-ui-user-questions/lib/client.js:370-402`; descriptor
`dsh-user-questions/lib/typert.host.js`), claiming a live wait with stream RPC `attachWait`. Shape:
`{answers:[{id, selected[], custom?}]}`. So approvals have **no answer RPC at all**; questions have one but only for
continued/timed-out calls. A live answer needs an owner client or a plugin answerer.

## 2. Verdict: feasible — recommended design

**Product path = B2; B1 as an optional "full client" mode.** B2 needs no webserver rebind, no owner-peer
assumption, no Typert codegen, and copies the shipped ACP technique:

```js
export const inject = ['webServer', 'approval']
export function apply(ctx, config) {
  const bridge = createBridge(ctx, config)          // own node:http(s) listener, device registry, tokens
  const dispose = ctx.on('approval/request', function (req, next) {
    if (!bridge.shouldClaim(req)) return next()     // unpaired / disabled / foreign agent
    return bridge.askPhone('approval', req, req.signal)
      .then((outcome) => outcome ?? next())         // timeout/decline -> delegate to desktop panel
      .catch(() => next())                          // never throw: a throw fails closed
  }, { prepend: true })
  ctx.effect(() => dispose, 'mobile-bridge: approval answerer')
}
```

1. **Observe `req.signal`** — abort ⇒ settle `'cancelled'` and withdraw the phone prompt (`lib/index.js:174`).
2. **Own timeout** (`config.approvalTimeoutMs`, e.g. 30–60 s); the seam never times out, so a silent phone stalls
   the turn until the tool call is cancelled. On timeout `next()`.
3. **Never `next()` and answer both.** Calling `next()` starts the desktop's forwarded event; if we then return our
   own outcome the Gateway pending event is orphaned (no `cancel` frame) ⇒ stale desktop panel whose answer is
   silently dropped. Phone-first, delegate on timeout.
4. **Narrow claim**: paired device online + enabled + agent owned by this bridge (mirror `dsh-acp`'s `ownedRecord`
   filter, `dsh-acp/lib/index.js:1121-1124,1158-1161`); otherwise `next()` immediately.
5. `'unavailable'`/throw denies the tool — the bridge must never throw. Forward only `allowed-once`/`rejected`;
   `'cancelled'` only for aborts.

Double-settle cannot happen through the seam (we are sole claimant) but can race the desktop UI at the timeout edge —
drop the late response. Questions use the same pattern (return `AskUserQuestionAnswer`) but have no timeout outside
`timed` mode. **Approval context**: since requests carry no args, attach the matching `tool/call` from
`req.agent.session` by `callId`, plus `sandbox/mode` and policy — otherwise phone approval of an escalation is
uninformed (verify the exact session accessor at build time).

**B1 alternative**: the app opens the GUI URL with the launch token (or a WebView), becomes an owner answering
client, and gets approval+question panels, first-answer-wins and cancel frames for free — requires a LAN-reachable
listener and exposes the whole GUI; cheap demo, not the shipping default.

## 3. Notification feasibility

- **No outbound push/webhook is installed**: no `dsh-webhook*` package. `webhookRuntime` appears only in the
  generated catalog as an **inbound** rule runtime, "Session creation is the only built-in action"
  (`dsh-tool-cordis/lib/types/api-catalog.js:3592-3618`). `dsh-schedule`/jobs schedule work inside DSH sessions,
  not devices.
- Plugin-owned channels: `ctx.webServer.register({kind:'exact'|'prefix', path, handler})` and
  `registerUpgrade({path, handler})` for SSE/WS (`dsh-experimental-inspector/lib/index.js:2422-2446,2461-2469`);
  that server has **no auth of its own** (`dsh-host-webserver/README.md:59-65,130`), so the plugin either runs its
  own `node:http(s)` listener (required while the GUI stays loopback) or uses
  `ctx.connection.fetch.register({...})` for an authenticated owner-only route (`inspector:2386-2391`). The pairing
  payload can reach the client panel via a `webserver/index-inject` global `{kind:'global', name, value}`
  (`inspector:2407-2413`).
- **Background wake needs a relay** (FCM, or self-hosted ntfy/UnifiedPush): push carries a redacted notice only,
  then the app opens the authenticated bridge socket (a foreground app can hold the socket with no relay).

## 4. Packaging plan (Host + Client in one bundle package)

```
dsh-mobile-bridge/
  package.json         cordis.patch.yml   index.js   client.js
  locale/en.json       locale/zh.json     icon.svg
```

- `package.json`: bundle patch + `dsh.client`; `index.js`: Host `apply(ctx, config)`, answerer, own listener,
  pairing registry; `client.js`: `__ModuleLoader__` factory + `settings.section` panel; locale files carry
  `meta.title`/`meta.description`; `icon.svg` is original artwork, <=256 KiB, inside the package.

```json
{
  "name": "@local/dsh-mobile-bridge",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./index.js", "./client": "./client.js",
                "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
  "files": ["index.js", "client.js", "cordis.patch.yml", "locale/*.json", "icon.svg"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "immediately": true,
                "inject": ["@deepseek-ai/dsh-client-locale",
                           "@deepseek-ai/dsh-client-ui-settings",
                           "@deepseek-ai/dsh-client-ui-settings-general"] }
  }
}
```

- `dsh.bundle.patch` marks a bundle (`references/host-plugin.md:3,16`; cf.
  `dsh-experimental-voice-input-bundle/package.json`); `dsh.client.*` matches the template and
  `dsh-experimental-inspector/package.json`. `dsh.client.inject` names **client packages** to load first (the slot
  owner), not service keys.
- Declare **no dependencies**: shipped packages resolve from the dsh installation (`host-plugin.md:51`); vendor or
  hand-write the QR encoder in `client.js` instead of adding an npm dep. A package-root `icon` beats `./icon`
  (`host-plugin.md:51`). Avoid `export const Config` (schemastery resolution from a linked out-of-tree dir is
  unverified); validate `config` defensively in `apply()`.

`cordis.patch.yml` (dialect from `templates/decoration/cordis.patch.yml`; a matching override replaces the **whole**
`config`, so restate every key, `host-plugin.md:3`):

```yaml
- insert:
    - id: mobile-bridge
      name: '@local/dsh-mobile-bridge'
      config: { enabled: true, listenHost: 192.168.1.23, port: 38471, approvalTimeoutMs: 45000 }
```

One row mounts the Host `index.js`; the browser loads the same package's `./client`.

**Host half**: `export function apply(ctx, config)` + optional `export const inject = [...]`
(`host-plugin.md:59-64`); register everything with `ctx.effect`/`ctx.on` and return cleanup. Consume approval
opportunistically (`ctx.get('approval')` may be undefined — same degrade as `dsh-tools/lib/index.js:3536-3543`).
Pairing: per-device random token, stored hash, constant-time compare, revoke; QR payload `{url, token, host, port,
fingerprint}`. Never install plugins from inside the plugin.

**Client half** (`templates/decoration/client.js:1-22`): `window.__ModuleLoader__.load({ id, factory })`; the factory
returns `{ inject, apply(ctx) }`, gets React via `require('react')`, stays side-effect free, registers resources in
`apply` with `ctx.effect`, and routes text through the locale service (`references/ui-plugin.md:7-13`).

| Slot | Kind/scope | Options | Source |
|---|---|---|---|
| `settings.section` | list/root | `id` (required), `order`, `label` string or thunk (re-read per projection) | `dsh-client-ui-settings/lib/types/client/contract/slots.d.ts:73-77`; catalog `dsh-cordis-client-runner/lib/client.js:5291-5343` |
| `settings.plugins.tab` | list/root | `id`, `order`, `label` | catalog `:5285-5290` |
| `settings.general.item` | list/root | `id`, `order` (row draws its own label) | slots.d.ts:106-124 |
| `plugins.item`, `plugins.bundle.config`, `plugins.row.config` | list / keyed, root | bundle config belongs in `plugins.bundle.config`; `plugins.item` is occupied by official pages | `dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts:143-169` |

```js
return { inject: ['slots', 'locale'], apply(ctx) {
  const NS = 'mobile-bridge'
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'mobile-bridge: i18n')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'mobile-bridge', order: 60, label: () => t('nav'),
  }, PairingSection))
}}
```

Same shape as `dsh-client-ui-settings-plugins/lib/client.js:201-215`. `settings.section` exists while the Settings
shell (`sidebar.settings` entry) is mounted — hence the `dsh.client.inject` list; the section receives `{close}`
owner props (`slots.d.ts:154-157`). Panel data: fetch the plugin's `/dsh-mobile/state` for the live device
list/revoke, seed the QR from the same route (or an index-injected global, `inspector:2407-2413`), and refuse
non-owner requests with `ctx.connection.requestRejection(req)` (`inspector:2464-2469`).

**Locale/icon checklist** (`host-plugin.md:31-55`): `locale/en.json` + `zh.json` with `meta.title`/`meta.description`
(Plugin Manager reads them without activating — see `dsh-experimental-voice-input-bundle/locale/en.json`; never
leave template copy). Export and `files` must include `./locale/*.json` and `./icon`; a linked directory install
bypasses `files`, so check the directory itself. Icon: original/redistributable, SVG/PNG/JPEG/WebP, <=256 KiB, inside
the package (no absolute paths, URLs, or escaping symlinks). Client dictionary via `ctx.locale.register(NS, {en, zh})`
with matching key sets.

**Install (not executed here)**: `plugin_manager action=install_bundle target=<absolute package dir>` installs and
selects the bundle; it needs `danger-full-access` approval, and `approvedBuilds` only after explicit user approval of
reported build scripts. Success is `application: applied` (+ `warnings`), not logs; confirm the row with
approval-free `cordis_inspect_query`, then the live slot occupant. A new client bundle needs a page refresh (client
HMR only live-updates while `pnpm run dev:web` runs from a source checkout). Approvals are disabled in this session,
so nothing was installed.
## 5. Risks / unknowns

1. **No seam timeout** — the bridge must own one, else a lost phone stalls a turn until cancel.
2. **Claim ordering** — a prepended answerer hides requests from the desktop UI; mirroring leaves a stale panel (no
   `cancel` frame). Use phone-first + delegate-on-timeout. **Fail-closed**: a throw/`'unavailable'` denies the tool,
   so swallow all bridge errors and delegate.
3. **No args in approvals** — attach the session `tool/call` for `callId` and show policy/sandbox mode, or restrict
   copy to an "allow once" confirmation; an uninformed mobile approval is unsafe.
4. **Owner-only holds** — don't design around a non-owner peer answering waterfalls
   (`dsh-api-remote-access/README.md:84`); B1 needs a true owner peer, B2 needs nothing from the peer model.
5. **Security** — QR/pairing secrets, revocation, optional TLS, redacted push payloads, bind only the configured
   interface (a non-loopback listener exposes unprotected routes, `dsh-host-webserver/README.md:130`).
6. **Internal surfaces + unknowns** — `approval/request`, slot keys and the client loader are product internals, not
   a stable ABI: pin the DSH build and re-verify after upgrades. Verify at build time the session API for the
   pending `tool/call`, `schemastery` resolution for an out-of-tree bundle (avoid `Config`), whether a non-repo
   client bundle can declare `external` runtime imports (`ui-plugin.md:9`), Android WS without a relay, and the live
   slot occupants (unverified this session).
