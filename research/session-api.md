# DSH Host capability layer for a remote Android client

Verified against installed packages 0.2.1-rc.2 in
`R = C:\Program Files\DeepSeek Harness Desktop\resources\dsh\node_modules\@deepseek-ai`
via `cordis_inspect_query` (Service/Event), the generated Typert faces (`lib/typert.host.js`,
`lib/typert.remote-client.d.ts`) and the `.d.ts`/README sources. Citations are `R/<pkg>/<path>:<line>`.
Anything marked **(?)** is unverified and must be re-checked before coding.

## 0. Two layers a plugin can stand on (decide this first)

1. **Host Cordis services (direct, owner authority).** A Host plugin injects `sessions`, `agents`,
   `agentLoop`, `sessionQuery`, `sessionPersistence`, `sessionProjections`, `sessionTitle`,
   `attachments`, `fileUploads`, `messageFeedback`, `agentPresets`, `commands`, `jobs`, `webServer`,
   `connection` and calls them in-process. No Remote access-control check runs; it is the same
   authority as the desktop UI. This is the recommended backend for the Android plugin.
2. **Generated Remote namespaces (`ctx.remote.<ns>` / `POST /api` + WS `/api/remote.mux`).** These
   are what the Web/desktop client uses. To Android they matter as the *wire contract* to copy
   (namespaces, payloads, streams); reusing the browser transport requires the browser/API peer
   cookie: `GET /connect?token=...&interactions=answer|none` mints an **owner** Peer + signed API
   cookie; all `/api` calls and the mux upgrade require it, plus a trusted Host header
   (loopback / listener IP / `trustedHosts`). `dsh web --host 0.0.0.0` is unsupported
   `R/dsh-client-connection/README.md:41,47,51`. A plugin that exposes its own route must own
   Android auth/TLS (see section 5).

Live delivery has three independent channels; none is a general "push everything" bus:
- `session/follow` + `session/control` + `workspace/follow` + `job.*` Remote streams (each
  generation starts with a baseline) `R/dsh-api-gateway/lib/types/stream-protocol.d.ts:4-8`.
- 28 allowlisted Host events forwarded as `$events` frames (list in section 3.5)
  `R/dsh-api-remotes/lib/types/remote-events.js:16-45`.
- Host Cordis events a plugin may subscribe directly (`session/event`, `agent/assistant-stream`,
  `agent/status`, `agent/inbox/*`, `approval/request`, `user-questions/request`, ...), section 3.6.

## 1. Capability matrix

