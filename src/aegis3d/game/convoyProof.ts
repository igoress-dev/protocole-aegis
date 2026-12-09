/**
 * Lot M, M0 — what the road proof measures (plan §9.3, lot 11): along the route, the width
 * the street really leaves free on the 3D tiles (the convoy's size is the CEO's decision,
 * §10 point 8: these are its figures), and for every kilometre the tiles asked for, the
 * frames and the memory.
 *
 * Pure logic, free of three.js and of the DOM.
 */

/** `?play=<sector>&convoy=1` (development): the road proof instead of the waves. */
export interface ConvoyProofConfig {
  /** Cruise speed (km/h), `&kmh=`: the CEO's fights run between 30 and 75 km/h. */
  kmh: number;
  /** Size of the stand-in truck against the bible's Atlas (18 × 9.2 m), `&size=`; null: fitted to the route's ways, up to `CONVOY_SIZE`. */
  size: number | null;
  /** Length of the route (m), `&min=` and `&max=`. */
  minLength: number;
  maxLength: number;
  /** `&route=axes`: the widest roads only (M0); else the epic route (bridge, monument, turns). */
  route: 'epic' | 'axes';
  /** The player's ride (briefing « Mobile terrestre »): no measures on screen, only the ride's own figures. */
  ride?: boolean;
  /** Lot M2: Skitters, Sappers and Wasps attack the convoy on its way (`&fight=0`: the ride alone, for measures). */
  fight: boolean;
}

/** The convoy as the briefing launches it (lot M1): the epic route, the truck fitted to its ways. */
export const CONVOY_RIDE: ConvoyProofConfig = { kmh: 50, size: null, minLength: 1500, maxLength: 2000, route: 'epic', ride: true, fight: true };

/**
 * Size of the convoy against the bible (CEO, 2026-12-05, ADR-009): an Atlas of 27 × 13.8 m.
 * Not the × 3.5 of the units round the static Tour: at that size it passes on 73 % of the
 * widest roads of Paris, at this one on 88 %.
 */
export const CONVOY_SIZE = 1.5;

export function parseConvoyProof(search: string): ConvoyProofConfig | null {
  const params = new URLSearchParams(search);
  if (params.get('convoy') !== '1') return null;
  const num = (key: string, fallback: number, lo: number, hi: number): number => {
    const raw = params.get(key);
    const v = raw === null || raw.trim() === '' ? NaN : Number(raw);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  };
  const maxLength = num('max', 2000, 200, 3000);
  return {
    kmh: num('kmh', 50, 5, 130),
    // CEO, 2026-12-05, on the Paris measures: the convoy is 1.5 times the bible (ADR-009)
    size: params.get('size') ? num('size', CONVOY_SIZE, 0.5, 6) : null,
    minLength: Math.min(num('min', 1500, 100, 3000), maxLength),
    maxLength,
    route: params.get('route') === 'axes' ? 'axes' : 'epic',
    fight: params.get('fight') !== '0',
  };
}

/** Sideways reach of a street profile (m each side) and distance between its probes (m). */
export const PROFILE_REACH = 30;
export const PROFILE_STEP = 1;
/** Higher than this over the roadway, it is in the truck's way (walls, trees; not parked cars). */
export const OBSTACLE_OVER = 3;

export interface StreetWidth {
  /** Height of the roadway (m). */
  ground: number;
  /** Free metres to the left and to the right of the line driven, up to `PROFILE_REACH`. */
  left: number;
  right: number;
}

/** Steepest roadway believed between two profiles (rise over run): past it, the probe hit something else. */
export const SLOPE_BELIEVED = 0.3;

/**
 * Free width of a street from the heights probed across it: `heights[i]` is at
 * `(i - mid) * step` metres from the line driven (left first), null where no tile was hit.
 * The roadway is, of the probes within 3 m of the line, the one nearest to `expected` (the
 * roadway of the profile before, `run` metres back): the photogrammetry shows the top of
 * what covers a street (trees, a bridge) and the bottom of what runs beside it (a lower
 * quay). Without one (the first profile) it is their median. Each side is free up to the first probe more
 * than `OBSTACLE_OVER` above the roadway: walls, and trees too (a lower bound of the width).
 * Null when the roadway was not hit or cannot be told (every probe near the line too far
 * from `expected`, or something over the line: the street is hidden).
 */
