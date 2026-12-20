/**
 * 开场玩法速览：只讲 5 条能扫读的规则，第一次进线索合成台时出一次。
 * 已读状态存本机 localStorage（`studymate.cardgame.intro`），不动 core、不做迁移。
 */
export const INTRO_KEY = 'studymate.cardgame.intro';

const RULES: Array<{ title: string; text: string }> = [
  { title: '目标', text: '把本轮线索两两合成，推出整条推理链；最后一轮收束就是本轮的结论。' },
  { title: '合成', text: '左键或 Enter 打出两张卡，落位即合成；配对成立就产出一张新卡。' },
  { title: '失败', text: '判断不成立扣 1 点体力；体力归零会立刻回到 2 点，不会卡死。' },
  { title: '补牌', text: '首批 6 张；组合都试过或连续两次落空，自动补 3 张，牌库打空为止。' },
  { title: '稀有度', text: '合成越深卡面越亮（银 → 金 → 炫彩），只影响卡面，不影响判分。' }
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