| Need | Host plugin call (direct) | Wire endpoint & generated client signature | Live stream / events | Android render notes |
|---|---|---|---|---|
| (a) list sessions | `ctx.sessionQuery.listSessions(signal?) -> SessionRecord[]`; `readTitle(id)` `R/dsh-session-query/lib/index.js:1072,1106` | `session/list (request: SessionListRequest, signal?) => RemoteResult<SessionListValue>`; `SessionListValue{items:SessionSummary[]}`, no next cursor `R/dsh-api-session-controller/lib/types/types.d.ts:266-273` | `$events` `api-session/added \| removed \| status \| activity \| error` | Row paints `sessionId, updatedAt, running, agentAvailable, blank, cwd, parentSessionId, origin, formatStatus, projections.values.title` `...types.d.ts:159-173`; title is projection `title:string\|null` `R/dsh-session-title/lib/types/types.d.ts:70-80`; "ordered by activity" `R/dsh-api-session-controller/lib/index.js:3055-3065` |
| (a) search content | `ctx.sessionQuery.searchSessions(req)` (backend) `R/dsh-session-query/lib/index.js` abstract | `session/search (request:{query:string}, signal?) => RemoteResult<{items:{sessionId,snippet}[], hasMore}>`; limit 20, snippet max 240 code points `...session-controller/lib/types/types.d.ts:174-182,274-282` | none (query again) | **Disabled in this profile** by default: sqlite `openAt: never` so search rejects; sidebar matches titles only `R/dsh-base/cordis.patch.yml:149-161` |
| (a) live session status | `ctx.on('agent/status', {agent,status})`; `ctx.agents.list()` | `session/control (signal?) => RemoteStreamHandle<SessionControlFrame,never>` `...typert.remote-client.d.ts` (`session/control`) | `session/control`: `{type:'baseline',value:{projections:Record<SessionId,{asOfSeq,values}>}}` then `{type:'projection',sessionId,key,value,seq}` `...types/types.d.ts:551-568` | running/idle is **not** in projections: use `api-session/status(sessionId,running)`; control carries projection deltas only |
| (b) open session + transcript | `ctx.sessionQuery.readSession(id)` full log; `session.snapshotEvents()`; `ctx.sessionQuery.readSurface(id)` model surface `R/dsh-session-query/lib/index.js:1081,1168` | `session/follow (request:SessionFollowRequest, signal?) => RemoteStreamHandle<SessionFollowFrame,never>`; then `session/page (request:SessionPageRequest, signal?) => RemoteResult<SessionPage>` `...typert.remote-client.d.ts` | follow: opening `snapshot` then one `event` frame per durable event, optional `assistant-stream` frames `...types/types.d.ts:539-550` | Open follow first: its snapshot gives `cursor` (use as `throughSeq`) + newest page (default 50 messages) + `hasMore`; page backwards with `beforeSeq=first.record.event.seq`. `SessionAddress` is `{kind:'session',sessionId}` or `{kind:'subagent',parentSessionId,childSessionId,mode}` `...types.d.ts:403-412` |
| (c) send prompt | `ctx.sessionController.prompt(req, signal)`; lower level `agent.followup(msg)` / `agent.steer(msg)` `R/dsh-api-session-controller/lib/index.js:925-966` | `session/prompt (request:SessionPromptRequest, signal?) => RemoteResult<{accepted:true}>`; `SessionPromptRequest{requestId,sessionId,mode:'queue'\|'steer',content:PromptContentPart[],clientTimeZone?}` `...types/types.d.ts:331-344` | durable `user/message` event, `agent/inbox/inserted` then `claimed` | `requestId` is client-minted and idempotent (retry returns original accept) `...lib/index.js:927`; echo UI from `user/message`, not from `accepted` |
| (d) stream live model output | `ctx.on('agent/assistant-stream', {agent,frame})` `R/dsh-agent/lib/types/runtime-types.d.ts:106-137` | `session/follow` with `assistantStream:true` (opt-in, non-durable, cursorless) `...types/types.d.ts:481-486`; item payload is a `SessionAssistantStreamFrame` wrapping `StreamChunk` | frames `start/chunk/end`; chunks `text-delta`,`reasoning-delta`,`tool-call-delta`,`block-start/end`,`usage`,`finish` `R/dsh-llm/lib/types/types.d.ts` (StreamChunk) | Transient: never persist; on reconnect the snapshot's `assistantStream.activeAttempt.stream` is the compacted stand-in. Durable truth = `assistant/message.data.stream: AssistantStreamRecord[]` |
| (d) tool activity | Host events `session/event` (`tool/call`,`tool/result`) + `tool/ptc-dispatch*`; `ctx.tools.get(name)?.presentCall/presentResult` for rich cards `R/dsh-tools/lib/types/index.d.ts:182,190` | inside `session/follow`/`session/page` events only; **no separate Remote** | `tool/call` then assistant-stream `tool-call-delta` (live args) then `tool/result` | `tool/call{callId,name,arguments:JSON-string}`; `tool/result{message:ToolResultMessage(content:ContentBlock[],isError?),error?,meta?}`; `meta` is the tool's replayable `presentationMeta` `R/dsh-tools/lib/types/types.d.ts:21-28`. The Remote controller "does not resolve a Tool definition, run a presenter, or attach UI data" `R/dsh-api-session-controller/README.md:30` |
| (e) interrupt/cancel | `agent.cancel({kind:'user'},{keepInbox:true\|false})` `R/dsh-agent/lib/types/runtime-types.d.ts:31-39,151-157` | `session/cancel (request:{sessionId}) => RemoteResult<{accepted:true}>` (live only; `session/not-found` when not attached) `...types.d.ts:365-372`; subagent: `subagents/interruptByParent(childSessionId,parentSessionId,'continuable')` | `turn/end{reason:{kind:'aborted',reason:{kind:'user'}}}`, `agent/status` idle, `assistant/message.interrupted?` | Remote cancel always keeps the inbox `...lib/index.js:1061-1067`; discard the queue via `session/updateQueue {kind:'remove'}` per item |
| (e) answer queued msg | `agent.inbox.nextTurn/nextStep`, `inbox.replace/remove`, `agent.steer(msg)` `R/dsh-agent-loop/lib/types/inbox.d.ts:38-98` | queue read: projection key `inbox` (`'next-turn'`,`'next-step'`: UserMessage[]); mutate: `session/updateQueue (request:{sessionId,itemId:MessageId,action}) => RemoteResult<{accepted:true}>`, action `{kind:'edit',content:TextBlock[]} \| {kind:'remove'} \| {kind:'steer'}` `...types.d.ts:149-158,355-364` | `inbox` projection update; `agent/inbox/inserted\|claimed\|discarded` | `steer` allowed only for a **next-turn** item while `agent.status==='running'`, else `session/steer-unavailable`; edits are text-only `...lib/index.js:1004-1050` |
| (f) send image | `ctx.attachments.admitPromptContent(parts)`, `saveImage` | part `{type:'image',mediaType:'image/png'\|'jpeg'\|'webp'\|'gif',data:base64,name?}` in `session/prompt` `...types.d.ts:79-90` | `user/message` carrying `ImageBlock{attachment:ImageAttachmentRef}` | Limits come from projection `imageLimits`; shipped defaults 20 MiB/image, 20 images/message, 200 MiB/message, 64 MP, 8192 px `R/dsh-attachment-local/lib/index.js:973-977,999` (`DEFAULT_MAX_*`). Model must accept image input or `session/attachment-invalid` `...session-controller/lib/index.js:937-941` |
| (f) send file | `ctx.fileUploads.uploadStream({sessionId,data,name})` `R/dsh-client-file-upload/lib/index.js:214` | `fileUploads/upload (agentId:SessionId, request:{data:base64,name?}, signal?) => {receiptId,file:{attachmentId,name,bytes}}` `...typert.remote-client.d.ts`; or streaming `POST /api/session/uploadFileBinary?sessionId=&name=` (`application/octet-stream`) `R/dsh-client-file-upload/lib/types/protocol.d.ts:2` | prompt part `{type:'file',receiptId}` then `user/message` `FileBlock` | Receipt is Agent-scoped and bound to one `requestId`; retire on queue remove `...session-controller/lib/index.js:942-951,1041-1045` |
| (f) read attached image | `ctx.attachments.readImage(ref)` | `session/attachment (request:{sessionId,attachmentId}) => {attachment:ImageAttachmentRef,data:base64}` `...types.d.ts:345-354` | none | Only images proven referenced by that session log; **files have no download endpoint** (section 4) |
| (g) model pick | `ctx.agentDefaultModel.currentSelection()/saveSelection()`; `ctx.llm.resolveModelInfo` | `session/modelCatalog () => ModelCatalog{default,routableProviders,groups[{id,name,models[{id,name,description?,reasoning?}]}],failures[]}`; `session/selectModel (request:{sessionId,provider,model,reasoningEffort?}) => {selected}` `...types.d.ts:91-148,301-308` | projection `modelSelection {lastUsed,next}` `...types.d.ts:97-110`; event `model/selection` | selectModel resumes the Session first, saves the default in the background. Non-routable provider gives `session/model-unavailable` |
| (g) preset pick | `ctx.agentPresets.resolve/mount`; `presetForSession` | `agentPresets/list () => {presets:[{id,isDefault,name?,description?,broken?}]}`; `agentPresets/read (agentPreset) => {content}`; `agentPresets/select (agentId:SessionId, agentPreset) => string` `R/dsh-agent-preset-registry/lib/types/types.d.ts:3-33` | event `agent-preset/selected`; projection `agentPreset:string\|null` | Must be a **blank** session or `agent-preset/locked`; create with `session/create {workspaceId?\|cwd?,sessionId?,agentPreset?}` `...types.d.ts:283-300` |
| approval (needed for mobile) | `ctx.on('approval/request', (req,next) => outcome)` (waterfall answerer) `R/dsh-user-approval` | none (no Remote namespace); the Web UI answers over the forwarded **waterfall**, which only an owner answering peer receives | `$events` `approval/request` (`waterfall`) | A Host plugin can answer on Android's behalf and return an `ApprovalOutcome`; a non-owner Peer never receives waterfalls `R/dsh-client-ui-approval/README.md:11`, `R/dsh-api-gateway/README.md:49` |
| user questions | `ctx.on('user-questions/request', ...)`; `ctx.userQuestions.answer(agent,callId,answer)` | `userQuestions/answer (agentId,callId,answer) => boolean`; `userQuestions/attachWait (agentId,callId,signal?) => stream<{remainingMs}>` `R/dsh-user-questions/lib/typert.remote-client.d.ts` | `$events` `user-questions/request`; session events `approval/asked`,`approval/decided` | `ask_user_question` card: answer buttons + countdown from `attachWait` |
| jobs | `ctx.jobs` `R/dsh-jobs-local` | `job/list (request:{sessionId},signal?)` stream `{type:'rows',jobs}`; `job/follow (request:{sessionId?,jobId,from?},signal?)` stream `opened/output/status`; `job/kill ({sessionId,jobId})` `R/dsh-api-job-controller/lib/types/types.d.ts:11-81` | `job/list` is whole-set replacement per change | Show tail bytes; `lossy:true` means a resume gap; rows are `JobView` `R/dsh-jobs/lib/types/view.d.ts` |
| terminal | `ctx.terminals.*` | `terminal/list(sessionId)`; `create(agentId,req)`; **`attach(agentId,id,signal?) => RemoteStreamHandle<TerminalFrame, TerminalInput>`** (the only bidirectional Remote here); `retain`, `rename`, `close`, `environment`, `shells` `R/dsh-api-terminal-controller/lib/typert.remote-client.d.ts` | `attach` uplink/downlink | Full xterm pipe: downlink `TerminalFrame`, uplink `TerminalInput` |
| workspace list | `ctx.workspaceRegistry.list()`, `ctx.workingDirectory.get(session)` | `workspace/follow (signal?)` stream: baseline `{items:WorkspaceView[],archivedSessionIds,pinnedSessionIds}` + `replace/upsert/remove/order/archived/pinned`; workspace mutate verbs `R/dsh-api-workspace-controller/lib/types/types.d.ts:12-25,142-177`; no `workspace/list` | `workspace/follow` | `WorkspaceView{workspaceId,path,title,sessionIds,createdAt,updatedAt}` |
| workspace files | `ctx.fs.*` | `workspaceFiles/list(workspaceFileScopeId,path)`; `read(id,path,{offset?,limit?})`; `readBytes(id,path,{range?,baseFile?})`; `stat`; `changes(id,path) => stream<{kind:'ready'}\|{kind:'change',change}>`; the scope id is a `SessionId` `R/dsh-api-workspace-files/lib/types/types.d.ts` | `changes` stream | Reads are confined to the session workspace root (`workspace-file/outside-workspace`); text pages capped by host config |
| slash commands | `ctx.commands.find/execute` | `commands/list (agentId) => CommandDescriptor[]`; `commands/execute (agentId,line,submittedAttachments,signal?) => CommandExecution\|undefined` | `commands/change` (payload-free) | `CommandExecution` may carry a file receipt for client-side rendering |
| message feedback | `ctx.messageFeedback.*` | `messageFeedback/list ({sessionId}) => {ok:true,value:{items}}`; `put ({sessionId,messageId,rating:'positive'\|'negative',note?,category?,ifVersion})`; `delete ({sessionId,messageId,ifVersion})` `R/dsh-message-feedback/lib/types/types.d.ts:54-137` | no wire event (`feedback/committed` is Host-only) - re-read after mutations | optimistic UI + version CAS (`version-conflict` returns `current`) |

