/**
 * 开场玩法速览：只讲 6 条能扫读的规则，第一次进线索合成台时出一次。
 * 已读状态存本机 localStorage（`studymate.cardgame.intro`），不动 core、不做迁移。
 */
export const INTRO_KEY = 'studymate.cardgame.intro';

const RULES: Array<{ title: string; text: string }> = [
  { title: '目标', text: '把线索逐级合成，合出炫彩卡即本轮结束；这是唯一的通关条件。' },
  { title: '牌堆', text: '每轮 10 张普卡：8 张能配对 + 2 张干扰。手牌 6 张、牌库 4 张，打空或连续落空会补满到 6。' },
  { title: '合成', text: '严格同级：普 + 普 → 银，银 + 银 → 金，金 + 金 → 炫彩，共 7 次正确合成。' },
  { title: '干扰', text: '干扰卡和任何卡合成都会变成断链卡；断链卡可以免费弃置，不扣体力、不占手牌。' },
  { title: '体力', text: '上限 5 点：合成成功 +1，满体力不再加；错误合成 −1。扣到 0 当轮立即结束，重开本轮会重置牌堆与体力。' },
  { title: '提示', text: '点右上角「提示」或按 H 打开：−1 体力给方向，−2 点一张牌，−3 直接给左右槽答案；会扣体力，先看清再选。' }
];

export function IntroSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="cg-intro" role="dialog" aria-modal="true" aria-label="玩法速览">
      <div className="cg-intro-card">
        <span className="cg-intro-kicker">线索合成 · 卡牌工坊</span>
        <h2>玩法速览</h2>
        <p className="cg-intro-lead">30 秒看完，后面随时点右上角「玩法」重看。</p>
        <ol className="cg-intro-list">
          {RULES.map((rule) => (
            <li key={rule.title}>
              <b>{rule.title}</b>
              <span>{rule.text}</span>
            </li>
          ))}
        </ol>
        <div className="cg-intro-actions">
          <button type="button" className="cg-intro-skip" onClick={onClose}>
            跳过
          </button>
          <button type="button" className="cg-intro-start" onClick={onClose}>
            开始
          </button>
        </div>
      </div>
    </div>
  );
}
