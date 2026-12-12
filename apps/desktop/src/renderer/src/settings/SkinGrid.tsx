import type { PetSkinAssets } from '../pet-skins';

export function SkinGrid({
  items,
  activeId,
  switching,
  onPick
}: {
  items: PetSkinAssets[];
  activeId: string;
  switching: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <div className="settings-skin-grid">
      {items.map((item) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            className={`settings-skin-card ${selected ? 'is-active' : ''}`}
            aria-pressed={selected}
            disabled={Boolean(switching)}
            title={`切换到${item.name}`}
            onClick={() => onPick(item.id)}
          >
            <span className="settings-skin-thumb">
              <img src={item.thumb} alt="" draggable={false} />
            </span>
            <span className="settings-skin-meta">
              <b>{item.name}</b>
              <span>{selected ? '使用中' : switching === item.id ? '切换中…' : '切换'}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