## 2. Concrete TypeScript (Host plugin side; direct services, owner authority)

```ts
import type { Context } from '@deepseek-ai/cordis';
export const inject = ['sessions','agents','sessionController','sessionQuery','sessionProjections',
  'attachments','fileUploads','agentPresets'];
```

```ts
// (a) list sessions + titles, cold (never resumes an Agent)
const records = await ctx.sessionQuery.listSessions(signal);              // SessionRecord[]
const titles = await ctx.sessionQuery.readTitleSnapshots(records.map(r => r.header.id), signal);
// row: { sessionId, cwd, parentSession, origin, agentPreset, updatedAt, running, title }
const summaries = (await ctx.sessionController.list({}, signal)).items;  // SessionSummary[]
```

```ts
// (b) open a session: follow gives the cursor, page walks backwards
const ac = new AbortController();
const follow = ctx.sessionController.follow(
  { address: { kind: 'session', sessionId }, maxMessages: 50, assistantStream: true }, ac.signal);
for await (const frame of follow) {
  if (frame.type === 'snapshot') {
    cursor = frame.cursor;                                                 // use as throughSeq
    if (frame.hasMore) {
      const page = await ctx.sessionController.page({ address, throughSeq: cursor, maxMessages: 100,
        turnWindow: { minMessages: 50, minTurns: 2 } }, ac.signal);        // SessionPage
      // older: page({ address, throughSeq: cursor, beforeSeq: page.records[0].event.seq })
    }
  } else if (frame.type === 'event') {/* durable event: render */}
  else {/* frame.type === 'assistant-stream': transient token frames */}
}
```

