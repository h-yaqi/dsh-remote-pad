/**
 * Approval context enrichment (docs/03 §6.5, docs/04 §10.3).
 *
 * DSH approval requests carry no tool arguments, only `toolName` + `callId`.
 * The pump keeps the most recent `tool/call` per session, so the bridge can add
 * a short, human-reviewable summary. If the call cannot be found the context is
 * marked `enriched:false`, which the phone UI must treat as "information
 * incomplete" and require a second confirmation before `allow`.
 */

const ARGS_PREVIEW_LIMIT = 2048;

/**
 * @param {object} input
 * @param {string} input.toolName
 * @param {{name: string, args: string}|null} input.toolCall
 * @param {object|null} [input.summary]
 * @param {string|null} [input.sandboxMode]
 * @param {string|null} [input.approvalPolicy]
 * @returns {object}
 */
export function enrichApprovalContext(input) {
  const toolName = String(input.toolName ?? '');
  /** @type {Record<string, any>} */
  const context = {
    enriched: false,
    command: null,
    cwd: input.summary?.cwd ?? null,
    path: null,
    url: null,
    argsPreview: null,
    sandboxMode: input.sandboxMode ?? input.summary?.sandboxMode ?? null,
    approvalPolicy: input.approvalPolicy ?? input.summary?.approvalPolicy ?? null,
  };
  if (!input.toolCall) return context;

  const parsed = parseArguments(input.toolCall.args);
  if (!parsed) {
    context.argsPreview = truncate(String(input.toolCall.args ?? ''), ARGS_PREVIEW_LIMIT);
    context.enriched = true;
    return context;
  }
  context.enriched = true;
  const name = toolName || input.toolCall.name || '';
  if (/^(bash|pwsh|shell|bash-persistent|pwsh-persistent|exec)/i.test(name)) {
    context.command = firstString(parsed.command, parsed.cmd, parsed.script);
    context.cwd = firstString(parsed.cwd, parsed.workdir, context.cwd);
  } else if (/^(write|edit|str-replace-editor|fs|apply-patch|patch|create)/i.test(name)) {
    context.path = firstString(parsed.path, parsed.file_path, parsed.filePath, parsed.file);
  } else if (/fetch|http|web/i.test(name)) {
    context.url = firstString(parsed.url, parsed.uri);
  }
  context.argsPreview = truncate(JSON.stringify(parsed), ARGS_PREVIEW_LIMIT);
  return context;
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>|null}
 */
function parseArguments(value) {
  if (value && typeof value === 'object') return /** @type {Record<string, unknown>} */ (value);
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param {...unknown} values
 * @returns {string|null}
 */
function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

/**
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function truncate(text, limit) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}