export function streetWidth(heights: readonly (number | null)[], step = PROFILE_STEP, expected: number | null = null, run = 10): StreetWidth | null {
  const mid = (heights.length - 1) / 2;
  const near = Math.max(1, Math.round(3 / step));
  let ground = Infinity;
  let gap = Infinity;
  const around: number[] = [];
  for (let i = mid - near; i <= mid + near; i++) {
    const h = heights[i];
    if (h === null || h === undefined) continue;
    around.push(h);
    if (expected !== null && Math.abs(h - expected) < gap) {
      gap = Math.abs(h - expected);
      ground = h;
    }
  }
  if (around.length === 0) return null;
  if (expected === null) ground = around.sort((a, b) => a - b)[around.length >> 1]!;
  if (expected !== null && gap > Math.max(1.5, SLOPE_BELIEVED * run)) return null;
  const free = (dir: 1 | -1): number => {
    let k = 0;
    for (let i = mid + dir; i >= 0 && i < heights.length; i += dir) {
      const h = heights[i];
      // No tile there: neither free nor taken, the measure stops
      if (h === null || h === undefined || h > ground + OBSTACLE_OVER) break;
      k++;
    }
    return k * step;
  };
  // Something over the line itself: the map's line is on the roadway, so it is a cover (tree
  // tops, a footbridge), not a wall: the street is hidden there
  const centre = heights[mid];
  if (centre !== null && centre !== undefined && centre > ground + OBSTACLE_OVER) return null;
  return { ground, left: free(-1), right: free(1) };
}

/** One street profile of the route. */
export interface WidthSample {
  /** Distance from the start (m). */
  s: number;
  ground: number;
  left: number;
  right: number;
  /** OpenMapTiles class of the road there. */
  cls: string;
}

export interface WidthFit {
  /** Width of the vehicle (m). */
  width: number;
  /** Share of the profiles where it passes, placed at best in the street (0..1). */
  passes: number;
  /** Share where it passes keeping to the line of the map (0..1). */
  passesOnLine: number;
}

/** Room kept on each side of the vehicle (m). */
export const SIDE_MARGIN = 0.5;

export function widthFits(samples: readonly WidthSample[], widths: readonly number[]): WidthFit[] {
  return widths.map((width) => {
    let pass = 0;
    let onLine = 0;
    for (const w of samples) {
      if (w.left + w.right >= width + 2 * SIDE_MARGIN) pass++;
      if (Math.min(w.left, w.right) >= width / 2 + SIDE_MARGIN) onLine++;
    }
    const n = Math.max(1, samples.length);
    return { width, passes: pass / n, passesOnLine: onLine / n };
  });
}

export function quantileOf(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))]!;
}

/** What one kilometre of the route cost. */
export interface KilometreStats {
  /** 1 for the first kilometre. */
  km: number;
  /** Metres driven in it (the last one is shorter). */
  metres: number;
  seconds: number;
  /** Tile files downloaded (network requests to the 3D tiles servers). */
  tileRequests: number;
  /** Most requests within any 60 s ending in this kilometre. */
  peakPerMinute: number;
  /** Requests refused for the rate (HTTP 429). */
  refused: number;
  /** Frame interval (ms), frames with a street probe left out. */
  frameP50: number;
  frameP95: number;
  /** JS heap at the end of the kilometre (MB); 0 where the browser does not tell. */
  heapMb: number;
  /** Tiles loaded since the sector opened, at the end of the kilometre. */
  tilesLoaded: number;
}

/** Collects the per-kilometre figures as the truck drives. */
export class KilometreLog {
  readonly rows: KilometreStats[] = [];
  private frames: number[] = [];
  private requestTimes: number[] = [];
  private kmStartS = 0;
  private kmStartT = 0;
  private kmRequests = 0;
  private kmRefused = 0;
  private kmPeak = 0;

  /** A tile request at time `t` (s). */
  request(t: number, refused: boolean): void {
    this.kmRequests++;
    if (refused) this.kmRefused++;
    this.requestTimes.push(t);
  }

  /** Requests within the 60 s before `t`. */
  perMinute(t: number): number {
    const q = this.requestTimes;
    let drop = 0;
    while (drop < q.length && q[drop]! < t - 60) drop++;
    if (drop > 0) q.splice(0, drop);
    return q.length;
  }

  /** One frame at time `t` (s), the truck at `s` metres; `probed`: a street profile ran in it. */
  frame(t: number, s: number, intervalMs: number, probed: boolean, heapMb: number, tilesLoaded: number, last: boolean): void {
    if (!probed) this.frames.push(intervalMs);
    const rate = this.perMinute(t);
    if (rate > this.kmPeak) this.kmPeak = rate;
    if (s - this.kmStartS >= 1000 || (last && s > this.kmStartS)) {
      this.rows.push({
        km: this.rows.length + 1,
        metres: s - this.kmStartS,
        seconds: t - this.kmStartT,
        tileRequests: this.kmRequests,
        peakPerMinute: this.kmPeak,
        refused: this.kmRefused,
        frameP50: quantileOf(this.frames, 0.5),
        frameP95: quantileOf(this.frames, 0.95),
        heapMb,
        tilesLoaded,
      });
      this.frames = [];
      this.kmStartS = s;
      this.kmStartT = t;
      this.kmRequests = 0;
      this.kmRefused = 0;
      this.kmPeak = 0;
    }
  }
}