```ts
// (c)+(f) send a prompt with one image and one uploaded file
const reqId = crypto.randomUUID() as SessionRequestId;                     // client-minted, idempotent
const upload = await ctx.fileUploads.uploadStream({ sessionId, name: 'spec.pdf',
  data: (async function* () { yield bytes; })() });                         // -> {receiptId, file}
await ctx.sessionController.prompt({
  requestId: reqId, sessionId, mode: 'queue',
  content: [{ type: 'text', text: 'summarize this' },
            { type: 'image', mediaType: 'image/jpeg', data: base64, name: 'shot.jpg' },
            { type: 'file', receiptId: upload.receiptId }],
  clientTimeZone: 'Asia/Shanghai',
}, new AbortController().signal);                                           // signal is REQUIRED
```

```ts
// (d) subscribe to live session events, tokens, status, queue, approvals
ctx.on('session/event', (session, event) => push({ sessionId: session.id, event }), { global: true });
ctx.on('agent/assistant-stream', ({ agent, frame }) => push({ sessionId: agent.id, frame }), { global: true });
ctx.on('agent/status', ({ agent, status }) => push({ sessionId: agent.id, status }), { global: true });
ctx.on('agent/inbox/inserted', ({ agent, message }) => push({ sessionId: agent.id, queued: message }));
ctx.on('approval/request', (req, next) => askAndroid(req));                  // answerer bridge
```

