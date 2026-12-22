import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import brandUrl from '../../../resources/brand/capture-light-256.png';
import type { Snapshot, UsageSummary, WorkbenchSettings } from './env';
import { AchievementsPage } from './achievements';
import { ReviewPage } from './review';
import { ChatPage } from './chat';
import { CoursePage } from './course';
import { SettingsPage } from './settings';
import { COURSE_NAME_MAX, CourseName } from './course-name';
import { BasicBackground } from './basic-background';
import { WhiteBackground } from './white-background';
import { isThemeId, themeSpec } from './theme';
import { useSnapshot } from './use-snapshot';
import { BRAND } from '../../shared/brand';
import { NavShaderWall } from './threeui/NavShaderWall';
import { useWorkbenchActive } from './use-workbench-active';

const NAV = [
  { to: '/chat', label: '对话' },
  { to: '/achievements', label: '资料' },
  { to: '/review', label: '复习' },
  { to: '/capture', label: '课程' },
  { to: '/usage', label: '用量' },
  { to: '/settings', label: '设置' }
];

function Pill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`pill ${ok ? 'pill-ok' : 'pill-off'}`}>
      <span className="pill-dot" />
      {label}
    </span>
  );
}

function TopBar({ snapshot }: { snapshot: Snapshot | null }) {
  return (
    <header className="topbar">
      <div className="topbar-title">{BRAND}</div>
      <div className="topbar-right">
        <Pill ok={Boolean(snapshot?.coreConnected)} label={snapshot?.coreConnected ? '本地服务已连接' : '本地服务未连接'} />
        <Pill
          ok={Boolean(snapshot?.clients.extension)}
          label={snapshot?.clients.extension ? '扩展已连接' : '扩展未连接'}
        />
        <button className="btn btn-ghost" onClick={() => window.cc.toggleOverlay()}>
          显示 / 隐藏悬浮窗
        </button>
      </div>
    </header>
  );
}

