// Strike Fighters 2's text files: [Section] headings with Key=Value lines, any capitals, comments after // or ;.

export class IniSection {
  private readonly values = new Map<string, string>();
  constructor(readonly name: string) {}

  set(key: string, value: string): void {
    this.values.set(key.toLowerCase(), value);
  }

  has(key: string): boolean {
    return this.values.has(key.toLowerCase());
  }

  text(key: string): string | undefined {
    const v = this.values.get(key.toLowerCase());
    return v === undefined || v === '' ? undefined : v;
  }

  /** A number, or undefined when it is missing or not a number. */
  num(key: string): number | undefined {
    const t = this.text(key);
    if (t === undefined) return undefined;
    const n = Number.parseFloat(t);
    return Number.isFinite(n) ? n : undefined;
  }

  bool(key: string): boolean {
    return /^(true|1|yes)$/i.test(this.text(key) ?? '');
  }

  /** A list of numbers separated by commas. */
  nums(key: string): number[] {
    return (this.text(key) ?? '').split(',').map((s) => Number.parseFloat(s)).filter((n) => Number.isFinite(n));
  }

  /** The values of numbered keys in order: SystemName[001], SystemName[002]... */
  list(stem: string): string[] {
    const re = new RegExp(`^${stem.toLowerCase()}\\[(\\d+)\\]$`);
    return [...this.values]
      .flatMap(([k, v]) => { const m = re.exec(k); return m && v !== '' ? [[Number(m[1]), v] as const] : []; })
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
  }

  /** A table written as <stem>TableNumData / DeltaX / StartX / Data, as [x, y] pairs. */
  table(stem: string): Array<[number, number]> | undefined {
    const data = this.nums(`${stem}TableData`);
    const step = this.num(`${stem}TableDeltaX`);
    if (data.length < 2 || !step || step <= 0) return undefined;
    const start = this.num(`${stem}TableStartX`) ?? 0;
    const n = Math.min(data.length, this.num(`${stem}TableNumData`) ?? data.length);
    return n < 2 ? undefined : data.slice(0, n).map((y, i) => [Math.round((start + i * step) * 1e6) / 1e6, y]);
  }
}

export class Ini {
  private readonly sections = new Map<string, IniSection>();

  constructor(text: string) {
    let cur: IniSection | null = null;
    for (const raw of text.split(/\r\n|\r|\n/)) {
      const line = raw.replace(/\/\/.*$/, '').replace(/;.*$/, '').trim();
      const head = /^\[(.+)\]$/.exec(line);
      if (head) {
        const name = head[1]!.trim();
        cur = this.sections.get(name.toLowerCase()) ?? new IniSection(name);
        this.sections.set(name.toLowerCase(), cur);
        continue;
      }
      const eq = line.indexOf('=');
      if (cur && eq > 0) cur.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  }

  section(name: string): IniSection | undefined {
    return this.sections.get(name.toLowerCase());
  }

  all(): IniSection[] {
    return [...this.sections.values()];
  }
}