```ts
// (e) interrupt the active turn, then mutate one queued item
ctx.sessionController.cancel({ sessionId });                                 // keeps the pending inbox
ctx.sessionController.updateQueue({ sessionId, itemId, action: { kind: 'remove' } });
ctx.sessionController.updateQueue({ sessionId, itemId, action: { kind: 'steer' } }); // next-turn + running only
// ctx.agents.get(sessionId)?.cancel({ kind:'user' }, { keepInbox: false })   // owner-only: drop queue
```

```ts
// (g) model + preset
const catalog = await ctx.sessionController.modelCatalog();                  // ModelCatalog (no signal param)
await ctx.sessionController.selectModel({ sessionId, provider: 'deepseek-official',
  model: 'deepseek-flash', reasoningEffort: 'high' });
const roster = await ctx.agentPresets.remoteExportList();                   // AgentPresetRoster
await ctx.agentPresets.select(ctx.agents.get(sessionId)!, 'standard');      // blank session only
```

## 3. Payload schemas the Android UI must handle

### 3.1 Follow frames (wire)
```ts
type SessionFollowFrame =
  | { type:'snapshot'; header:SessionWireHeader; cursor:number;
      records:SessionHistoryRecord[];                       // each { type:'event', event:SessionWireEvent }
      hasMore:boolean; projections:{asOfSeq:number; values:Record<string,unknown>};
      assistantStream?:{ revision:number; activeAttempt?:{ attemptId:string; startedAfterSeq:number;
        turn:number; step:number; nextIndex:number; stream:unknown[] } } }
  | { type:'event'; event:SessionWireEvent }                // {type,seq,time,data,ignorable?,sourceEventSeqs?,surfaceOp?}
  | { type:'assistant-stream'; frame:SessionAssistantStreamFrame }; // start | chunk{chunk:StreamChunk} | end{outcome}
```

