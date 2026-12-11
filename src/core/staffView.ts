/**
 * 馆员视角的来稿渲染器：仅供馆员在后台查看原始结构。
 * 与公开过筛器不同，这里保留内部备注并高亮，但同样：
 * - 不复制任何来稿属性（audience 由我们重新标注为 data-audience）；
 * - 不执行脚本、不加载外部资源（img/a/iframe 等一律停用或降级为文字）；
 * - 交互部件降级为普通容器，避免在后台出现可提交/可点击的来稿部件。
 */
import { ALLOWED_TAGS } from './sanitizer';

const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const RESOURCE_TAGS = new Set(['IMG', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK']);
const INTERACTIVE_TAGS = new Set([
  'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'OPTION', 'OPTGROUP',
  'FIELDSET', 'LEGEND', 'DETAILS', 'SUMMARY', 'LABEL', 'A',
]);
const BLOCK_TAGS = new Set(['DIV', 'SECTION', 'ASIDE', 'FIELDSET', 'DETAILS', 'FORM', 'MAIN', 'HEADER', 'FOOTER']);

export function renderStaffView(markup: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const fragment = document.createDocumentFragment();

  function convert(node: Node, target: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (text !== '') target.appendChild(document.createTextNode(text));
      return;
    }
    if (!(node instanceof Element)) return;

    const tag = node.tagName;
    if (DROP_TAGS.has(tag)) return;

    const staff = node.getAttribute('audience')?.trim().toLowerCase() === 'staff';

    if (RESOURCE_TAGS.has(tag)) {
      const placeholder = document.createElement('span');
      placeholder.className = 'neutralized';
      placeholder.textContent = `［已停用的外部资源：${tag.toLowerCase()}］`;
      target.appendChild(placeholder);
      return;
    }

    let shell: Element;
    if (ALLOWED_TAGS.has(tag)) {
      shell = document.createElement(tag.toLowerCase());
    } else if (INTERACTIVE_TAGS.has(tag)) {
      shell = document.createElement('div');
      shell.className = 'neutralized';
    } else if (BLOCK_TAGS.has(tag)) {
      shell = document.createElement('div');
    } else {
      shell = document.createElement('span');
    }

    if (staff) {
      shell.classList.add('staff-note');
      shell.setAttribute('data-audience', 'staff');
    }

    for (const child of Array.from(node.childNodes)) {
      convert(child, shell);
    }
    target.appendChild(shell);
  }

  for (const child of Array.from(template.content.childNodes)) {
    convert(child, fragment);
  }
  return fragment;
}
