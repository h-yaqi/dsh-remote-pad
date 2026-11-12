# GAPS — unverified DSH API details, deviations, and install notes

This file lists everything the implementation could **not** prove against the live
`0.2.1-rc.2` Host, plus the deliberate MVP deviations from `docs/03`/`docs/04`.
The code is defensive around each item: a capability probe or a graceful
degradation rather than a hard assumption.

## 1. Host API details not verified live

| # | Assumption in code | Source / mitigation |
|---|---|---|
| 1 | `ctx.typertGateway` is a Cordis service named `typertGateway` with `invoke({namespace,method,args,peer,signal})` and `stream(...)` returning `Promise<AsyncIterable>`. | Verified from `dsh-api-gateway/lib/types/types.d.ts` + `dsh-base/cordis.patch.yml` (`id: typert-gateway`). **Not executed live.** The plugin resolves it lazily (`ctx.get('typertGateway')`) and reports `degraded:true` + `VERSION_UNSUPPORTED` on data methods when absent. |
| 2 | `session/list` wire parameter is `_request` (others are `request`). | Verified from generated `dsh-api-session-controller/lib/typert.remote-client.d.ts`: `list: (_request: SessionListRequest, signal?)`; `follow/page/projections/prompt/cancel: (request, signal?)`. If a DSH upgrade renames them the gateway returns `gateway/arguments-invalid` → protocol `INVALID_ARGUMENT`; fix only `host/adapters/session-api.js`. |
| 3 | `session/follow` opens with `{type:'snapshot', header, cursor, records, hasMore, projections, assistantStream?}`, then `{type:'event',event}`, then `{type:'assistant-stream',frame}`. | Verified from `SessionFollowFrame` / `SessionFollowRequest` types. Live ordering is assumed; `session.open` fails with `TIMEOUT` if no snapshot within 10 s. |
| 4 | `session/list` returns no next cursor (`SessionListValue{items}`), so list filtering/sorting/pagination is in-memory. | Verified from types; live list size is assumed small (<200). `cursor` is an opaque offset the plugin mints. |
| 5 | DSH version in `/v1/health` and `ready.server.dshVersion`. | There is no verified in-process version service. Probes `ctx.get('serverInfo'|'appInfo'|'dshInfo')`, then `$DSH_VERSION`, else falls back to the tested constant `0.2.1-rc.2`. Informational only. |
| 6 | `ctx.on('session/event', (session, event))`, `ctx.on('agent/assistant-stream', ({agent,frame}))`, `ctx.on('agent/status', ({agent,status}))` with `{global:true}`. | Event names/payloads verified from `dsh-agent`/`dsh-session` type declarations and `research/session-api.md`; **not observed live**. Handlers are wrapped so a payload-shape mismatch can never crash the Host. |
| 7 | `ctx.on('approval/request', handler, {prepend:true, global:true})` receives `(request, next)` and the handler may return `allowed-once|rejected|cancelled` or call `next()`. | Request/outcome types verified from `dsh-user-approval`; `prepend`/`global` verified as Cordis `EventOptions`. Whether root scope actually receives scoped waterfalls with `global:true` is **unverified** (docs/04 §10.1 flags the same risk). Mitigation: if the listener fails to register, the plugin logs and never blocks desktop approvals (fail-open to desktop). |
| 8 | `api-session/added|removed|status` positional argument shapes. | Not declared in the type surface. The adapter has a defensive normalizer (`sessionId` string / object / second arg). Worst case: the phone misses a list refresh, never crashes. |
| 9 | `session/event` synthetic/normalized event mapping (`turn/*`, `user/message`, `assistant/message`, `tool/*`, `session/title`, `model/selection`, `approval/*`, `compaction/*`). | Event data shapes verified from `dsh-session/lib/types/types.d.ts`; unknown types map to `unknown` + `ignorable:true` and are always safe to send. |
| 10 | `ctx.connection.createPeer({principal:{kind:'owner'},interactions:'none'})` and `peer.dispose()`. | Verified from `dsh-typert-protocol` types and docs; **not executed live**. If `createPeer` is absent the plugin logs an error, registers the panel in "not running" state, and does not start the listener. |
| 11 | `ctx.connection.fetch.register({path, methods, requestBody, fetch})` with `path` below `/api`. | Verified from `dsh-client-connection/lib/types/rpc.d.ts` and the installed `floating-ball` plugin (`/api/floating-ball/snapshot`). Three panel routes are registered; failures are logged, never fatal. |
| 12 | `ctx.slots.register('settings.section', {id, order, locale, label}, Panel)` and `ctx.locale.register(NS,{zh,en})` / `ctx.locale.bind(NS)`. | Slot options (`id`/`order`/`label`) verified from `dsh-client-ui-settings/lib/types/client/contract/slots.d.ts` docs; locale pattern copied from the installed `kanban-board` plugin. **Not rendered live.** |
| 13 | Client locale detection inside the panel (`window.__DSH_LOCALE__`). | Not a documented global. Fallback language is `zh`. |
| 14 | Event payload of `session/event` is `{type, seq, time, data}` and the durable `es` is `seq`. | Verified from `SessionWireEvent`; entries missing `es` are still sent (synthetic events). |