### 3.2 Durable session event `type` vocabulary (every name this build understands)
`turn/start, turn/end, step/start, step/end, user/message, assistant/message, assistant/attempt,
developer/message, system/message, tool/call, tool/result, tool/ptc-dispatch, tool/ptc-dispatch-start,
request/header, request/context, session/end-seed, session/title, model/selection,
compaction/start, compaction/end, compaction/prune, compaction/summary, image/offload,
agent-preset/selected, agent/inbox/spliced, approval/asked, approval/decided, approval/policy,
command/run, command/done, deliverables/presented, feedback/message-put, feedback/message-delete,
feedback/record, goal/change, hook/invoked, hook/result, job/registered, job/settled,
llm/retry, llm/retry-started, permission/preset, plan/mode, sandbox/mode, schedule/change,
subagent/catalog, subagent/descriptor, subagent/model-selection-policy, team/member,
team/message/queued, team/message/delivered, team/task, todo/write,
tool-workflow/agent-start, tool-workflow/agent-end, tool-workflow/run-start, tool-workflow/run-end,
web/deepseek-search-llm-request, working-directory/change, workspace/changes,
session-log-deepseek/delivery-accepted, session/title-llm-request`
`R/dsh-session/lib/index.js:79-141` (`KNOWN_SESSION_EVENT_TYPES`). New/unknown types may carry
`ignorable:true` - skip them, never fail.

Key `data` shapes: `turn/end{turn,reason:{kind:'completed'|'aborted'|'blocked'|'error'|'max-tokens'|'interrupted'|'forked'}}`;
`user/message:UserMessage`; `assistant/message{turn,step,message:AssistantMessage,stream:AssistantStreamRecord[],usage?:TokenUsage,interrupted?:true}`;
`tool/call{turn,step,callId,name,arguments:string}`; `tool/result{turn,step,message:ToolResultMessage,error?,meta?}`;
`session/title{title,messageSeqs,source}` `R/dsh-session/lib/types/types.d.ts:263-410`; `R/dsh-session-title/lib/types/types.d.ts`.

### 3.3 Message/content model (what to render)
`Message{ id:MessageId, content:ContentBlock[], source:{kind:'user'|'model'{provider,model}|'tool'{callId}|'system-prompt'} }`
`R/dsh-llm/lib/types/message.d.ts:123-160`. Blocks: `text{text}`, `reasoning{text}`,
`image{attachment:ImageAttachmentRef,offloaded?}`, `file{attachment:FileAttachmentRef}`,
`tool-call{id,name,arguments:string}` (+ developer-only `tool-addition`/`tool-removal`)
`R/dsh-llm/lib/types/types.d.ts:46-126`.
`TokenUsage{inputTokens,outputTokens,totalTokens?,cacheReadTokens?,cacheWriteTokens?,reasoningTokens?}`.
`ImageAttachmentRef{attachmentId,mediaType,bytes,width,height,name?,originalDimensions?}`;
`FileAttachmentRef{attachmentId,name,bytes}`.

