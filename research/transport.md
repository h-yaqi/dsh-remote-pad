# DSH transport: how an external client attaches to a running Host

Research note for the Android remote-control design. Everything below is read-only evidence from the installed desktop bundle (`0.2.1-rc.2`) plus a few live probes of this machine.
Citation aliases: `NM` = `C:\Program Files\DeepSeek Harness Desktop\resources\dsh\node_modules\@deepseek-ai`; `PROF` = `C:\Users\86178\.dsh-desktop\profiles\web`. All shipped packages carry the same version `0.2.1-rc.2` (e.g. `NM/dsh-api-gateway/package.json:4`), so host and plugin must be version-locked.

## 1. Connection topology

```
                    one HTTP(S) listener on one port (loopback by default)
  +---------------+  GET /                +--------------------------------------+
  | browser shell |---------------------->| dsh-host-webserver                   |
  | (web GUI)     |  set-cookie           | exact/prefix routes + fallback seat  |
  +-------+-------+                       +-----+------------------+-------------+
          | POST /api/<endpoint>                | /api (prefix)    | fallback
          | WS /api/remote.mux                  v                  v
          |                             +-----------------+  +------------------+
          +---------------------------->| client-connection|  | frontend-static  |
                                        | bridge: trust +  |  | index = 401      |
                                        | auth -> Peer     |  | unless token/    |
                                        +--------+---------+  | cookie; assets   |
                                                 | shared     | stay public      |
                                                 v            +------------------+
                                        +----------------------------------+
                                        | api-gateway: Typert dispatch +   |
                                        | /api/remote.mux stream mux       |
                                        +----------------+-----------------+
                                                         v
                             business Remote services (session, workspace, goals, ...)
```

- One listener serves everything; there is no second API port (`NM/dsh-host-webserver/README.md:12`).
  `/api` is registered by Connection (`NM/dsh-client-connection/lib/index.js:14,1044-1058`), the SPA
  fallback seat by frontend-static, whose index path is guarded by `ctx.connection.authorizeIndex`
  (`NM/dsh-host-frontend-static/lib/index.js:87,95`).
- A **second external client type exists**: an "API Peer". `GET /connect?token=...&interactions=answer|none`
  creates an independent Peer with `{kind:'owner'}` principal, returns `302 Location: ./api/remote.mux`
  and an API cookie; the API connection defaults to `none` (no forwarded events)
  (`NM/dsh-client-connection/lib/index.js:505-540`; `NM/dsh-client-connection/README.md:51`).
  The browser shares one `browserPeer` (owner, `answer`, `lib/index.js:714`); API peers are separate
  records, one owning socket each (`lib/index.js:756-789`).
