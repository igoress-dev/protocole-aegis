import { memo, type MouseEvent } from 'react';
import { APPROACH_CORRIDORS, ARENA_RADIUS } from '../game/rules';
import type { OpticalMode, RadarPoint, Vec2 } from '../game/types';

interface TacticalRadarProps {
  opticalMode: OpticalMode;
  radarTag: string;
  cameraHeading: number;
  radarDrone: Vec2;
  radarFocus: Vec2;
  radarEntities: RadarPoint[];
  onPanToWorld: (x: number, z: number) => void;
}

const RADAR_SIZE = 104;
const HALF = RADAR_SIZE / 2;
const WORLD_SPAN = ARENA_RADIUS * 1.12;

function toRadarCoord(v: number): number {
  return HALF + (v / WORLD_SPAN) * (HALF - 6);
}

const CORRIDOR_PATHS = APPROACH_CORRIDORS.map((corridor) => ({
  id: corridor.id,
  d: corridor.waypoints
    .map(
      (wp, i) =>
        `${i === 0 ? 'M' : 'L'} ${toRadarCoord(wp.x).toFixed(1)} ${toRadarCoord(wp.z).toFixed(1)}`
    )
    .join(' '),
}));

export const TacticalRadar = memo(function TacticalRadar({
  opticalMode,
  radarTag,
  cameraHeading,
  radarDrone,
  radarFocus,
  radarEntities,
  onPanToWorld,
}: TacticalRadarProps) {
  const isFlir = opticalMode === 'flir';
  const accent = isFlir ? '#FFB84D' : '#00F0FF';
  const enemyCol = isFlir ? '#FFFFFF' : '#FF2A4B';
  const panelClass = isFlir
    ? 'aegis-panel-flir'
    : opticalMode === 'day'
      ? 'aegis-panel-day'
      : 'aegis-panel';

  const handleClick = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = e.clientX - rect.left;
    const ry = e.clientY - rect.top;
    const worldX = ((rx - HALF) / (HALF - 6)) * WORLD_SPAN;
    const worldZ = ((ry - HALF) / (HALF - 6)) * WORLD_SPAN;
    onPanToWorld(worldX, worldZ);
  };

  const focusX = toRadarCoord(radarFocus.x);
  const focusY = toRadarCoord(radarFocus.z);
  const droneX = toRadarCoord(radarDrone.x);
  const droneY = toRadarCoord(radarDrone.z);

  const headingRad = ((cameraHeading - 90) * Math.PI) / 180;
  const coneLen = 19;
  const coneHalfSpread = 0.42;
  const coneX1 = focusX + Math.cos(headingRad - coneHalfSpread) * coneLen;
  const coneY1 = focusY + Math.sin(headingRad - coneHalfSpread) * coneLen;
  const coneX2 = focusX + Math.cos(headingRad + coneHalfSpread) * coneLen;
  const coneY2 = focusY + Math.sin(headingRad + coneHalfSpread) * coneLen;

  return (
    <div
      className={`pointer-events-auto hidden sm:flex flex-col ${panelClass} p-1 select-none`}
      title="Radar Tactique — Cliquez pour déplacer la caméra sur le secteur"
    >
      <div className="flex items-center justify-between gap-1.5 px-1 pb-0.5 text-[7.5px] font-mono-num tracking-[0.08em] uppercase text-slate-300/90">
        <span className="truncate max-w-[66px]" style={{ color: accent }}>
          {radarTag}
        </span>
        <span className="shrink-0">{String(cameraHeading).padStart(3, '0')}°</span>
      </div>

      <svg
        width={RADAR_SIZE}
        height={RADAR_SIZE}
        viewBox={`0 0 ${RADAR_SIZE} ${RADAR_SIZE}`}
        onClick={handleClick}
        className="cursor-crosshair block bg-[#050912]/90 border border-white/10"
        role="img"
        aria-label="Radar tactique — cliquez pour centrer la caméra"
      >
        <circle
          cx={HALF}
          cy={HALF}
          r={HALF - 8}
          fill="none"
          stroke={accent}
          strokeOpacity="0.16"
          strokeWidth="0.7"
        />
        <circle
          cx={HALF}
          cy={HALF}
          r={(HALF - 8) * 0.62}
          fill="none"
          stroke={accent}
          strokeOpacity="0.14"
          strokeWidth="0.6"
          strokeDasharray="2 2"
        />
        <circle
          cx={HALF}
          cy={HALF}
          r={(HALF - 8) * 0.28}
          fill="none"
          stroke={accent}
          strokeOpacity="0.18"
          strokeWidth="0.6"
        />
        <line
          x1={HALF}
          y1={5}
          x2={HALF}
          y2={RADAR_SIZE - 5}
          stroke={accent}
          strokeOpacity="0.12"
          strokeWidth="0.5"
        />
        <line
          x1={5}
          y1={HALF}
          x2={RADAR_SIZE - 5}
          y2={HALF}
          stroke={accent}
          strokeOpacity="0.12"
          strokeWidth="0.5"
        />

        <text
          x={HALF}
          y={9.5}
          textAnchor="middle"
          fill={accent}
          fillOpacity="0.6"
          fontSize="6.5"
          fontFamily="JetBrains Mono, monospace"
        >
          N
        </text>

        {CORRIDOR_PATHS.map((corridor) => (
          <path
            key={corridor.id}
            d={corridor.d}
            fill="none"
            stroke={enemyCol}
            strokeOpacity="0.2"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        ))}

        <polygon
          points={`${focusX.toFixed(1)},${focusY.toFixed(1)} ${coneX1.toFixed(1)},${coneY1.toFixed(1)} ${coneX2.toFixed(1)},${coneY2.toFixed(1)}`}
          fill={accent}
          fillOpacity="0.14"
          stroke={accent}
          strokeOpacity="0.45"
          strokeWidth="0.7"
        />
        <circle
          cx={focusX}
          cy={focusY}
          r="1.7"
          fill="none"
          stroke={accent}
          strokeOpacity="0.75"
          strokeWidth="0.7"
        />

        <circle
          cx={HALF}
          cy={HALF}
          r="4.5"
          fill={accent}
          fillOpacity="0.22"
          stroke={accent}
          strokeWidth="1"
        />
        <circle cx={HALF} cy={HALF} r="1.8" fill="#FFFFFF" />

        {radarEntities.map((ent, i) => {
          const cx = toRadarCoord(ent.x);
          const cy = toRadarCoord(ent.z);
          if (ent.kind === 'gatling' || ent.kind === 'mortar') {
            return (
              <rect
                key={`t-${i}`}
                x={cx - 1.9}
                y={cy - 1.9}
                width="3.8"
                height="3.8"
                fill={ent.kind === 'mortar' ? '#FFB800' : accent}
                stroke="#050912"
                strokeWidth="0.5"
              />
            );
          }
          if (ent.kind === 'vanguard') {
            return (
              <polygon
                key={`e-${i}`}
                points={`${cx},${cy - 3} ${cx + 3},${cy} ${cx},${cy + 3} ${cx - 3},${cy}`}
                fill={isFlir ? '#FFF0C2' : '#FF2A4B'}
                stroke="#FFFFFF"
                strokeWidth="0.5"
              />
            );
          }
          if (ent.kind === 'carrier') {
            return (
              <g key={`e-${i}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="5"
                  fill="#FF2A4B"
                  fillOpacity="0.22"
                  stroke="#FFB800"
                  strokeWidth="0.8"
                />
                <polygon
                  points={`${cx},${cy - 3.6} ${cx + 3.6},${cy + 2.1} ${cx},${cy + 0.6} ${cx - 3.6},${cy + 2.1}`}
                  fill={isFlir ? '#FFFFFF' : '#FF2A4B'}
                  stroke="#FFB800"
                  strokeWidth="0.8"
                />
              </g>
            );
          }
          if (ent.kind === 'sapper') {
            return (
              <g key={`e-${i}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="3.4"
                  fill="#E024FF"
                  fillOpacity="0.22"
                  stroke="#E024FF"
                  strokeWidth="0.6"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r="1.7"
                  fill={isFlir ? '#FFFFFF' : '#E024FF'}
                />
              </g>
            );
          }
          if (ent.kind === 'manta') {
            return (
              <polygon
                key={`e-${i}`}
                points={`${cx},${cy - 3} ${cx + 2.8},${cy + 2} ${cx},${cy + 0.8} ${cx - 2.8},${cy + 2}`}
                fill={isFlir ? '#FFFFFF' : '#FF2A4B'}
                stroke={isFlir ? '#FFB84D' : '#38F6FF'}
                strokeWidth="0.8"
              />
            );
          }
          if (ent.kind === 'leviathan') {
            return (
              <g key={`e-${i}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="6"
                  fill="#FF1E42"
                  fillOpacity="0.24"
                  stroke="#FF5500"
                  strokeWidth="0.9"
                />
                <polygon
                  points={`${cx - 3},${cy - 3.8} ${cx + 3},${cy - 3.8} ${cx + 3.8},${cy + 3} ${cx - 3.8},${cy + 3}`}
                  fill={isFlir ? '#FFFFFF' : '#FF1E42'}
                  stroke="#FFB800"
                  strokeWidth="0.9"
                />
              </g>
            );
          }
          if (ent.kind === 'goliath') {
            return (
              <g key={`e-${i}`}>
                <circle
                  cx={cx}
                  cy={cy}
                  r="7.4"
                  fill="#FF1E42"
                  fillOpacity="0.28"
                  stroke="#FFB800"
                  strokeWidth="1.1"
                  strokeDasharray="3 2"
                />
                <polygon
                  points={`${cx},${cy - 4.6} ${cx + 4.3},${cy} ${cx},${cy + 4.6} ${cx - 4.3},${cy}`}
                  fill={isFlir ? '#FFFFFF' : '#FF1E42'}
                  stroke="#FFF2B2"
                  strokeWidth="0.9"
                />
                <circle cx={cx} cy={cy} r="1.6" fill="#FFB800" />
              </g>
            );
          }
          if (ent.kind === 'wasp') {
            return (
              <polygon
                key={`e-${i}`}
                points={`${cx},${cy - 2.2} ${cx + 2},${cy + 1.6} ${cx - 2},${cy + 1.6}`}
                fill={isFlir ? '#FFC978' : '#FF7B29'}
              />
            );
          }
          return (
            <circle
              key={`e-${i}`}
              cx={cx}
              cy={cy}
              r="1.5"
              fill={enemyCol}
            />
          );
        })}

        <circle
          cx={droneX}
          cy={droneY}
          r="2.6"
          fill={accent}
          fillOpacity="0.3"
        />
        <circle cx={droneX} cy={droneY} r="1.5" fill="#FFFFFF" />
      </svg>
    </div>
  );
});