### 3.4 Projection keys a client may receive (open string; ignore unknown)
Verified: `title` (dsh-session-title), `sessionListMetadata{blank,lastPromptAt}`, `imageLimits`,
`modelSelection{lastUsed,next}`, `inbox{'next-turn','next-step'}` (dsh-agent-loop),
`agentPreset:string|null`, `subagent`. Optional plugins contribute more keys (not enumerated here).
`R/dsh-api-session-controller/lib/types/types.d.ts:12-29`;
`R/dsh-agent-preset-registry/lib/types/types.d.ts:53-60`;
`R/dsh-agent-loop/lib/types/inbox.d.ts:12-30`;
`R/dsh-session-title/lib/types/types.d.ts:70-80`.

### 3.5 Forwarded `$events` allowlist (exact names; `(W)` = waterfall, owner answering peer only)
`agent-preset/selected, approval/request(W), api-session/activity, api-session/added,
api-session/error, api-session/removed, api-session/status, commands/change,
deepseek-account/session-expired, deepseek-account/model-sign-in-required,
credentials/record-updated, credentials/reference-updated, goal/activation-changed,
cordis/request-run, cordis/request-run-resolved, cordis/dynamic-package, cordis/dynamic-retract,
cordis/inspect-query, cordis/inspect-query-resolved, llm/adapters-updated,
permission-presets/catalog-changed, plugin-manager/changed, plugin-manager/install-log,
plugin-manager/install-state, plugin-market/changed, settings/document-updated, schedule/changed,
user-questions/request(W)` `R/dsh-api-remotes/lib/types/remote-events.js:16-45`.
Only `api-session/*` names a Session resource; every other event touches `global` (a non-owner peer
needs a `global` role) `R/dsh-api-remotes/README.md:47`. Stream framing (`ready/emit/waterfall/cancel`):
`R/dsh-api-gateway/lib/types/stream-protocol.d.ts:27-55`.

### 3.6 Host Cordis events useful to the plugin (owner scope)
`session/event(session,event)`, `session/created`, `session/disposed`, `session/flush`,
`agent/assistant-stream({agent,frame})`, `agent/status({agent,status:'idle'|'running'})`,
`agent/inbox/inserted|claimed|discarded`, `agent/error`, `agent-preset/selected(sessionId,preset)`,
`approval/request` (waterfall), `user-questions/request` (waterfall), `tools/result`.
Declarations: `R/dsh-agent/lib/types/runtime-types.d.ts:243-300`,
`R/dsh-agent/lib/types/types.d.ts:86-95`; full list via
`cordis_inspect_query platform=host provider=Event method=listEvents`.

## 4. NOT exposed / owner-only (flag these in the design)

1. **`ctx.sessionQuery` has no Remote namespace.** `readSession` (whole log), `observeSession`,
   `readSurface`, `listEvents`, `filterEvents`, `readEvent`, `traceSession/Event`, `filterSessions`
   are Host-only `R/dsh-session-query/lib/index.js:1064-1190`. Android gets transcripts through
   `session/follow` + `session/page` only; anything richer must be reshaped by the plugin.
2. **No content search in this profile.** The sqlite search backend is mounted with `openAt: never`;
   `session/search` fails and Web sidebar search matches titles/workspace names only
   `R/dsh-base/cordis.patch.yml:149-161`.
3. **No download endpoint for `FileAttachmentRef` bytes.** Only images referenced by a session can be
   read (`session/attachment`); files are metadata only, or readable via `workspaceFiles` when they
   live inside the session workspace root `R/dsh-api-session-controller/lib/types/types.d.ts:345-354`.