function UsagePage({ snapshot }: { snapshot: Snapshot | null }) {
  const [data, setData] = useState<UsageSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(7);

  async function load(range: number) {
    setBusy(true);
    try {
      const res = await window.cc.usageSummary({
        fromMs: Date.now() - range * 86400000,
        toMs: Date.now() + 60000
      });
      setData(res);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load(days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const totals = data?.totals;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>用量</h1>
          <p className="muted">
            模型：{snapshot?.p2?.key?.model || '—'} · 价目版本：2026-11-01（按官方价目折算，仅供参考）
          </p>
        </div>
        <div className="row">
          {[7, 30].map((d) => (
            <button key={d} className={`btn ${days === d ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setDays(d)}>
              近 {d} 天
            </button>
          ))}
          <button className="btn btn-ghost" disabled={busy} onClick={() => void load(days)}>
            刷新
          </button>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>总计</h2>
          <span className="badge badge-idle">{totals ? `${totals.requests} 次请求` : '—'}</span>
        </div>
        <dl className="kv">
          <dt>输入 tokens</dt>
          <dd>{totals ? totals.promptTokens.toLocaleString() : '—'}</dd>
          <dt>命中缓存 tokens</dt>
          <dd>{totals ? totals.cachedTokens.toLocaleString() : '—'}</dd>
          <dt>输出 tokens</dt>
          <dd>{totals ? totals.completionTokens.toLocaleString() : '—'}</dd>
          <dt>估算成本</dt>
          <dd>{totals ? `¥${totals.costCny.toFixed(4)}` : '—'}{totals?.estimated ? '（含按字数估算）' : ''}</dd>
        </dl>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>按天 / 模型</h2>
        </div>
        {data?.rows?.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>日期</th>
                <th>模型</th>
                <th>请求</th>
                <th>输入</th>
                <th>输出</th>
                <th>成本</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={`${r.day}-${r.model}-${i}`}>
                  <td>{r.day}</td>
                  <td>{r.model}</td>
                  <td>{r.requests}</td>
                  <td>{r.promptTokens.toLocaleString()}</td>
                  <td>{r.completionTokens.toLocaleString()}</td>
                  <td>¥{r.costCny.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">这段时间还没有模型调用。</p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>按课程</h2>
        </div>
        {data?.courses?.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>课程</th>
                <th>请求</th>
                <th>tokens</th>
                <th>成本</th>
              </tr>
            </thead>
            <tbody>
              {data.courses.map((c, i) => (
                <tr key={`${c.courseId ?? 'none'}-${i}`}>
                  <td className="ellipsis">
                    <CourseName name={c.title || '未关联课程'} max={COURSE_NAME_MAX.usageTable} />
                  </td>
                  <td>{c.requests}</td>
                  <td>{c.tokens.toLocaleString()}</td>
                  <td>¥{c.costCny.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">暂无按课程的用量。</p>
        )}
      </section>
    </div>
  );
}

export function App() {
  const snapshot = useSnapshot();
  const location = useLocation();
  const navigate = useNavigate();
  /** 状态栏只保留在设置页；其余页面不渲染，避免信息噪音与高度占用 */
  const showTopBar = location.pathname === '/settings';
  /** 非对话页：荷塘皮肤需要把整页背景与控件一起铺开 */
  const pondPage = location.pathname !== '/chat';
  /** 主导航完全收起后，仅在左缘保留把手；悬停临时浮出，点击固定展开 */
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [navPeek, setNavPeek] = useState(false);
  const navTimer = useRef<number | null>(null);
  /** 基础黑 / 基础白 / 月夜皮肤需要铺满整个窗口，而不只是对话页 */
  const [backgroundTheme, setBackgroundTheme] = useState<WorkbenchSettings['backgroundTheme']>('basic');
  const [pondMode, setPondMode] = useState<WorkbenchSettings['pondMode']>('full');
  const workbenchActive = useWorkbenchActive();
  const theme = themeSpec(backgroundTheme);
  const metalNav = backgroundTheme === 'basic' || backgroundTheme === 'white' || backgroundTheme === 'moon' || backgroundTheme === 'lotus';
  const navWallMode = !metalNav
    ? null
    : backgroundTheme === 'white'
      ? 'star'
      : backgroundTheme === 'lotus'
        ? 'tactile'
        : 'liquid';
  const navSurface = backgroundTheme === 'moon' ? '#0b191f' : '#131413';

  useEffect(() => {
    void (async () => {
      try {
        const value = await window.cc.uiSettings();
        if (value) {
          setNavCollapsed(Boolean(value.navCollapsed));
          if (value.backgroundTheme) setBackgroundTheme(value.backgroundTheme);
          if (value.pondMode) setPondMode(value.pondMode);
        }
      } catch {
        /* 使用默认值 */
      }
    })();
    const onTheme = (event: Event) => {
      const next = (event as CustomEvent).detail;
      if (isThemeId(next)) setBackgroundTheme(next);
    };
    const onEffects = (event: Event) => {
      const mode = (event as CustomEvent).detail;
      if (mode === 'full' || mode === 'lite' || mode === 'off') setPondMode(mode);
    };
    window.addEventListener('cc:background-theme', onTheme);
    window.addEventListener('cc:background-effects', onEffects);
    return () => {
      window.removeEventListener('cc:background-theme', onTheme);
      window.removeEventListener('cc:background-effects', onEffects);
      if (navTimer.current) window.clearTimeout(navTimer.current);
    };
  }, []);

  function setNav(collapsed: boolean) {
    // 通知对话页在宽度变化期间锁定消息滚动位置
    window.dispatchEvent(new Event('cc:layout-toggle'));
    setNavCollapsed(collapsed);
    setNavPeek(false);
    void window.cc.uiSettingsSet({ navCollapsed: collapsed });
  }

  function openNavPeek() {
    if (navTimer.current) window.clearTimeout(navTimer.current);
    navTimer.current = null;
    setNavPeek(true);
  }

  function closeNavPeek(delay = 200) {
    if (navTimer.current) window.clearTimeout(navTimer.current);
    navTimer.current = window.setTimeout(() => setNavPeek(false), delay);
  }

  const navBody = (
    <>
      <div className="brand">
        <img className="brand-frog" src={brandUrl} alt="" draggable={false} />
        <div className="brand-name">{BRAND}</div>
      </div>
      <div className="nav-caption">导航</div>
      <nav>
        {navWallMode ? (
          <NavShaderWall
            mode={navWallMode}
            items={NAV}
            activePath={location.pathname}
            paused={!workbenchActive}
            surface={navSurface}
            onActivate={(to) => {
              setNavPeek(false);
              navigate(to);
            }}
          />
        ) : (
          NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `nav-item ${isActive ? 'nav-active' : ''}`}
              onClick={() => setNavPeek(false)}
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                event.currentTarget.style.setProperty('--mx', `${event.clientX - rect.left}px`);
                event.currentTarget.style.setProperty('--my', `${event.clientY - rect.top}px`);
              }}
            >
              <span className="nav-dot" aria-hidden="true" />
              {item.label}
            </NavLink>
          ))
        )}
      </nav>
    </>
  );

  return (
    <div
      className={`shell ${navCollapsed ? 'nav-collapsed' : ''} ${navPeek ? 'nav-peek' : ''} ${theme.shellClass} ${
        pondPage && theme.backdrop === 'pond' ? 'pond-page' : ''
      }`}
      data-window-active={workbenchActive ? '1' : '0'}
    >
      {theme.backdrop === 'laser' ? <BasicBackground mode={pondMode} active={workbenchActive} /> : null}
      {theme.backdrop === 'drift' ? <WhiteBackground mode={pondMode} active={workbenchActive} /> : null}
      <aside className="sidenav">
        {navBody}
        <div className="sidenav-foot is-actions">
          <button className="nav-collapse" type="button" title="收起主导航" onClick={() => setNav(true)}>
            «
          </button>
        </div>
      </aside>

      {navCollapsed ? (
        <>
          <button
            className="nav-handle"
            type="button"
            title="展开主导航"
            aria-label="展开主导航"
            onMouseEnter={openNavPeek}
            onMouseLeave={() => closeNavPeek(220)}
            onClick={() => setNav(false)}
          >
            ›
          </button>
          <aside
            className={`nav-float ${navPeek ? 'is-open' : ''}`}
            onMouseEnter={openNavPeek}
            onMouseLeave={() => closeNavPeek()}
          >
            {navBody}
            <div className="sidenav-foot">
              <span className="muted">悬停临时展开 · 点击把手固定</span>
            </div>
          </aside>
        </>
      ) : null}

      <div className="main">
        {showTopBar ? <TopBar snapshot={snapshot} /> : null}
        <main className="content">
          <Routes>
            <Route path="/chat" element={<ChatPage snapshot={snapshot} />} />
            <Route path="/achievements" element={<AchievementsPage snapshot={snapshot} />} />
            <Route path="/review" element={<ReviewPage />} />
            <Route path="/capture" element={<CoursePage snapshot={snapshot} />} />
            <Route path="/usage" element={<UsagePage snapshot={snapshot} />} />
            <Route path="/settings" element={<SettingsPage snapshot={snapshot} />} />
            <Route path="*" element={<Navigate to="/chat" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