## 2. Deliberate MVP deviations from docs/03 + docs/04

1. **TLS generation fallback.** `host/adapters/tls.js` prefers the system
   `openssl` (`--openssl` path list + `$DSH_OPENSSL` + `where`), but the sandbox
   used for development blocks `child_process` (EPERM). When spawning fails, it
   falls back to the dependency-free `host/adapters/x509.js` generator, so the
   listener always starts. On a normal desktop Host the openssl path is used.
   The SPKI SHA-256 is computed from the certificate public key either way.
2. **`pairing.json` secret mirror.** To make local E2E possible without opening
   the GUI panel, the gateway mirrors the current pairing window
   (`{host,port,spkiSha256,nonce,code,expiresAt}`) to
   `$DSH_HOME/dsh-remote/pairing.json` (mode `0600`, removed on dispose). This is
   a **local-desktop-only convenience**: the nonce+code are the same secret the
   panel/QR shows. It is deleted when the window closes (manual mode) and
   rewritten on rotation (auto mode).
3. **`sinceSeq` resume** is served from the follow snapshot window only. If the
   requested seq is older than the snapshot's oldest entry the stream fails with
   `RESYNC_REQUIRED`; the App must re-open with `sinceSeq:null`. Full
   `sessionQuery` replay is Host-only and was not used.
4. **`/v1/upload` + `/v1/blob` are not implemented.** The HTTP signature
   verifier exists (`auth.authenticateHttp`) and is tested, but the routes are
   absent, so `session.prompt` accepts only inline `text` + `image` (base64)
   parts; `blob` parts return `INVALID_ARGUMENT` (`reason:"blob_unsupported"`).
5. **QR rendering** (`host/qr.js` in docs/04) is omitted. The panel exposes the
   `dshremote://pair?...` payload as a copyable string plus the 6-digit code;
   the App can render/scan it itself.
6. **Audit sink** (`audit.jsonl`) is not implemented in the MVP; `audit.list`
   is not registered.
7. **`approvalMode` panel changes are runtime-only.** `POST
   /api/dsh-remote/approval-mode` swaps the in-process strategy; it does not
   rewrite the Cordis config document. Change the bundle config to persist.
8. **`requireDesktopConfirm`** is parsed and honoured fail-safe: when set, a
   phone `allow` is **delegated to the desktop UI** instead of granted, because
   the MVP has no panel confirmation round-trip.
9. **Port `0`** (OS-assigned) is rejected by config validation unless
   `DSH_REMOTE_TEST_ALLOW_EPHEMERAL=1` (used by the test harness).
10. **Client panel is polling** (2 s) per task-7; no SSE/QR-image route.
11. **`insecure` mode** (`tls.mode:"off"`) exists for loopback/Tailscale
   debugging only; `/v1/health` reports `insecure:true` and the App must warn.
12. No `session.queue.*`, `workspace.list`, `question.*`, `audit.*`,
    `device.list/revoke` over `/v1` in this MVP (panel-only device management).

## 3. Install / first-run notes (Lead)

1. Install the bundle from `plugins/dsh-remote/`:
   `plugin_manager install_bundle` with the directory path. `cordis.patch.yml`
   inserts row `dsh-remote` with `enabled: true` (MVP default), `port: 52490`,
   `tls.mode: auto`, `pairConfirm: auto`, `approvalMode: phone-first`.
2. On the first listen Windows shows a firewall prompt: allow **Private
   networks** for the Node/Harness process, otherwise the phone cannot connect.
   No other program may hold port 52490 (the plugin refuses to start and shows
   the error in Settings → Phone Remote; it never silently changes ports).
3. TLS material is generated under
   `%USERPROFILE%\.dsh-desktop\dsh-remote\tls\{cert,key}.pem` (825 days). If the
   profile's `DSH_HOME` differs, use that instead. Deleting the folder
   regenerates the certificate and **invalidates the pin** → every device must
   pair again.
4. Pairing window: opens automatically on start in `pairConfirm:auto` mode and
   rotates every 120 s; read the current code from the panel or
   `%USERPROFILE%\.dsh-desktop\dsh-remote\pairing.json` (contains nonce+code for
   the local E2E client).
5. Live E2E: `node test/dev-client.mjs --host 192.168.3.30 --port 52490
   [--session ses_…] [--prompt "hello"] [--listen-ms 5000]`. With no
   `--code/--nonce` it reads `pairing.json`; pass them explicitly from the panel
   when running from another machine. It pins the SPKI from the pairing
   payload/health and prints every frame.
6. Tests: `node --test` spawns child processes and fails with `EPERM` inside
   this sandbox. Run either
   `node --test --test-isolation=none 'test/*.test.mjs'`
   or each file directly: `node test/ws-codec.test.mjs` etc.
7. Uninstall: remove the bundle; the data directory is intentionally kept
   (devices/TLS/`pairing.json` is removed on dispose). Delete
   `%USERPROFILE%\.dsh-desktop\dsh-remote\` to reset everything.