4. **Token streaming is process-local, cursorless, non-durable.** `assistant-stream` frames are never
   replayed; a reconnect reconstructs only the compacted `activeAttempt.stream`. Model turns from
   durable events, not chunks.
5. **No "create agent" Remote** beyond `session/create`/`session/fork`; per-agent `AgentOptions`
   (provider/model/reasoningEffort/maxTokens) are set at create time or via `selectModel`, and the
   preset is frozen after the first turn (`agent-preset/locked`)
   `R/dsh-agent-preset-registry/lib/types/types.d.ts:34-52`.
6. **Approvals/questions are Agent-scoped waterfalls.** Only an owner Peer with `interactions:'answer'`
   receives and answers them; a non-owner Android peer sees nothing `R/dsh-api-gateway/README.md:49`.
   A Host plugin answering on Android's behalf is the viable path.
7. **No product-level pairing/QR/push.** External clients authenticate with the per-process launch
   token via `GET /connect?token=...`, which mints an **owner** principal; the Host header must be
   loopback/listener-IP/`trustedHosts`; plain HTTP leaks the cookie; wildcard bind is unsupported
   `R/dsh-client-connection/README.md:41,47,51`. Android LAN access needs the plugin's own
   TLS/token/pairing or a tunnel - a design decision, not an existing capability.
8. **Agent Teams has no Remote namespace.** `ctx.agentTeams.*` methods take the calling `Agent`
   (tool-bound), so team task boards/messages are not remotely readable; only
   `subagents.prompt`/`subagents.interruptByParent` are Remote.
9. **Host-only, no Remote equivalent:** `subagents.listChildren/listDescendants`,
   `sessionTitle.rename/refresh`, `sessionPersistence.*`, `sessions.*`, `agentLoop.create/resume`.
   Remote equivalents exist for create/rename/fork only.
10. **Calling `@Remote` methods directly from a plugin is not a supported Host contract.**
    `sessionController.prompt` reads `this.ctx.invocation` (undefined means owner source) and requires
    a non-optional `AbortSignal` `R/dsh-api-session-controller/lib/index.js:3218-3230`; the other verbs
    are ordinary methods but bypass Remote validation and access policy. Prefer the service calls and
    pin a curated, versioned plugin surface for Android.

## 5. Recommended plugin surface (implementation sketch)

- Expose one authenticated WebSocket to Android: `ctx.webServer.register({kind:'prefix', path:'/mobile',
  handler})` for REST and `ctx.webServer.registerUpgrade({path:'/mobile/ws', handler})` for push; both are
  plain Node carriers `R/dsh-host-webserver/lib/types/index.d.ts:34-47,174,181`.
- Reuse DSH auth where possible (`ctx.connection.admit(req)` returns the live `PeerScope`) or mint
  per-device tokens in plugin config; never bind wildcard. `ctx.connection.createPeer({principal,
  interactions:'none'})` gives an independent in-process peer `R/dsh-client-connection/README.md:49`.
- Push model: one follow-equivalent per open session (durable events), one global subscription for
  `api-session/added|removed|status|activity|error` and `agent/assistant-stream` filtered to open
  sessions, plus projection deltas (the `session/control` equivalent). Coalesce token chunks
  (~30-60 ms) for mobile; tag every frame with `seq`/`cursor` so the client dedupes and resumes
  from `session/page`.

## 6. Uncertainty / verify before coding
- Exact `TerminalFrame`/`TerminalInput`/`JobView` shapes were not read (only their stream envelopes);
  read `R/dsh-api-terminal-controller/lib/types` and `R/dsh-jobs/lib/types/view.d.ts` first.
- Projection keys from optional plugins (goal/plan/todo/team/stats/turnOutline) are declared by those
  packages, but exact wire key names were not verified here.
- Whether every controller is enabled in a given deployment was only spot-checked: this desktop
  profile mounts session/job/terminal/workspace-files/workspace controllers
  `R/dsh-web-app/cordis.patch.yml:120-155`, with attachments/jobs/message-feedback base/web rows.
