import type { ReactNode } from 'react';

export function SettingsPanelHead({
  title,
  desc,
  badge
}: {
  title: string;
  desc: string;
  badge?: ReactNode;
}) {
  return (
    <div className="settings-panel-head">
      <div>
        <h2>{title}</h2>
        <p>{desc}</p>
      </div>
      {badge ? <div className="settings-panel-badge">{badge}</div> : null}
    </div>
  );
}

export function SettingsRow({
  label,
  desc,
  children
}: {
  label: string;
  desc: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="settings-row">
      <div className="settings-label">
        <b>{label}</b>
        <p>{desc}</p>
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel
}: {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="settings-seg" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? 'is-on' : ''}
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsBadge({
  tone = 'ok',
  children
}: {
  tone?: 'ok' | 'off' | 'idle';
  children: ReactNode;
}) {
  return <span className={`settings-badge settings-badge-${tone}`}>{children}</span>;
}

export function SettingsNote({ children }: { children: ReactNode }) {
  return <p className="settings-note">{children}</p>;
}
