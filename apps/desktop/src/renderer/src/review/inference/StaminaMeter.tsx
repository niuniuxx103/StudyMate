export function StaminaMeter({ stamina, max }: { stamina: number; max: number }) {
  const pips = Array.from({ length: Math.max(1, max) }, (_, index) => index < stamina);
  return (
    <span className="infer-stamina" title={`推演力 ${stamina}/${max}`} aria-label={`推演力 ${stamina}/${max}`}>
      <span className="infer-stamina-label" aria-hidden>
        推演力
      </span>
      <span className="infer-stamina-pips" aria-hidden>
        {pips.map((on, index) => (
          <i key={index} className={on ? 'is-on' : ''} />
        ))}
      </span>
      <b aria-hidden>
        {stamina}/{max}
      </b>
    </span>
  );
}