export interface ProofSummary {
  /** Length of the route (m) and metres by road class. */
  length: number;
  byClass: Record<string, number>;
  profiles: number;
  /** Profiles where the roadway could not be told (under trees, under a bridge): not in the widths. */
  hidden: number;
  /** Free width of the street (left + right), over the profiles (m). */
  widthMin: number;
  widthP10: number;
  widthP50: number;
  fits: WidthFit[];
  /** Steepest slope between two profiles (%), and height gained and lost (m). */
  slopeMaxPct: number;
  climb: number;
  descent: number;
  km: KilometreStats[];
  /** The epic route's sights: bridge crossed (m), nearest to the monument (m), turns. */
  sights: { bridge: number; ramp: number; monument: number; turns: number } | null;
  /** The truck's size against the bible, the width of way it was fitted to (m), and the route's zones as text. */
  truck: { size: number; fittedTo: number | null } | null;
  zones: string[];
}

export function summarizeProof(
  routeLength: number,
  byClass: Record<string, number>,
  samples: readonly WidthSample[],
  widths: readonly number[],
  km: readonly KilometreStats[],
  hidden = 0,
  sights: ProofSummary['sights'] = null,
  truck: ProofSummary['truck'] = null,
  zones: string[] = []
): ProofSummary {
  const total = samples.map((w) => w.left + w.right);
  let slopeMax = 0;
  let climb = 0;
  let descent = 0;
  for (let i = 1; i < samples.length; i++) {
    const ds = samples[i]!.s - samples[i - 1]!.s;
    const dy = samples[i]!.ground - samples[i - 1]!.ground;
    if (ds <= 0) continue;
    slopeMax = Math.max(slopeMax, (Math.abs(dy) / ds) * 100);
    if (dy > 0) climb += dy;
    else descent -= dy;
  }
  return {
    length: routeLength,
    byClass,
    profiles: samples.length,
    hidden,
    widthMin: total.length ? Math.min(...total) : 0,
    widthP10: quantileOf(total, 0.1),
    widthP50: quantileOf(total, 0.5),
    fits: widthFits(samples, widths),
    slopeMaxPct: slopeMax,
    climb,
    descent,
    km: [...km],
    sights,
    truck,
    zones,
  };
}

const r0 = (x: number): string => String(Math.round(x));
const r1 = (x: number): string => (Math.round(x * 10) / 10).toFixed(1);
const pct = (x: number): string => `${Math.round(x * 100)} %`;

/** The proof as text, for the console and the plan. */
export function formatProof(p: ProofSummary): string {
  const classes = Object.entries(p.byClass)
    .sort((a, b) => b[1] - a[1])
    .map(([c, m]) => `${c} ${r0(m)} m`)
    .join(', ');
  const lines = [
    `Itinéraire : ${r0(p.length)} m (${classes})`,
    ...(p.sights
      ? [
          `Passages : ${p.sights.bridge > 0 ? `pont de ${r0(p.sights.bridge)} m` : 'pas de pont'}${p.sights.ramp > 0 ? ` · échangeur ${r0(p.sights.ramp)} m` : ''} · monument à ${r0(p.sights.monument)} m · ${p.sights.turns} virage(s)`,
        ]
      : []),
    ...(p.truck ? [`Camion : ${p.truck.size} fois la bible${p.truck.fittedTo === null ? ' (taille imposée)' : ` (ajusté à des voies de ${r0(p.truck.fittedTo)} m entre bâtiments)`}`] : []),
    ...(p.zones.length > 0 ? [`Zones : ${p.zones.join(' → ')}`] : []),
    `Largeur libre (${p.profiles} profils mesurés, ${p.hidden} cachés par des arbres ou un pont) : mini ${r1(p.widthMin)} m · 10e centile ${r1(p.widthP10)} m · médiane ${r1(p.widthP50)} m`,
    ...p.fits.map((f) => `  véhicule de ${r1(f.width)} m : passe sur ${pct(f.passes)} du trajet (${pct(f.passesOnLine)} sans quitter la ligne de la carte)`),
    `Relief : pente maxi ${r1(p.slopeMaxPct)} % · +${r1(p.climb)} m / -${r1(p.descent)} m`,
    ...p.km.map(
      (k) =>
        `km ${k.km} (${r0(k.metres)} m en ${r0(k.seconds)} s) : ${k.tileRequests} requêtes de tuiles, pointe ${k.peakPerMinute}/min, ${k.refused} refusées (429) · image p50 ${r1(k.frameP50)} ms, p95 ${r1(k.frameP95)} ms · mémoire JS ${r0(k.heapMb)} Mo · ${k.tilesLoaded} tuiles chargées depuis le départ`
    ),
  ];
  return lines.join('\n');
}
