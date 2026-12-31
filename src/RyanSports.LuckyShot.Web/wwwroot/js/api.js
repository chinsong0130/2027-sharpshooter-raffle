export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export async function api(path, body, { timeout = 15000 } = {}) {
  const options = { signal: AbortSignal.timeout(timeout), headers: {}, cache: 'no-store' };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers['X-LuckyShot'] = '1';
    if (body instanceof FormData) options.body = body;
    else { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
  }
  let response;
  try { response = await fetch(path, options); }
  catch { throw new ApiError(0, 'network', '連不到本機服務，請確認啟動視窗仍開著。'); }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* 非 JSON 回應 */ }
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'error', data?.message ?? `操作失敗（${response.status}）`);
  return data;
}

export const newId = () => crypto.randomUUID().replaceAll('-', '');
export const channel = new BroadcastChannel('luckyshot');
export const two = n => String(n).padStart(2, '0');

/** 建立 DOM 節點。文字一律以文字節點加入，不解析 HTML。 */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key in node && key !== 'list' && key !== 'form') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
