// 自定义 App 写进私聊的 HTML 卡片在落库前先过一遍：去掉脚本、表单和一切会向外发请求的地址，
// 只留下内嵌样式与 data:image 图片。卡片本身还会放进没有脚本权限的沙盒 iframe，这里是第二道。

const ELEMENT_WITH_CONTENT = /<\s*(script|iframe|object|embed|noscript|template)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const DANGEROUS_SINGLE_TAG = /<\s*\/?\s*(link|meta|base)\b[^>]*>/gi;
const EVENT_ATTR = /\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SRCDOC_ATTR = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const URL_ATTR = /\s+(href|src|xlink:href|poster|action|formaction|background|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const STYLE_ATTR = /\s+style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const STYLE_BLOCK = /(<\s*style\b[^>]*>)([\s\S]*?)(<\s*\/\s*style\s*>)/gi;
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

function sanitizeCss(css: string): string {
  return css
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\(/gi, '(')
    .replace(/behavior\s*:[^;}]*(;?)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/url\s*\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _quote: string, url: string) => {
      const value = url.trim();
      if (/^#[^\s]*$/.test(value)) return match;
      if (/^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,/i.test(value)) return match;
      return 'none';
    });
}

function sanitizeUrl(raw: string): string | null {
  const value = raw.replace(/[\u0000-\u0020]+/g, '').trim();
  if (!value) return null;
  if (/^(javascript|vbscript):/i.test(value)) return null;
  if (/^(https?:)?\/\//i.test(value)) return null;
  if (/^data:/i.test(value)) return SAFE_DATA_IMAGE.test(value) ? value : null;
  return raw;
}

/** 清理自定义 App 写入私聊的 HTML。清理完为空时返回空串，由调用方拒绝这次写入。 */
export function sanitizeCustomAppHtml(html: string): string {
  let output = html
    .replace(ELEMENT_WITH_CONTENT, '')
    .replace(DANGEROUS_SINGLE_TAG, '')
    .replace(SRCDOC_ATTR, '')
    .replace(EVENT_ATTR, '')
    .replace(URL_ATTR, (match, _name: string, double?: string, single?: string, bare?: string) => {
      const value = double ?? single ?? bare ?? '';
      return sanitizeUrl(value) === null ? '' : match;
    })
    .replace(STYLE_ATTR, (match, double?: string, single?: string) => {
      const css = sanitizeCss(double ?? single ?? '');
      return ` style="${css.replace(/"/g, '&quot;')}"`;
    });
  output = output.replace(STYLE_BLOCK, (_match, open: string, css: string, close: string) => `${open}${sanitizeCss(css)}${close}`);
  return output.trim();
}
