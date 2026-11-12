# @local/dsh-remote · 手机遥控（桌面插件 MVP)

DSH Desktop 的 Host 插件：在局域网内以 HTTPS/WSS 提供 `/v1` 协议，让 Android
平板配对后查看会话、收发消息、应答工具审批。协议见 `docs/03`，设计见 `docs/04`。

## 启用与配对

1. 安装 bundle：`plugin_manager install_bundle` 指向本目录（Lead/用户显式操作）。
2. 设置 → **手机遥控**：确认监听地址、证书指纹短码；点「开始配对」得到 6 位配对码
   （`pairConfirm: auto` 时窗口自动轮转，120s 有效）。
3. 手机 App 扫码/输入配对码 → 插件把设备公钥写入
   `%USERPROFILE%\.dsh-desktop\dsh-remote\devices.json`（角色默认 `approver`）。
4. App 用设备私钥签名 WS challenge 后执行 `session.list / session.open / ...`。

数据目录：`$DSH_HOME/dsh-remote/`（TLS 证书、设备表、`pairing.json`）。

## 本地联调（假 Pad）

```powershell
node test/dev-client.mjs --host 192.168.3.30 --port 52490 --prompt "跑一下测试" --listen-ms 8000
```

未传 `--code/--nonce` 时自动读取 `pairing.json`；会在配对后完成
health → pair → WSS auth → session.list → session.open，并打印所有帧；
`--answer-approval allow|deny` 可应答收到的审批请求。

## 测试

```powershell
# 本沙箱禁止 node --test 的 spawn，使用单进程模式：
node --test --test-isolation=none 'test/*.test.mjs'
# 或逐个：
node test/ws-codec.test.mjs
```

## 未验证项 / 注意事项

见 [GAPS.md](./GAPS.md)：DSH 事件与 waterfall 作用域、openssl 不可用时的自签回退、
`sinceSeq` 回放窗口、MVP 未实现 `/v1/upload`、面板策略仅运行时生效等。
