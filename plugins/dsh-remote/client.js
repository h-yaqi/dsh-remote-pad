/**
 * Client half of the Phone Remote bundle.
 *
 * Registers one `settings.section` page (`dsh-remote`, order 70) and polls the
 * plugin's owner-only routes (`/api/dsh-remote/state`, `/pair/open`,
 * `/pair/confirm`, `/device/revoke`, `/device/role`, `/approval-mode`) every 2 s.
 *
 * Plain JavaScript + React.createElement: no build step and no Client package
 * import beyond the shared `react` module table.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-remote',

  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const NS = 'dsh-remote';
    const STATE_URL = '/api/dsh-remote/state';
    const POLL_MS = 2000;

    const zh = {
      'nav': '手机遥控',
      'title': '手机遥控',
      'subtitle': '在 Android 平板上查看会话并应答审批。仅局域网内可用，设备以公钥配对。',
      'state.on': '已启用',
      'state.off': '未启用',
      'state.degraded': '兼容模式（部分 DSH 能力探测失败，只读能力可能被裁剪）',
      'state.listening': '监听中',
      'state.stopped': '未监听',
      'label.listen': '监听地址',
      'label.fingerprint': '证书指纹（SPKI SHA-256 短码）',
      'label.devices': '在线设备',
      'label.tls': 'TLS',
      'pair.title': '配对设备',
      'pair.hint': '点击「开始配对」后，在 App 中扫描/输入 6 位配对码；窗口 120 秒内有效。',
      'pair.open': '开始配对',
      'pair.code': '配对码',
      'pair.remaining': '剩余 {n} 秒',
      'pair.expired': '配对窗口已关闭',
      'pair.content': '配对链接',
  'pair.qr': '扫码配对',
  'pair.qr.hint': '用 Pad 上的「DSH 遥控器」扫码，或用系统相机扫二维码直接打开 App。',
      'pair.pending': '等待确认的设备',
      'pair.allow': '允许',
      'pair.deny': '拒绝',
      'pair.none': '暂无待确认请求',
      'pair.copied': '已复制',
      'pair.copy': '复制',
      'devices.title': '已配对设备',
      'devices.empty': '还没有设备配对',
      'devices.name': '名称',
      'devices.role': '角色',
      'devices.lastSeen': '最近在线',
      'devices.ip': 'IP',
      'devices.actions': '操作',
      'devices.online': '在线',
      'devices.offline': '离线',
      'devices.revoked': '已撤销',
      'devices.revoke': '撤销',
      'devices.confirmRevoke': '确定撤销该设备？之后它必须重新配对。',
      'devices.revokedHint': '已撤销，保留记录以便审计。',
      'policy.title': '策略',
      'policy.mode': '审批模式',
      'policy.mode.phone-first': '手机优先',
      'policy.mode.observe': '仅镜像',
      'policy.mode.off': '关闭',
      'policy.timeout': '审批超时',
      'policy.pairConfirm': '配对确认',
      'policy.pairConfirm.manual': '桌面确认',
      'policy.pairConfirm.auto': '自动通过（自用）',
      'policy.persistedHint': '此处修改仅对当前进程生效；持久化请在插件配置中修改。',
      'diag.title': '诊断',
      'diag.dsh': 'DSH 版本',
      'diag.plugin': '插件版本',
      'diag.dataDir': '数据目录',
      'diag.lastError': '最近错误',
      'diag.none': '无',
      'diag.copy': '复制诊断',
      'common.enabled': '启用',
      'common.disabled': '禁用',
      'load.error': '读取状态失败：{msg}',
      'load.loading': '正在读取插件状态…',
      'action.failed': '操作失败：{msg}',
      'security.note': '手机永远拿不到 DSH 的 owner token；插件以 Host 内部权限代为执行，审批由这里是唯一可信来源。',
    };

    const en = {
      'nav': 'Phone Remote',
      'title': 'Phone Remote',
      'subtitle': 'Watch sessions and answer tool approvals from an Android Pad on the LAN. Devices pair by public key.',
      'state.on': 'Enabled',
      'state.off': 'Disabled',
      'state.degraded': 'Compatibility mode (some DSH capabilities could not be probed; read-only features may be trimmed)',
      'state.listening': 'Listening',
      'state.stopped': 'Not listening',
      'label.listen': 'Listen address',
      'label.fingerprint': 'Certificate fingerprint (SPKI SHA-256 short code)',
      'label.devices': 'Online devices',
      'label.tls': 'TLS',
      'pair.title': 'Pair a device',
      'pair.hint': 'Click “Start pairing”, then enter the 6-digit code in the App. The window is valid for 120 seconds.',
      'pair.open': 'Start pairing',
      'pair.code': 'Pairing code',
      'pair.remaining': '{n}s left',
      'pair.expired': 'Pairing window closed',
      'pair.content': 'Pairing link',
  'pair.qr': 'Scan to pair',
  'pair.qr.hint': 'Scan with the “DSH Remote” app on the Pad, or with the system camera to open the app.',
      'pair.pending': 'Devices waiting for confirmation',
      'pair.allow': 'Allow',
      'pair.deny': 'Deny',
      'pair.none': 'No pending requests',
      'pair.copied': 'Copied',
      'pair.copy': 'Copy',
      'devices.title': 'Paired devices',
      'devices.empty': 'No devices paired yet',
      'devices.name': 'Name',
      'devices.role': 'Role',
      'devices.lastSeen': 'Last seen',
      'devices.ip': 'IP',
      'devices.actions': 'Actions',
      'devices.online': 'online',
      'devices.offline': 'offline',
      'devices.revoked': 'revoked',
      'devices.revoke': 'Revoke',
      'devices.confirmRevoke': 'Revoke this device? It must pair again afterwards.',
      'devices.revokedHint': 'Revoked; the record is kept for audit.',
      'policy.title': 'Policy',
      'policy.mode': 'Approval mode',
      'policy.mode.phone-first': 'Phone first',
      'policy.mode.observe': 'Observe only',
      'policy.mode.off': 'Off',
      'policy.timeout': 'Approval timeout',
      'policy.pairConfirm': 'Pair confirmation',
      'policy.pairConfirm.manual': 'Desktop confirms',
      'policy.pairConfirm.auto': 'Automatic (self use)',
      'policy.persistedHint': 'Changes here apply to this process only; edit the plugin config to persist them.',
      'diag.title': 'Diagnostics',
      'diag.dsh': 'DSH version',
      'diag.plugin': 'Plugin version',
      'diag.dataDir': 'Data directory',
      'diag.lastError': 'Last error',
      'diag.none': 'none',
      'diag.copy': 'Copy diagnostics',
      'common.enabled': 'enabled',
      'common.disabled': 'disabled',
      'load.error': 'Failed to read state: {msg}',
      'load.loading': 'Reading plugin state…',
      'action.failed': 'Action failed: {msg}',
      'security.note': 'The phone never receives the DSH owner token; the plugin acts with Host privileges and is the only trusted approval source.',
    };

    function formatTime(value) {
      if (!value) return '—';
      try {
        return new Date(value).toLocaleString();
      } catch {
        return String(value);
      }
    }

    function formatDuration(ms) {
      const seconds = Math.max(0, Math.round(ms / 1000));
      return `${seconds}s`;
    }

    async function fetchState() {
      const response = await window.fetch(new URL(STATE_URL, window.location.href).toString(), {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      const payload = await response.json();
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`);
      }
      return payload;
    }

    async function postJson(path, body) {
      const response = await window.fetch(new URL(path, window.location.href).toString(), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`);
      }
      return payload;
    }

    function usePluginState(t) {
      const [state, setState] = useState({ loading: true, data: null, error: null });
      const sequence = useRef(0);
      const refresh = useCallback(async () => {
        const ticket = sequence.current + 1;
        sequence.current = ticket;
        try {
          const data = await fetchState();
          if (ticket !== sequence.current) return;
          setState({ loading: false, data, error: null });
        } catch (error) {
          if (ticket !== sequence.current) return;
          setState((previous) => ({ loading: false, data: previous.data, error: String(error.message || error) }));
        }
      }, []);
      useEffect(() => {
        refresh();
        const timer = window.setInterval(() => {
          if (document.visibilityState === 'hidden') return;
          refresh();
        }, POLL_MS);
        const onVisible = () => {
          if (document.visibilityState === 'visible') refresh();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          window.clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, [refresh]);
      return { ...state, refresh };
    }

    function useCountdown(expiresAt) {
      const [now, setNow] = useState(Date.now());
      useEffect(() => {
        if (!expiresAt) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
      }, [expiresAt]);
      if (!expiresAt) return 0;
      return Math.max(0, expiresAt - now);
    }

    function Section(props) {
      return h(
        'section',
        { style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, padding: '14px 16px', marginBottom: 12 } },
        h('h3', { style: { margin: '0 0 10px', fontSize: 13, fontWeight: 600 } }, props.title),
        props.children,
      );
    }

    function Row(props) {
      return h(
        'div',
        { style: { display: 'flex', gap: 12, alignItems: 'baseline', justifyContent: 'space-between', padding: '3px 0', fontSize: 12 } },
        h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, props.label),
        h('span', { style: { textAlign: 'right', wordBreak: 'break-all' } }, props.value),
      );
    }

    function Button(props) {
      return h(
        'button',
        {
          type: 'button',
          onClick: props.onClick,
          disabled: props.disabled === true,
          style: {
            height: 26,
            padding: '0 12px',
            borderRadius: 13,
            border: '1px solid var(--dsw-alias-border-l1)',
            background: props.primary ? 'var(--dsw-alias-brand-primary)' : 'transparent',
            color: props.primary ? 'var(--dsw-alias-label-on-brand, #fff)' : 'var(--dsw-alias-label-primary)',
            font: 'inherit',
            fontSize: 12,
            cursor: props.disabled ? 'default' : 'pointer',
            opacity: props.disabled ? 0.55 : 1,
          },
        },
        props.label,
      );
    }

    function Panel() {
      const t = useMemo(() => {
        // Minimal bind: reads the flat dictionary from the active locale.
        const dict = currentLocale() === 'en' ? en : zh;
        return (key, vars) => {
          let text = dict[key] ?? key;
          if (vars) for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
          return text;
        };
      }, []);
      const { loading, data, error, refresh } = usePluginState(t);
      const [actionError, setActionError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [copied, setCopied] = useState(false);

      const run = useCallback(
        async (work) => {
          setBusy(true);
          setActionError(null);
          try {
            await work();
            await refresh();
          } catch (failure) {
            setActionError(t('action.failed', { msg: String(failure.message || failure) }));
          } finally {
            setBusy(false);
          }
        },
        [refresh, t],
      );

      const pairing = data?.pairing ?? { open: false };
      const remaining = useCountdown(pairing.expiresAt);

      if (loading && !data) {
        return h('div', { style: { padding: 16, fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, t('load.loading'));
      }

      const copy = async (text) => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // clipboard may be unavailable in an iframe; fall back to a selectable <pre>
        }
      };

      return h(
        'div',
        { style: { padding: '4px 2px 24px', maxWidth: 860 } },
        h('div', { style: { marginBottom: 14 } },
          h('h2', { style: { margin: '0 0 4px', fontSize: 17 } }, t('title')),
          h('p', { style: { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, t('subtitle')),
        ),
        error ? h('div', { style: { marginBottom: 10, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' } }, t('load.error', { msg: error })) : null,
        actionError ? h('div', { style: { marginBottom: 10, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' } }, actionError) : null,
        data && data.diagnostics?.degraded
          ? h('div', { style: { marginBottom: 10, fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)' } }, t('state.degraded'))
          : null,

        h(Section, { title: `${t('title')} · ${data?.enabled ? t('state.on') : t('state.off')}` },
          h(Row, { label: t('label.listen'), value: data?.listenUrl || (data?.host ? `${data.host}:${data.port}` : '—') }),
          h(Row, {
            label: t('label.fingerprint'),
            value: data?.tls?.short ?? '—',
          }),
          h(Row, { label: t('label.devices'), value: String(data?.onlineDevices ?? 0) }),
          h(Row, { label: t('label.tls'), value: `${data?.tls?.mode ?? '—'}${data?.tls?.insecure ? ' ⚠' : ''}` }),
          h('p', { style: { margin: '8px 0 0', fontSize: 11, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, t('security.note')),
        ),

        h(Section, { title: t('pair.title') },
          h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
            h(Button, {
              label: t('pair.open'),
              primary: true,
              disabled: busy || !data?.enabled,
              onClick: () => run(() => postJson('/api/dsh-remote/pair/open', {})),
            }),
            pairing.open
              ? h('span', { style: { fontSize: 12 } }, `${t('pair.code')}：`, h('strong', { style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 18, letterSpacing: 2 } }, pairing.code))
              : null,
            pairing.open
              ? h('span', { style: { fontSize: 12, color: remaining > 0 ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-state-warn-primary)' } }, remaining > 0 ? t('pair.remaining', { n: Math.ceil(remaining / 1000) }) : t('pair.expired'))
              : null,
          ),
          h('p', { style: { margin: '8px 0 0', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('pair.hint')),
          pairing.open && pairing.qrDataUri
            ? h('div', { style: { marginTop: 10, display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' } },
                h('img', {
                  src: pairing.qrDataUri,
                  alt: t('pair.qr'),
                  width: 220,
                  height: 220,
                  style: { width: 220, height: 220, background: '#fff', padding: 6, borderRadius: 8 },
                }),
                h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', maxWidth: 220, lineHeight: 1.5 } }, t('pair.qr.hint')),
              )
            : null,
          pairing.pairContent
            ? h('div', { style: { marginTop: 10 } },
                h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginBottom: 4 } }, t('pair.content')),
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
                  h('code', { style: { flex: 1, fontSize: 10, wordBreak: 'break-all', background: 'var(--dsw-alias-bg-layer-2)', padding: 8, borderRadius: 6 } }, pairing.pairContent),
                  h(Button, { label: copied ? t('pair.copied') : t('pair.copy'), onClick: () => copy(pairing.pairContent) }),
                ),
              )
            : null,
          (data?.pendingPairings ?? []).length > 0
            ? h('div', { style: { marginTop: 10 } },
                h('div', { style: { fontSize: 11, marginBottom: 6, color: 'var(--dsw-alias-label-secondary)' } }, t('pair.pending')),
                ...(data.pendingPairings).map((entry) =>
                  h('div', { key: entry.pairingId, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', fontSize: 12 } },
                    h('span', { style: { flex: 1 } }, `${entry.name ?? 'device'} (${entry.platform ?? 'android'})`),
                    h(Button, {
                      label: t('pair.allow'),
                      primary: true,
                      disabled: busy,
                      onClick: () => run(() => postJson('/api/dsh-remote/pair/confirm', { pairingId: entry.pairingId, approved: true })),
                    }),
                    h(Button, {
                      label: t('pair.deny'),
                      disabled: busy,
                      onClick: () => run(() => postJson('/api/dsh-remote/pair/confirm', { pairingId: entry.pairingId, approved: false })),
                    }),
                  ),
                ),
              )
            : pairing.open
              ? h('p', { style: { margin: '8px 0 0', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('pair.none'))
              : null,
        ),

        h(Section, { title: t('devices.title') },
          (data?.devices ?? []).length === 0
            ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('devices.empty'))
            : h('div', { style: { overflowX: 'auto' } },
                h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 11 } },
                  h('thead', null,
                    h('tr', null,
                      ...['name', 'role', 'lastSeen', 'ip', 'actions'].map((key) =>
                        h('th', { key, style: { textAlign: 'left', padding: '4px 6px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, t(`devices.${key}`)),
                      ),
                    ),
                  ),
                  h('tbody', null,
                    ...(data.devices ?? []).map((device) =>
                      h('tr', { key: device.id, style: { borderTop: '1px solid var(--dsw-alias-border-l1)', opacity: device.revokedAt ? 0.55 : 1 } },
                        h('td', { style: { padding: '5px 6px' } }, `${device.name}`, device.revokedAt ? ` · ${t('devices.revoked')}` : device.online ? ` · ${t('devices.online')}` : ` · ${t('devices.offline')}`),
                        h('td', { style: { padding: '5px 6px' } },
                          h('select', {
                            value: device.role,
                            disabled: Boolean(device.revokedAt) || busy,
                            onChange: (event) => run(() => postJson('/api/dsh-remote/device/role', { deviceId: device.id, role: event.target.value })),
                            style: { font: 'inherit', fontSize: 11, background: 'transparent', color: 'inherit', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: '2px 4px' },
                          },
                            ...['viewer', 'operator', 'approver', 'admin'].map((role) => h('option', { key: role, value: role }, role)),
                          ),
                        ),
                        h('td', { style: { padding: '5px 6px' } }, formatTime(device.lastSeenAt)),
                        h('td', { style: { padding: '5px 6px', fontFamily: 'ui-monospace, Consolas, monospace' } }, device.lastIp ?? '—'),
                        h('td', { style: { padding: '5px 6px' } },
                          device.revokedAt
                            ? h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('devices.revokedHint'))
                            : h(Button, {
                                label: t('devices.revoke'),
                                disabled: busy,
                                onClick: () => {
                                  if (!window.confirm(t('devices.confirmRevoke'))) return;
                                  run(() => postJson('/api/dsh-remote/device/revoke', { deviceId: device.id }));
                                },
                              }),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        ),

        h(Section, { title: t('policy.title') },
          h('div', { style: { display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12 } },
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('policy.mode')),
              h('select', {
                value: data?.policy?.approvalMode ?? 'phone-first',
                disabled: busy || !data?.enabled,
                onChange: (event) => run(() => postJson('/api/dsh-remote/approval-mode', { mode: event.target.value })),
                style: { font: 'inherit', fontSize: 12, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, background: 'transparent', color: 'inherit', padding: '2px 6px' },
              },
                ...['phone-first', 'observe', 'off'].map((mode) => h('option', { key: mode, value: mode }, t(`policy.mode.${mode}`))),
              ),
            ),
            h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, `${t('policy.timeout')}: ${formatDuration(data?.policy?.approvalTimeoutMs ?? 0)}`),
            h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, `${t('policy.pairConfirm')}: ${t(`policy.pairConfirm.${data?.policy?.pairConfirm ?? 'manual'}`)}`),
          ),
          h('p', { style: { margin: '8px 0 0', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, t('policy.persistedHint')),
        ),

        h(Section, { title: t('diag.title') },
          h(Row, { label: t('diag.plugin'), value: `${data?.version ?? '—'} (tested DSH ${data?.diagnostics?.testedDshVersion ?? '—'})` }),
          h(Row, { label: t('diag.dsh'), value: data?.diagnostics?.dshVersion ?? '—' }),
          h(Row, { label: t('diag.dataDir'), value: data?.dataDir ?? '—' }),
          h(Row, { label: t('diag.lastError'), value: data?.diagnostics?.lastError ?? t('diag.none') }),
          h('div', { style: { marginTop: 8 } },
            h(Button, {
              label: t('diag.copy'),
              onClick: () => copy(JSON.stringify(data?.diagnostics ?? {}, null, 2)),
            }),
          ),
        ),
      );
    }

    function currentLocale() {
      try {
        const snapshot = window.__DSH_LOCALE__;
        if (snapshot && typeof snapshot.active === 'string' && snapshot.active.toLowerCase().startsWith('en')) return 'en';
      } catch {
        // ignore
      }
      return 'zh';
    }

    return {
      inject: ['slots', 'locale'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-remote: locale dictionaries');
        const t = ctx.locale.bind(NS);
        ctx.effect(
          () =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: NS,
                  order: 70,
                  locale: NS,
                  label: () => t('nav'),
                },
                Panel,
              ),
            ),
          'dsh-remote: settings section',
        );
      },
    };
  },
});
