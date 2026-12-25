/** A labelled slider with its value ("Blur", "Volume"). */
export function RangeRow({ label, value, min = 0, max, step = 1, text, onChange }: { label: string; value: number; min?: number; max: number; step?: number; text: string; onChange: (v: number) => void }) {
  return (
    <label className="range-row">
      <span className="range-row-label">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} onChange={(e) => onChange(Number(e.currentTarget.value))} />
      <span className="range-row-value">{text}</span>
    </label>
  );
}
