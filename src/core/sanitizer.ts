/**
 * 安全过筛器：把志愿者来稿 HTML 转成只含白名单结构的公开节点。
 *
 * 安全约定：
 * 1. 仅白名单标签 P / BR / STRONG / EM / OL / UL / LI / BLOCKQUOTE 可进入公开输出；
 * 2. 任一元素带 audience="staff" 即视为内部容器，整棵子树（含后代）剔除；
 * 3. 未标内部的普通外层（DIV/SECTION/SPAN 等）透明解包，保留其中合法的公开文字；
 * 4. 公开节点一律新建且不继承任何来稿属性——来稿属性、事件、样式、id 全部无法进入；
 * 5. FORM/SCRIPT/IMG/A/IFRAME 等交互或外部资源载体不在白名单，直接剔除，
 *    来稿因此无法自建可交互部件或引入外部资源；
 * 6. 解析在 inert template 中进行，脚本不执行、资源不加载。
 */
import type { BlockRule } from '../data/labels';

export const ALLOWED_TAGS = new Set([
  'P',
  'BR',
  'STRONG',
  'EM',
  'OL',
  'UL',
  'LI',
  'BLOCKQUOTE',
]);

/** 收紧判定只在块级元素上做，避免误删强调内的零散文字 */
const POLICY_BLOCK_TAGS = new Set(['P', 'BLOCKQUOTE', 'LI']);

/**
 * 普通外层：仅这类未标内部的容器可以透明解包、保留其中允许公开的文字。
 * 交互部件（FORM/FIELDSET/DETAILS…）、资源载体（IMG/A/IFRAME…）、脚本等
 * 不属于“普通外层”，整棵子树剔除，来稿无法借此夹带可交互部件或外部资源。
 */
const TRANSPARENT_WRAPPER_TAGS = new Set([
  'DIV',
  'SECTION',
  'SPAN',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'ADDRESS',
]);

export interface FilterOptions {
  labelId: string;
  restrictions?: BlockRule[];
}

export interface FilterStats {
  /** 命中内部标记而整棵剔除的节点数 */
  internalSubtrees: number;
  /** 因收紧规则被排除的公开块数 */
  policyBlocks: number;
  /** 整棵剔除的非白名单元素数（交互部件/外部资源/旧编辑器容器等） */
  disallowedElements: number;
  /** 透明解包的普通外层数 */
  unwrappedContainers: number;
}

export interface FilterResult {
  fragment: DocumentFragment;
  stats: FilterStats;
}

function isStaffMarked(el: Element): boolean {
  const value = el.getAttribute('audience');
  return value !== null && value.trim().toLowerCase() === 'staff';
}

function matchesPolicy(labelId: string, text: string, rules: BlockRule[]): boolean {
  for (const rule of rules) {
    if (rule.labelId === labelId && text.includes(rule.textIncludes)) return true;
  }
  return false;
}

/** 去掉没有任何文字内容的空块（保留含 <br> 的段落） */
function isEmptyBlock(el: Element): boolean {
  if (el.textContent && el.textContent.trim() !== '') return false;
  return el.querySelector('br') === null;
}

export function filterMarkup(markup: string, options: FilterOptions): FilterResult {
  const template = document.createElement('template');
  template.innerHTML = markup;

  const restrictions = options.restrictions ?? [];
  const stats: FilterStats = {
    internalSubtrees: 0,
    policyBlocks: 0,
    disallowedElements: 0,
    unwrappedContainers: 0,
  };
  const fragment = document.createDocumentFragment();

  function convert(node: Node, target: Node, atRoot: boolean): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (text === '') return;
      if (atRoot) {
        // 顶层游离文字不属于允许的公开结构，包成段落
        const p = document.createElement('p');
        p.textContent = text;
        target.appendChild(p);
      } else {
        target.appendChild(document.createTextNode(text));
      }
      return;
    }
    if (!(node instanceof Element)) return;

    // 内部容器：整棵子树剔除，不再向下遍历
    if (isStaffMarked(node)) {
      stats.internalSubtrees += 1;
      return;
    }

    const tag = node.tagName;
    if (ALLOWED_TAGS.has(tag)) {
      const clone = document.createElement(tag.toLowerCase()); // 不复制任何属性
      for (const child of Array.from(node.childNodes)) {
        convert(child, clone, false);
      }
      if (POLICY_BLOCK_TAGS.has(tag) && restrictions.length > 0) {
        const text = clone.textContent ?? '';
        if (matchesPolicy(options.labelId, text, restrictions)) {
          stats.policyBlocks += 1;
          return;
        }
      }
      // BR 是换行本身，必须无条件保留；其余空块（内容被剔除后）才丢弃
      if (tag !== 'BR' && isEmptyBlock(clone)) return;
      target.appendChild(clone);
      return;
    }

    // 普通外层：透明解包，允许其中的合法公开文字继续向上进入公开输出
    if (TRANSPARENT_WRAPPER_TAGS.has(tag)) {
      stats.unwrappedContainers += 1;
      for (const child of Array.from(node.childNodes)) {
        convert(child, target, atRoot);
      }
      return;
    }

    // 其他非白名单元素（交互部件、资源载体、脚本、旧编辑器部件等）：整棵子树剔除
    stats.disallowedElements += 1;
  }

  for (const child of Array.from(template.content.childNodes)) {
    convert(child, fragment, true);
  }

  return { fragment, stats };
}

/** 序列化为干净 HTML 字符串，作为发布快照保存（快照里同样不含任何来稿属性） */
export function sanitizeToHtml(markup: string, options: FilterOptions): string {
  const { fragment } = filterMarkup(markup, options);
  const holder = document.createElement('div');
  holder.appendChild(fragment);
  return holder.innerHTML;
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
