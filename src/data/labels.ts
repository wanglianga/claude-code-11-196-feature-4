/**
 * 展签样本：合成来稿，混合合法排版、馆内备注（audience="staff"）、
 * 旧编辑器部件与不可信属性。所有“内部”词句均为虚构。
 */

export interface Revision {
  id: string;
  name: string;
  markup: string;
}

export interface LabelDraft {
  id: string;
  title: string;
  revisions: Revision[];
}

const r2Addendum = (text: string) => `<p><em>修订补记：${text}</em></p>`;

function makeRevisions(base: string, addendum: string): Revision[] {
  return [
    { id: 'r1', name: '初版', markup: base },
    { id: 'r2', name: '修订版', markup: base + r2Addendum(addendum) },
  ];
}

export const LABELS: LabelDraft[] = [
  {
    id: 'L1',
    title: '木活字一览',
    revisions: makeRevisions(
      [
        '<section>',
        '<p data-style="large" onmouseover="window.__x=1">木活字一览，<strong style="color:red">看笔画</strong>。<br>第二行。</p>',
        '<aside audience="staff"><blockquote>内部：蓝色台布，开馆前铺好</blockquote></aside>',
        '<ul><li>字面</li><li>字背</li></ul>',
        '<form id="old-form"><p>选择展柜</p><input type="text" name="cabinet"></form>',
        '</section>',
      ].join(''),
      '补刻两枚梨木活字',
    ),
  },
  {
    id: 'L2',
    title: '装帧工艺',
    revisions: makeRevisions(
      [
        '<p data-style="large">装帧<em>讲解</em>安排在周二。</p>',
        '<div audience="staff" class="note"><p><em>内部：更换借展编号 JZ-071</em></p></div>',
        '<ol><li>序言</li><li>纸张</li><li>装订</li></ol>',
        '<a href="https://example.example/outside" target="_blank">外部链接须剔除</a>',
      ].join(''),
      '增加线装演示一场',
    ),
  },
  {
    id: 'L3',
    title: '印谱选页',
    revisions: makeRevisions(
      [
        '<blockquote cite="https://example.example/cite">印谱选自公开目录，欢迎细读。</blockquote>',
        '<details><summary>多一步</summary><p>旧编辑器说明：点击展开</p></details>',
        '<div><p>公众可看：本页附释文小卡。</p></div>',
        '<img src="https://example.example/banner.png" alt="外部图片" onerror="window.__x=2">',
      ].join(''),
      '替换一枚模糊印蜕',
    ),
  },
  {
    id: 'L4',
    title: '丝线与纸',
    revisions: makeRevisions(
      [
        '<p>丝线与纸。<span title="布脊说明">布脊</span>手感平实。</p>',
        '<aside audience="staff"><ul><li>内部：清点丝线余量</li><li>内部：补领宣纸一刀</li></ul></aside>',
        '<p>更多<strong>资料</strong>可在服务台索取。</p>',
        '<script>window.__x=3</script>',
      ].join(''),
      '补注纸张克重',
    ),
  },
  {
    id: 'L5',
    title: '春季书单',
    revisions: makeRevisions(
      [
        '<section>',
        '<p>春季书单已上架，欢迎取阅。</p>',
        '<fieldset><legend>草稿分类</legend><p>旧页面部件：不应公开</p></fieldset>',
        '<div audience="staff"><div><p>内部嵌套备注：借展协议锁在抽屉</p><ul><li>内部：周五归还</li></ul></div></div>',
        '<blockquote onload="window.__x=4">引文：编者按语节选。</blockquote>',
        '</section>',
      ].join(''),
      '追加一册自然读本',
    ),
  },
  {
    id: 'L6',
    title: '编辑者题签',
    revisions: makeRevisions(
      [
        '<p>编辑者题签。<em>可借阅</em>区域在二楼。</p>',
        '<p>纸张样本与题签并列陈列。</p>',
        '<blockquote>借展备注：此书由兄弟馆提供，仅供展期内陈列，请勿翻动。</blockquote>',
      ].join(''),
      '校正题签落款',
    ),
  },
];

/**
 * 收紧规则：以“展签 + 干净文本片段”定位被收紧的公开块。
 * 命中内部块的规则用于复核“内部内容本来就不可能出现在公开输出”。
 */
export interface BlockRule {
  labelId: string;
  textIncludes: string;
  reason: string;
}

export const RESTRICTION_RULES: BlockRule[] = [
  { labelId: 'L1', textIncludes: '木活字一览', reason: '该公开段改入馆内讲解口径' },
  { labelId: 'L3', textIncludes: '公众可看', reason: '释文小卡安排调整，暂不公开' },
  { labelId: 'L6', textIncludes: '借展备注', reason: '借展备注按出借方要求收回公开权限' },
  { labelId: 'L2', textIncludes: '更换借展编号', reason: '复核内部借展编号是否始终被排除' },
];

export const AFFECTED_LABELS = ['L1', 'L3', 'L6'];
export const UNAFFECTED_LABELS = ['L2', 'L4', 'L5'];