- There is **no liveshare / share / viewer feature** in the installed set. The only occurrence is a
  hypothetical future page in `NM/dsh-api-remote-access/README.md:46` ("such as a liveshare viewer page
  rendered on the owner Host"); no liveshare package, route, or config exists.
- There is no general peer-to-peer / principal-fed RPC gateway beyond Gateway+RemoteAccess. SDK
  (`NM/dsh-sdk-protocol/README.md:12`, `NM/dsh-sdk-jsonrpc-server/README.md:12`) and ACP
  (`NM/dsh-acp/README.md:2`) are **stdio** protocols that *spawn their own runtime*; they cannot attach
  to an already-running Host. So today's only way into a live Host is the web transport.

## 2. Server exposure (config that exists today)

`NM/dsh-host-webserver/lib/types/index.d.ts`:
- `host: string` (:70) - one concrete IPv4/IPv6 literal of a local interface. Loopback (127/8, ::1) keeps
  it local; any other literal exposes that network over plain HTTP unless TLS is set. Unspecified
  (wildcard) is rejected at load (`isWildcardHost`, :94; CLI: `NM/dsh-web-app/lib/startup.js:48`);
  `dsh web --host 0.0.0.0` is explicitly unsupported (`NM/dsh-client-connection/README.md:47`).
- `port: number` (:72), `0` = OS-assigned; `getOrigin()` (:167) builds the loopback URL.
- `tls?: { certFile, keyFile }` (:81) - same listener becomes HTTPS, files read once at activation; no
  cert provisioning, no redirect, no HSTS.
- `compression`, `compressionLevel`, `compressionThresholdBytes` (:83-89). No auth/origin policy at the
  carrier level: "Binding a non-loopback address still exposes unprotected routes and static assets"
  (`NM/dsh-host-webserver/README.md:130`).

Composed defaults (web bundle patch, `NM/dsh-web-app/cordis.patch.yml:179-187`): `host` = `ctx.webStartup.host ?? '127.0.0.1'`, `port` = `ctx.webStartup.port ?? 3080`, `tls` = `--tls-*`, gzip level 1. CLI flags (`NM/dsh-web-app/lib/startup.js:25,48-67`): `--host`, `--port`, `--public-url`, `--trusted-host` (repeatable), `--tls-cert`/`--tls-key` (must be paired), `--no-open`.
`--public-url` only advertises (printed URL, `DSH_WEB_URL`, runtime context) and grants **no** trust (`NM/dsh-web-app/README.md:79-83`).

Connection-level knobs (`NM/dsh-client-connection/lib/types/index.d.ts:33-46`, code `lib/index.js:1016-1018`): `trustedHosts: string[]` (exact `host[:port]` authorities beyond loopback), `cookieMaxAgeDays` (default 30), `maxRequestBodyBytes` (default 300 MiB). Runtime `allowsRemoteAuthorities`
is true only when a `trustedHosts` entry is non-loopback (`lib/types/rpc.d.ts:172`).
Gateway-level knobs (`NM/dsh-api-gateway/lib/index.js:746-748`): `websocketHeartbeatIntervalMs`
(default 2000, `:701`) and `streamInboxBytes` (default 262144, `:702`).

**What happens today (live).** `DSH_PROFILE=web`, `DSH_PROFILE_DIR=...\.dsh-desktop\profiles\web`.
The profile mounts `dsh-base`, `dsh-web-app`, two experimental profiles and two local plugins (`PROF/package.json` `dsh.profile.bundles`); `dsh-base` mounts `typert-gateway` and `remote-access`
(`NM/dsh-base/cordis.patch.yml:52-58`) and the web bundle mounts `webserver` + `connection`
(`NM/dsh-web-app/cordis.patch.yml:179,234`). So the whole gateway stack is live.
`netstat` shows the listener is `127.0.0.1:52486` **loopback-only** (PID 8052); `curl` probes return `401` for `GET /`, `GET /?token=bogus`, `GET /connect`, `POST /api` - the auth fence is active.
The Desktop app itself launches the backend as `node <dsh>/lib/bin.js web --port 0 --no-open` with an isolated `DSH_HOME=~/.dsh-desktop`, parses `dsh web: http://127.0.0.1:<port>` from stdout, loads that URL in a window, and `taskkill`s the tree on exit (Electron main script, comment block in `C:\Program Files\DeepSeek Harness Desktop\resources\app.asar`; no literal port appears in it).
Consequence: on this install the port is **OS-assigned and ephemeral**, bound to loopback, and the launch token lives only on the backend's stdout (captured by Electron). *Inferred, not executed:* I did not run `dsh --dump-config` (no `dsh` on PATH; the CLI is `NM/dsh/lib/bin.js` and running it risks touching the live profile), so the "composed config" above is read from the bundle patch files.

## 3. Auth / trust / pairing as implemented

There is **no user account, pairing code, or OAuth**. Identity is process-scoped:

1. **Launch token.** Each process mints a random token once (`lib/index.js:276,294-300`), puts it in the
   URL as `?token=` (`authenticatedUrl`, `:436-444`) and prints the tokenized URL:
   `console.log("dsh web: " + authenticatedUrl)` (`NM/dsh-web-app/lib/index.js:160-162`).
   That URL is a full owner credential - README warns to share it only with intended users
   (`NM/dsh-web-app/README.md:83`).
2. **Browser exchange.** `GET /?token=...` (exactly one token, root path only) mints an authority-bound
   signed cookie `dsh-auth-<base64url(sha256(authority))>` (`lib/index.js:277,335-336,460-489`),
   303 to clean `./`. Cookie is `HttpOnly`, `Path=/`, `SameSite=Strict`, `Secure` iff this listener is
   TLS; signing secret is the owner credential record `client-connection/browser-session` in
   `$DSH_HOME/.credentials.yaml` (`lib/index.js:273`). Lifespan `cookieMaxAgeDays` (30 d).
   `dsh web` accepts **no `Authorization` header** and query tokens only at `/` and `/connect`
   (`NM/dsh-client-connection/README.md:41-47`).
3. **API pairing/exchange.** `GET /connect?token=<launch-token>&interactions=answer|none`
   (`CONNECT_PATH = "/connect"`, `lib/index.js:19`): validates exactly one `interactions` declaration
   (`:507-515`), publishes an owner Peer via `publishPeer(interactions)` (`:781-789`), then answers
   `302` with `Location: ./api/remote.mux` and a cookie whose signed payload is version 2 with the
   `PeerId` (`:519-540`). This is the documented route "for API clients" (`README.md:51`).
4. **admit / admitConnection.** `admit(request)` runs the Host/Origin fence, then accepts either the
   browser cookie (shared `browserPeer`) or an API cookie whose Peer is still in the map
   (`lib/index.js:745-755`). `admitConnection` additionally claims socket ownership: a second socket for
   the same API peer gets **409**; releasing (socket close/failed upgrade) disposes the Peer, after which
   that cookie is refused (`:756-780`). `createPeer({principal, interactions?})` creates independent
   in-process peers (`lib/types/rpc.d.ts:197-205`); `principal` is fixed by Host code and "no wire field
   can set it" (`NM/dsh-typert-protocol/lib/types/types.d.ts:380`).
5. **Trust fence (pre-auth).** Host header must be loopback, the listener's own bind IP (any port), or a
   `trustedHosts` entry; an attached `Origin` must name the same authority; `sec-fetch-site: cross-site`
   is refused; failures are 403 before auth (`NM/dsh-client-connection/README.md:47`;
   `NM/dsh-host-webserver/README.md:130`). `trustedHosts` must be bare canonical `host[:port]`.
   Cookie attributes (`HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` on TLS) are in README:43.
6. **Owner vs non-owner.** Every shipped Peer is the owner. `PrincipalMap` has exactly one entry -
   `owner: {kind:'owner'}` (`NM/dsh-typert-protocol/lib/types/types.d.ts:363-370`) - and a scan of the
   installed `lib/` found **no package calling `remoteAccess.registerPolicy(...)`**, so all the
   role/resource machinery (`NM/dsh-api-remote-access/README.md:27-44`) is present but unused; the
   owner is never checked. Its design note and snapshot machinery explicitly anticipate non-owner
   principals, but none ships. Exact Fetch routes under `/api` answer 403 to any non-owner Peer
   (`lib/types/rpc.d.ts:128`, code `lib/index.js:830`).

## 4. Wire protocol (concrete)

Base: `http(s)://<host>:<port>`; all calls need the cookie above (browser or API). Nothing needs a pre-flight handshake or version field.

**Unary RPC** - `POST /api/<endpoint>`, `content-type: application/json`; body is the Connection envelope (`lib/types/rpc.d.ts:62-72`; client code `NM/dsh-client-connection/lib/client.browser.js:1214-1228`; server handler `lib/index.js:900-915`):

```json
// request
{"type":"client-request","rpcId":"<uuid>","method":"session/modelCatalog","payload":{"args":{}}}
// response (200; non-2xx = transport failure)
{"type":"server-response","rpcId":"<same uuid>","result":{"ok":true,"value":{}}}
{"type":"server-response","rpcId":"<uuid>","result":{"ok":false,
 "error":{"code":"gateway/...","message":"...","details":{}}}}
```

`payload` must be exactly `{"args": {...}}`, one plain object keyed by the descriptor's wire parameter names; `method` must equal the endpoint or the reply is `gateway/bad-request`
(`NM/dsh-api-gateway/lib/index.js:1460-1469,900-912`). Cancellation is a Host method parameter, not a wire field. Binary results are `multipart/form-data` with a JSON `metadata` part + byte parts (`client.browser.js:1228-1280`).

**Streams** - one WebSocket at `/api/remote.mux`
(`REMOTE_STREAM_MUX_PATH = "/api/remote.mux"`, `NM/dsh-api-gateway/lib/index.js:133`, `lib/types/stream-protocol.d.ts:4`; upgrade registered at `lib/index.js:784-820`). Text frames, one JSON message each (`stream-protocol.d.ts:126-160`):

```json
// client -> host
{"type":"open","streamId":"<uuid>","endpoint":"session/control","payload":{"args":{}}}
{"type":"item","streamId":"<uuid>","value":{}}      // uplink item
{"type":"end","streamId":"<uuid>"}                  // half-close
{"type":"cancel","streamId":"<uuid>"}
// host -> client
{"type":"item","streamId":"<uuid>","value":{...}}
{"type":"error","streamId":"<uuid>","error":{"code":"...","message":"...","details":{}}}
{"type":"end","streamId":"<uuid>"}
```

`open` payload is again `{args:{...}}`; a stream's `RemoteStream<Out, In>` second type parameter carries the client->host item type. Invalid item -> `gateway/input-invalid`; more than `streamInboxBytes`
buffered -> `gateway/uplink-overflow`; item after `end` -> `gateway/protocol` (gateway README:39).
No server `Ping` JSON frame: the Host sends WebSocket **control** Pings every `websocketHeartbeatIntervalMs` (2 s) and terminates a socket after 2 missed heartbeats (`lib/index.js:293,362-378`; README:93). Any compliant WS stack (OkHttp) auto-Pongs.
Every stream speaks for the Peer admitted at upgrade; disposing that Peer closes the socket.

**Forwarded events** - reserved internal stream `$events` (empty args payload) on the same socket.
First item is `{"type":"ready","clientId":"...","host":{"home":"..."}}`; then `{"type":"emit","event":"api-session/added","args":[...]}`, `{"type":"waterfall","event":"...","eventId":"...","agentId":"...","request":{...}}`, `{"type":"cancel","eventId":"..."}`; replies go through unary `POST /api/$events/result` with args `{clientId,eventId,outcome}` (`stream-protocol.d.ts:6-55,69-78`; `NM/dsh-api-gateway/README.md:47-49`).
Only `interactions:'answer'` Peers may open it and only owner peers receive waterfalls (`README.md:49`); the app's event allowlist is fixed at build time (`NM/dsh-api-remotes/README.md:77`).

**Endpoint namespaces visible to a client** (generated `TypertRemoteMap`, from each package's `lib/typert.remote-client.d.ts`): `session`, `workspace`, `workspaceFiles`, `terminal`, `job`, `settings`, `credentials`, `account`, `directoryPicker`, `goals`, `subagents`, `userQuestions`, `permissionPresets`, `schedule`, `commands`, `messageFeedback`, `sessionFeedback`, `pluginManager`, `pluginMarket`, `pluginInventory`, `pluginRegistryProbe`, `llm`, `sessionReferenceResolver`, `agentPresets`, `dynamicCordisRunner`, `remoteAccess`, `officeToPdf`, `speech`, `productAnalytics`, `fileUploads`, `fileReferences`, `skills` (payload shapes belong to the generated contracts; another agent covers them). Unary prefixes `agent:` (e.g. `agent:commands`) are the same endpoint set projected for Agent-scoped contexts.

## 5. Feasibility verdict

**Reusing the gateway protocol directly from Android is technically realistic but not a sanctioned, stable API.** The transport is plain JSON over one HTTP origin (no protobuf, no runtime codegen), so a Kotlin/OkHttp client can speak it. The problems are contract, not engineering:
- The gateway itself documents a non-browser path: "The ./stream-protocol export supplies the shared
  Remote stream framing and parser to native Desktop callers. These callers use the same authenticated
  WebSocket endpoint as the browser client" (`NM/dsh-api-gateway/README.md:108`; export listed in
  `NM/dsh-api-gateway/package.json`). So a native client speaking the same cookie + `/api/remote.mux`
  framing has an intended precedent, but it is still the same owner-credential contract.
- It is an internal, **unversioned** contract: no explicit protocol version, no capabilities
  negotiation, no published schema. The descriptors are built into each package at release
  (`.../lib/typert.remote-client.d.ts:1`: "Generated by @deepseek-ai/dsh-typert-generator from the Host
  FaceModel - do not edit"), and the client assembly's capability set is fixed by build-time imports
  (`NM/dsh-api-remotes/README.md:77`). Every package is pinned `0.2.1-rc.2`; a Desktop upgrade can
  change argument names/shapes with no wire-level signal. The mismatch surfaces as `gateway/input-invalid`
  or `gateway/method-unavailable`, not a version error.
- Auth is owner-only and total. The one credential (`?token=`) grants full control of the Host; there
  is no scoped token, no per-device identity, no logout API (client-connection README known limits), and
  cookie revocation requires deleting the credential record and restarting.
- Reachability is the real blocker: the listener is loopback by default, wildcards are rejected, and the
  Desktop launcher hard-codes `--port 0 --no-open` with no `--host`, so a phone cannot reach it over
  LAN as shipped. Options require a Host-side change: `--host <LAN-IP>` (or a profile patch overriding
  the `webserver` row's `host`), `adb reverse tcp:<port> tcp:<port>` / a port-forward that preserves the
  loopback Host header, or a plugin-owned listener/relay.

**The sanctioned extension path for a third-party client is a DSH plugin inside the Host, not a remote protocol.** Nothing in the installed API exposes "attach an external client" as a first-class feature; what exists is a rich in-process API a plugin can build on:
- `ctx.typertGateway.invoke({namespace, method, args, peer})` and `.stream(...)` run any Remote method
  with no socket at all (`NM/dsh-api-gateway/lib/types/types.d.ts:110-137`); `peer` is required
  (`:24`, README:33).
- `ctx.connection.createPeer({principal:{kind:'owner'}, interactions:'none'|'answer'})` provides that
  Peer (`lib/types/rpc.d.ts:197-205`); all shipped peers are owner, so access checks are bypassed.
- Plugins can add their own HTTP/WS routes (`ctx.webServer.register` / `registerUpgrade`). Shapes
  (`NM/dsh-host-webserver/lib/types/index.d.ts`): `WebRoute {kind:'exact'|'prefix', path, handler(req,res)}`
  (:34-40), `WebUpgradeRoute {path, handler(req,socket,head)}` (:42-50); both return a disposer and a
  duplicate path throws (carrier README:63-66). The carrier serves them on its one listener, so a
  plugin cannot choose its own port/TLS through this API; to expose a *separate* listener a plugin would
  have to run its own `node:http`/`node:https` server (no DSH service ships for that - inference, not
  verified in code). Such plugin routes carry no DSH auth: only `/api`, `/connect` and the SPA index are
  fenced (README:130), so the plugin owns pairing and must call
  `ctx.connection.requestRejection/admit` if it wants Connection's fence (`lib/index.js:737-744`).
  A plugin can also mint a tokenized app URL for a paired device via
  `ctx.connection.authenticatedUrl()` (`lib/types/rpc.d.ts:223`).
- Events: the plugin is in-process, so it can subscribe to the same Cordis events directly. It must
  **not** try to register a second forwarded-event source - `registerRemoteEvents` throws when one is
  already registered (`NM/dsh-api-gateway/lib/index.js:851-852`), and `api-remotes` owns it.
- For schema/version coupling, a plugin can export a live catalog to the Android app:
  `ctx.typert.local.get/list` and `ctx.typert.remotes.get/list` return the registered descriptors and
  `toJSONSchema()` projects materialized schemas (`NM/dsh-typert-registry/README.md:40-42,127`).
  This is the best available mitigation for version drift - the app is generated from the connected
  Host rather than from a fixed guess.

**What the plugin must add:** (a) a reachable listener or registered routes + pairing/token exchange; (b) an invocation adapter mapping its own messages to `typertGateway.invoke/stream` (or direct Host service calls) with a long-lived owner Peer; (c) event fan-out from Cordis listeners over its own channel; (d) its own access/authorization model, because the shipped `remoteAccess` policies are for non-owner *principal kinds* that must be added at compile time (`PrincipalMap` merge, `NM/dsh-api-remote-access/lib/types/index.d.ts:46`). It must also own connection lifetime/backoff -
`ctx.connection` exposes state and `reconnect()` but "no Connection lifecycle control" from the Remote client face (`NM/dsh-api-gateway/README.md:70`).

## 6. Risks and unknowns

1. **Version coupling (high).** Internal 0.2.1-rc.2 contract, regenerated per release, no version
   negotiation; a Desktop update can silently break generated args/endpoints. Mitigate with a
   Host-exported descriptor/JSON-Schema catalog and pin/verify the Host version.
2. **One owner credential (high).** The launch token printed by `dsh web` is total control; the cookie
   lives 30 days, there is no logout/revocation API, and over plain HTTP on a network it is
   interceptable (`NM/dsh-client-connection/README.md` known limits). Any Android pairing design that
   transports this token needs its own device identity/revocation, which the Host does not provide.
3. **Reachability is unsolved as shipped (high).** Loopback bind + OS-assigned port + `--port 0
   --no-open` hard-coded by the Electron launcher means no LAN path out of the box; wildcard binds are
   rejected; the port must be discovered (Desktop parses stdout). The plugin/relay or a profile patch
   is mandatory, and profile patches are per-installation.
4. **Multiple owner clients / `$events` (unknown).** The event source is a singleton, `hasLiveClient()`
   checks owner answering streams, and the mux is per-socket; whether a browser and an Android API peer
   can both run `$events` concurrently is not specified. Verify empirically before relying on it.
5. **Downlink backpressure (medium).** Only uplink is capped (`streamInboxBytes`); downlink writes are
   backpressure-aware but the README notes a vanished client behind a buffering proxy is detected late
   (`NM/dsh-api-gateway/README.md:93-95`). A phone on a flaky network needs resume cursors
   (`session/follow` etc.) - each domain owns replay semantics.
6. **No pairing/liveshare groundwork (low).** No non-owner principal kind or viewer page ships; the
   remote-access hooks exist but are unused, so there is no ready-made "guest" role to reuse.
7. **Environment caveats.** Findings are from the desktop bundle and static reading; I did not execute
   the Host CLI, open a WebSocket with a real API cookie, or run the Desktop's composing dump. Live
   probes confirmed only the listener (loopback, port 52486) and 401 behaviour. Interfaces marked
   "inferred" above should be re-checked on a disposable instance before being designed against.
