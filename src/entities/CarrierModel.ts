import * as THREE from 'three';
import { getStealthPbrTextures } from '../core/GraphicsPipeline';

export type CarrierFlightState =
  | 'HOVER_IDLE'
  | 'CRUISE_PATROL'
  | 'DEPLOY_SWARM'
  | 'ENGINE_DAMAGE'
  | 'FOLLOW_CURSOR';

export interface CarrierUpdateOptions {
  flightSpeed?: number; // Default 1.0 (0.4..2.2)
  hoverAltitude?: number; // Default 14 (6..45)
  groundY?: number; // Surface Y below carrier for Skitter landing & downwash (default 0)
  cursorTarget?: THREE.Vector3 | null;
  patrolCenter?: THREE.Vector3;
  patrolRadius?: number;
  patrolPhaseOffset?: number;
  rampManualOverride?: boolean | null;
  onSkitterLanded?: (worldPos: THREE.Vector3, forwardDir: THREE.Vector3) => void;
}

interface DroppedSkitter {
  group: THREE.Group;
  legs: THREE.Group[];
  active: boolean;
  landed: boolean;
  bouncePhase: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  scuttlePhase: number;
  life: number;
  notifiedExternal: boolean;
}

interface CarrierParticle {
  active: boolean;
  kind: 'ember' | 'mist' | 'smoke';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
}

// Reusable scratch objects (zero per-frame GC)
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _colorScratch = new THREE.Color();

/**
 * Helper to create a crisp glowing contour strip following a 3D polyline path.
 */
function createGlowingContourTube(
  points: Array<[number, number, number]>,
  radius: number,
  mat: THREE.Material
): THREE.Mesh {
  const curvePath = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 0; i < points.length - 1; i++) {
    const a = new THREE.Vector3(...points[i]);
    const b = new THREE.Vector3(...points[i + 1]);
    curvePath.add(new THREE.LineCurve3(a, b));
  }
  const geo = new THREE.TubeGeometry(
    curvePath,
    Math.max(12, points.length * 8),
    radius,
    6,
    false
  );
  return new THREE.Mesh(geo, mat);
}

/**
 * Builds a high-detail articulated robotic arachnid Skitter passenger (for the 8-unit drop cascade),
 * featuring bent 2-segment spider legs, faceted stealth carapace, twin crimson eyes & dorsal core.
 */
function createDropSkitterMesh(
  armorMat: THREE.Material,
  darkMat: THREE.Material,
  glowMat: THREE.Material
): { group: THREE.Group; legs: THREE.Group[] } {
  const group = new THREE.Group();

  // Faceted armored cephalothorax + abdomen
  const torso = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), armorMat);
  torso.scale.set(1.18, 0.56, 1.38);
  torso.position.set(0, 0.52, 0.04);
  group.add(torso);

  const rearPod = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.34, 0.52), darkMat);
  rearPod.position.set(0, 0.56, -0.38);
  rearPod.rotation.x = -0.18;
  group.add(rearPod);

  // Luminous dorsal weak-point node + twin glowing crimson optical eyes (matching Carrier.jpg!)
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), glowMat);
  core.position.set(0, 0.76, -0.18);
  group.add(core);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 6), glowMat);
    eye.position.set(side * 0.16, 0.52, 0.56);
    group.add(eye);
  }

  // 6 bent 2-segment mechanical arachnid legs (upper femur + angled lower tibia claw)
  const legs: THREE.Group[] = [];
  const femurGeo = new THREE.BoxGeometry(0.085, 0.085, 0.46);
  femurGeo.translate(0, 0, 0.23);
  const tibiaGeo = new THREE.CylinderGeometry(0.045, 0.018, 0.68, 5);
  tibiaGeo.translate(0, -0.34, 0);

  const legConfigs: Array<{ z: number; yaw: number }> = [
    { z: 0.34, yaw: 0.42 },
    { z: 0.02, yaw: 0.0 },
    { z: -0.3, yaw: -0.45 },
  ];

  for (const side of [-1, 1]) {
    for (const cfg of legConfigs) {
      const legRoot = new THREE.Group();
      legRoot.position.set(side * 0.34, 0.52, cfg.z);
      legRoot.rotation.y = side * (Math.PI * 0.5 - cfg.yaw);

      const femur = new THREE.Mesh(femurGeo, darkMat);
      femur.rotation.x = -0.58; // Knee lifts upward
      legRoot.add(femur);

      const kneeJoint = new THREE.Mesh(
        new THREE.SphereGeometry(0.065, 6, 5),
        armorMat
      );
      kneeJoint.position.set(0, 0.25, 0.39);
      legRoot.add(kneeJoint);

      const tibia = new THREE.Mesh(tibiaGeo, armorMat);
      tibia.position.set(0, 0.25, 0.39);
      tibia.rotation.x = 0.34; // Claw angles down & outward
      legRoot.add(tibia);

      group.add(legRoot);
      legs.push(legRoot);
    }
  }

  return { group, legs };
}

/**
 * Creates the sculpted multi-tiered tapered turbine nacelle geometry using LatheGeometry
 * (flared intake cowl, stepped bevel collar, thick armored barrel, recessed waist, exhaust rim).
 */
function createSculptedNacelleLatheGeometry(): THREE.LatheGeometry {
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.72, -1.78), // Exhaust rim inner
    new THREE.Vector2(0.88, -1.78), // Exhaust lip outer
    new THREE.Vector2(1.06, -1.32), // Lower nozzle taper
    new THREE.Vector2(1.16, -0.95), // Lower armor skirt
    new THREE.Vector2(1.18, -0.15), // Main heavy barrel
    new THREE.Vector2(1.08, 0.0), // Mid cooling groove
    new THREE.Vector2(1.16, 0.16), // Upper armored shroud
    new THREE.Vector2(1.12, 1.05), // Upper barrel
    new THREE.Vector2(1.02, 1.38), // Upper intake collar
    new THREE.Vector2(0.94, 1.98), // Flared intake lip outer
    new THREE.Vector2(0.78, 2.02), // Intake rim top
    new THREE.Vector2(0.7, 1.48), // Recessed intake throat
  ];
  return new THREE.LatheGeometry(profile, 18);
}

/**
 * Standalone, AAA sculpted PBR Heavy Autonomous VTOL Dropship "CARRIER"
 * (350 HP · 4 Articulated Tilt-Thrusters · Deeply Recessed Illuminated Crimson Bay · 8-Skitter Drop).
 * Built with beveled ExtrudeGeometry stealth hull, LatheGeometry jet nacelles, simplex-noise PBR normal/roughness
 * maps, and volumetric plasma afterburner shaders.
 */
export class CarrierModel {
  public readonly group = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly skitterWorldGroup = new THREE.Group();

  // Key articulated sub-assemblies
  private readonly nacellePivots: THREE.Group[] = [];
  private readonly turbineFans: THREE.Group[] = [];
  private readonly plumeOuterMeshes: THREE.Mesh[] = [];
  private readonly plumeInnerMeshes: THREE.Mesh[] = [];
  private readonly thrusterNozzleMats: THREE.MeshStandardMaterial[] = [];
  private readonly rampPivot = new THREE.Group();
  private readonly sensorTurret = new THREE.Group();
  public readonly weakPointMesh: THREE.Mesh;

  // Dynamic lights
  private readonly bayLight: THREE.PointLight;
  private readonly thrusterLight: THREE.PointLight;
  private readonly underGlowLight: THREE.PointLight;

  // Materials for FLIR thermal switching & damage flashes
  private readonly hullMat: THREE.MeshPhysicalMaterial;
  private readonly darkMetalMat: THREE.MeshStandardMaterial;
  private readonly crimsonStripMat: THREE.MeshStandardMaterial;
  private readonly weakPointMat: THREE.MeshStandardMaterial;
  private readonly bayInteriorMat: THREE.MeshStandardMaterial;
  private readonly bayLightStripMat: THREE.MeshBasicMaterial;
  private readonly plumeUniforms = { uTime: { value: 0 } };

  // Pooled 8-Skitter deployment units (parented in world space via skitterWorldGroup)
  private readonly droppedSkitters: DroppedSkitter[] = [];

  // Pooled soft-sprite thruster embers, rooftop downwash mist, and engine-damage smoke
  private readonly particlePoints: THREE.Points;
  private readonly particlePositions: Float32Array;
  private readonly particleColors: Float32Array;
  private readonly particleTexture: THREE.CanvasTexture;
  private readonly particles: CarrierParticle[] = [];
  private static readonly MAX_PARTICLES = 180;

  // Kinematic & animation state
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public yaw = 0;
  private pitch = 0;
  private roll = 0;
  private nacelleTilt = 0; // radians: 0 = vertical hover, +0.55 = forward cruise, -0.25 = air-brake
  private rampAngle = 0; // 0 = closed, ~0.74 rad (42°) = open
  private elapsed = 0;
  private patrolAngle = 0;
  private lastState: CarrierFlightState = 'HOVER_IDLE';

  // DEPLOY_SWARM sequence sub-state
  private deployTimer = 0;
  private deployPhase: 'approach' | 'opening' | 'dropping' | 'closing' | 'done' = 'done';
  private skittersDroppedCount = 0;
  private nextDropTime = 0;
  private hitFlashTimer = 0;
  private isFlir = false;

  constructor(options?: { scale?: number; enablePointLights?: boolean }) {
    const scale = options?.scale ?? 1.0;
    const enableLights = options?.enablePointLights ?? true;
    this.group.name = 'OBSIDIAN_Carrier_VTOL';
    this.group.add(this.bodyGroup);
    this.bodyGroup.scale.setScalar(scale);

    const maps = getStealthPbrTextures(8);

    // Primary wet matte obsidian stealth armor (MeshPhysicalMaterial + Sobel normalMap + rain clearcoat)
    this.hullMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: maps.map,
      normalMap: maps.normalMap,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: maps.roughnessMap,
      metalnessMap: maps.metalnessMap,
      roughness: 0.5,
      metalness: 0.72,
      clearcoat: 0.44, // Rain-slick specular sheen on beveled stealth armor!
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.75,
    });

    // Heavy structural gunmetal titanium (intakes, nacelle clamps, actuators, outer nozzle shrouds)
    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x262f3e,
      normalMap: maps.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.48,
      metalness: 0.76,
      envMapIntensity: 1.45,
    });

    // HDR Glowing crimson tactical contour LEDs (>1.0 luminance triggers selective MipmapBlur Bloom!)
    this.crimsonStripMat = new THREE.MeshStandardMaterial({
      color: 0xff1636,
      emissive: 0xff0d2c,
      emissiveIntensity: 3.1,
      roughness: 0.18,
      metalness: 0.1,
    });

    // Exposed luminous vulnerability core (golden-amber pulsing dorsal reactor dome)
    this.weakPointMat = new THREE.MeshStandardMaterial({
      color: 0xffc638,
      emissive: 0xff6d14,
      emissiveIntensity: 3.2,
      roughness: 0.16,
      metalness: 0.2,
    });

    // Deep crimson illuminated cargo bay walls
    this.bayInteriorMat = new THREE.MeshStandardMaterial({
      color: 0x3b050d,
      emissive: 0xe60c24,
      emissiveIntensity: 1.55,
      roughness: 0.42,
      metalness: 0.35,
      side: THREE.DoubleSide,
    });

    // High-intensity crimson interior bay light tubes
    this.bayLightStripMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.22, 0.28),
    });

    // ================= 1. SCULPTED BEVELED STEALTH HULL (+Z = forward nose, -Z = tail) =================
    // Upper armored stealth canopy carapace (ExtrudeGeometry side profile -> bevels on every chine!)
    const upperProfile = new THREE.Shape();
    upperProfile.moveTo(-4.8, 0.35); // Rear tail join
    upperProfile.lineTo(-3.4, 1.72); // Rear dorsal slope
    upperProfile.lineTo(1.65, 2.02); // High forward dorsal crown
    upperProfile.lineTo(4.35, 1.54); // Forward armored forehead bevel
    upperProfile.lineTo(5.78, 0.62); // Blunt stealth nose prow top
    upperProfile.lineTo(5.72, 0.04); // Nose chin above sensor turret
    upperProfile.lineTo(4.1, -0.25); // Overhang above drop bay mouth
    upperProfile.lineTo(-4.8, -0.25); // Base of upper deck
    upperProfile.closePath();

    const upperGeo = new THREE.ExtrudeGeometry(upperProfile, {
      depth: 3.3,
      bevelEnabled: true,
      bevelThickness: 0.56,
      bevelSize: 0.36,
      bevelSegments: 2,
    });
    // Center along X (after rotating Y = -PI/2 so shape +X maps to world +Z)
    upperGeo.translate(0, 0, -1.65);
    upperGeo.rotateY(-Math.PI / 2);
    const upperHull = new THREE.Mesh(upperGeo, this.hullMat);
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.bodyGroup.add(upperHull);

    // Sculpted Dorsal Spine Armor Ridge (tiered stealth plates along top centerline)
    const spineProfile = new THREE.Shape();
    spineProfile.moveTo(-3.1, 1.75);
    spineProfile.lineTo(1.45, 2.15);
    spineProfile.lineTo(3.55, 1.75);
    spineProfile.lineTo(3.25, 1.48);
    spineProfile.lineTo(-2.9, 1.48);
    spineProfile.closePath();
    const spineGeo = new THREE.ExtrudeGeometry(spineProfile, {
      depth: 1.55,
      bevelEnabled: true,
      bevelThickness: 0.28,
      bevelSize: 0.18,
      bevelSegments: 2,
    });
    spineGeo.translate(0, 0, -0.775);
    spineGeo.rotateY(-Math.PI / 2);
    const dorsalSpine = new THREE.Mesh(spineGeo, this.hullMat);
    dorsalSpine.castShadow = true;
    this.bodyGroup.add(dorsalSpine);

    // Sculpted Lower Side Cheek Bulkheads (flanking a genuinely HOLLOW recessed ventral drop bay!)
    const cheekProfile = new THREE.Shape();
    cheekProfile.moveTo(-4.6, 0.1);
    cheekProfile.lineTo(3.6, 0.1);
    cheekProfile.lineTo(4.05, -0.35); // Angled bay mouth side cheek
    cheekProfile.lineTo(2.75, -1.32); // Front-lower armored chin
    cheekProfile.lineTo(-3.8, -1.28); // Rear belly keel
    cheekProfile.lineTo(-4.8, -0.58);
    cheekProfile.closePath();

    const cheekGeo = new THREE.ExtrudeGeometry(cheekProfile, {
      depth: 0.72,
      bevelEnabled: true,
      bevelThickness: 0.18,
      bevelSize: 0.16,
      bevelSegments: 2,
    });
    cheekGeo.translate(0, 0, -0.36);
    cheekGeo.rotateY(-Math.PI / 2);

    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(cheekGeo, this.hullMat);
      cheek.position.set(side * 1.92, 0, 0);
      cheek.castShadow = true;
      cheek.receiveShadow = true;
      this.bodyGroup.add(cheek);

      // Heavy angled mid-fuselage armored side sponson
      const sponson = new THREE.Mesh(
        new THREE.BoxGeometry(0.76, 1.32, 6.2),
        this.hullMat
      );
      sponson.position.set(side * 2.48, 0.15, -0.35);
      sponson.rotation.z = side * -0.16;
      sponson.castShadow = true;
      this.bodyGroup.add(sponson);

      // Lower side armored auxiliary fuel/battery pod
      const lowerPod = new THREE.Mesh(
        new THREE.BoxGeometry(0.74, 0.76, 3.05),
        this.darkMetalMat
      );
      lowerPod.position.set(side * 2.28, -0.92, -2.05);
      lowerPod.rotation.z = side * 0.12;
      this.bodyGroup.add(lowerPod);

      // Deeply recessed heavy armored side air-intake cowling (just ahead of front wing root)
      const intakeHousing = new THREE.Mesh(
        new THREE.BoxGeometry(1.12, 1.38, 2.25),
        this.hullMat
      );
      intakeHousing.position.set(side * 2.42, 0.88, 1.15);
      intakeHousing.rotation.z = side * -0.1;
      this.bodyGroup.add(intakeHousing);

      const intakeCavity = new THREE.Mesh(
        new THREE.BoxGeometry(0.88, 1.08, 0.35),
        this.darkMetalMat
      );
      intakeCavity.position.set(side * 2.46, 0.88, 2.15);
      this.bodyGroup.add(intakeCavity);

      // 6 sharp angled intake louver slats
      for (let slat = 0; slat < 6; slat++) {
        const louver = new THREE.Mesh(
          new THREE.BoxGeometry(0.82, 0.075, 0.32),
          this.darkMetalMat
        );
        louver.position.set(side * 2.52, 0.44 + slat * 0.175, 2.26);
        louver.rotation.x = -0.38;
        this.bodyGroup.add(louver);
      }

      // Forward nose cheek vertical louvered heat-vent
      const cheekVent = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.82, 0.75),
        this.darkMetalMat
      );
      cheekVent.position.set(side * 1.98, 0.48, 3.85);
      cheekVent.rotation.y = side * -0.24;
      this.bodyGroup.add(cheekVent);
    }

    // Solid Rear Bulkhead closing the back of the hollow cargo bay
    const rearBulkhead = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 1.65, 3.85),
      this.hullMat
    );
    rearBulkhead.position.set(0, -0.45, -2.65);
    this.bodyGroup.add(rearBulkhead);

    // ================= 2. ICONIC GLOWING CRIMSON TACTICAL CONTOUR STRIPS =================
    // Placed cleanly OUTSIDE the beveled ExtrudeGeometry envelope (half-width = 1.65 + 0.56 = 2.21)
    for (const side of [-1, 1]) {
      // Upper nose brow broken-chevron contour strip (signature look from Carrier.jpg!)
      const upperNoseTube = createGlowingContourTube(
        [
          [side * 2.25, 1.56, 1.25],
          [side * 2.25, 1.34, 3.82],
          [side * 2.18, 1.04, 4.98],
          [side * 2.08, 0.44, 5.42],
        ],
        0.056,
        this.crimsonStripMat
      );
      this.bodyGroup.add(upperNoseTube);

      // Lower mid-hull cheek LED chevron running forward above intake and kinking down
      const cheekTube = createGlowingContourTube(
        [
          [side * 2.94, 0.72, 0.05],
          [side * 2.92, 0.96, 2.32],
          [side * 2.42, 0.78, 3.72],
          [side * 2.28, 0.16, 4.18],
        ],
        0.054,
        this.crimsonStripMat
      );
      this.bodyGroup.add(cheekTube);

      // Subtle crimson status lights underneath nose overhang above drop bay
      const bayWarningLed = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.07, 0.16),
        this.crimsonStripMat
      );
      bayWarningLed.position.set(side * 0.85, -0.22, 4.24);
      this.bodyGroup.add(bayWarningLed);
    }

    // ================= 3. AUTONOMOUS VENTRAL OPTICAL SENSOR TURRET =================
    this.sensorTurret.position.set(0, -0.28, 5.18);
    const turretHousing = new THREE.Mesh(
      new THREE.BoxGeometry(1.75, 0.58, 1.05),
      this.darkMetalMat
    );
    this.sensorTurret.add(turretHousing);

    const turretBevel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.36, 0.68, 14),
      this.hullMat
    );
    turretBevel.rotation.x = Math.PI / 2;
    turretBevel.position.set(0, -0.02, 0.4);
    this.sensorTurret.add(turretBevel);

    // Multi-optic crimson & glass target acquisition lenses
    const mainLensRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.22, 0.04, 8, 16),
      this.darkMetalMat
    );
    mainLensRing.position.set(0, -0.02, 0.74);
    this.sensorTurret.add(mainLensRing);

    const mainLens = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 12, 10),
      this.crimsonStripMat
    );
    mainLens.position.set(0, -0.02, 0.72);
    this.sensorTurret.add(mainLens);

    for (const side of [-1, 1]) {
      const sideOptic = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.14, 0.45, 10),
        this.darkMetalMat
      );
      sideOptic.rotation.x = Math.PI / 2;
      sideOptic.position.set(side * 0.56, -0.02, 0.46);
      this.sensorTurret.add(sideOptic);

      const auxLens = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 8, 6),
        this.crimsonStripMat
      );
      auxLens.position.set(side * 0.56, -0.02, 0.68);
      this.sensorTurret.add(auxLens);
    }
    this.bodyGroup.add(this.sensorTurret);

    // ================= 4. LUMINOUS VULNERABILITY WEAK-POINT CORE =================
    // Exposed glowing dorsal thermal reactor dome recessed in armored collar (2.0× Crit Weak Point)
    const weakSocket = new THREE.Mesh(
      new THREE.CylinderGeometry(0.86, 1.08, 0.36, 8),
      this.darkMetalMat
    );
    weakSocket.position.set(0, 2.34, -0.55);
    this.bodyGroup.add(weakSocket);

    const weakCollar = new THREE.Mesh(
      new THREE.TorusGeometry(0.82, 0.08, 8, 16),
      this.hullMat
    );
    weakCollar.rotation.x = Math.PI / 2;
    weakCollar.position.set(0, 2.52, -0.55);
    this.bodyGroup.add(weakCollar);

    this.weakPointMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.62, 1),
      this.weakPointMat
    );
    this.weakPointMesh.scale.set(1.12, 0.68, 1.32);
    this.weakPointMesh.position.set(0, 2.6, -0.55);
    this.bodyGroup.add(this.weakPointMesh);

    // ================= 5. TAPERED TAIL BOOM & SWEPT V-SHAPED REAR STABILIZER =================
    const tailBoom = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.48, 4.9, 6),
      this.hullMat
    );
    tailBoom.rotation.x = Math.PI / 2;
    tailBoom.scale.set(1.18, 1.0, 0.72);
    tailBoom.position.set(0, 0.38, -6.45);
    this.bodyGroup.add(tailBoom);

    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(1.75, 0);
    finShape.lineTo(0.85, 2.85);
    finShape.lineTo(-0.35, 2.55);
    finShape.closePath();
    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.05,
      bevelSegments: 1,
    });
    finGeo.translate(-0.8, 0, -0.08);
    finGeo.rotateY(-Math.PI / 2);

    for (const side of [-1, 1]) {
      const vFin = new THREE.Mesh(finGeo, this.hullMat);
      vFin.position.set(side * 0.72, 0.62, -7.85);
      vFin.rotation.z = side * -0.58;
      this.bodyGroup.add(vFin);

      const vFinEdge = new THREE.Mesh(
        new THREE.BoxGeometry(0.07, 1.85, 0.12),
        this.crimsonStripMat
      );
      vFinEdge.position.set(side * 1.45, 1.55, -7.08);
      vFinEdge.rotation.z = side * -0.58;
      vFinEdge.rotation.x = -0.32;
      this.bodyGroup.add(vFinEdge);
    }

    // ================= 6. STUB WINGS & 4 SCULPTED ARTICULATED VTOL TILT-THRUSTER NACELLES =================
    const pylonConfigs: Array<{ x: number; y: number; z: number; isFront: boolean }> = [
      { x: -4.95, y: 0.84, z: 1.55, isFront: true },
      { x: 4.95, y: 0.84, z: 1.55, isFront: true },
      { x: -4.55, y: 0.66, z: -3.25, isFront: false },
      { x: 4.55, y: 0.66, z: -3.25, isFront: false },
    ];

    const nacelleLatheGeo = createSculptedNacelleLatheGeometry();

    // Dual-layer volumetric afterburner plasma shader
    const createPlumeShader = (isInner: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.plumeUniforms.uTime,
          uIsInner: { value: isInner ? 1.0 : 0.0 },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vUv = uv;
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPos.xyz;
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uIsInner;
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            float along = clamp(vUv.y, 0.0, 1.0);
            float ndotv = abs(dot(normalize(vNormal), normalize(vViewPos)));
            float softEdge = pow(ndotv, 1.25);
            float wave1 = sin(uTime * 46.0 - along * 22.0 + vUv.x * 12.56);
            float wave2 = cos(uTime * 68.0 - along * 30.0 - vUv.x * 18.84);
            float flicker = 0.8 + 0.14 * wave1 + 0.08 * wave2;
            float longitudinal = smoothstep(0.0, 0.58, along) * smoothstep(1.0, 0.84, along);
            float alpha = softEdge * longitudinal * flicker * (uIsInner > 0.5 ? 0.96 : 0.78);

            vec3 tipCol = vec3(1.0, 0.14, 0.03);
            vec3 midCol = vec3(1.0, 0.46, 0.09);
            vec3 hotCol = vec3(1.0, 0.95, 0.78);
            vec3 col = mix(tipCol, midCol, smoothstep(0.06, 0.55, along));
            col = mix(col, hotCol, smoothstep(0.48, 0.94, along) * (0.65 + 0.35 * uIsInner));

            // HDR luminance (>1.0) feeds pmndrs MipmapBlur Bloom cleanly!
            gl_FragColor = vec4(col * (1.55 + uIsInner * 0.7), alpha);
          }
        `,
      });

    const plumeOuterMatBase = createPlumeShader(false);
    const plumeInnerMatBase = createPlumeShader(true);

    // Hot orange-red inner glow material for upper intake rim reflection
    const intakeGlowMat = new THREE.MeshStandardMaterial({
      color: 0x381208,
      emissive: 0xff5a18,
      emissiveIntensity: 1.8,
      roughness: 0.3,
      metalness: 0.6,
    });

    for (const cfg of pylonConfigs) {
      const side = Math.sign(cfg.x);
      const span = Math.abs(cfg.x) - 2.15;

      // Sculpted tapered stub wing pylon connecting hull to nacelle gimbal
      const wing = new THREE.Mesh(
        new THREE.BoxGeometry(span, 0.56, cfg.isFront ? 1.65 : 1.38),
        this.hullMat
      );
      wing.position.set(side * (2.15 + span * 0.5), cfg.y + 0.24, cfg.z);
      wing.rotation.z = side * -0.07;
      wing.castShadow = true;
      this.bodyGroup.add(wing);

      // Under-wing weapon/hydraulic hardpoint pod
      const pylonPod = new THREE.Mesh(
        new THREE.BoxGeometry(span * 0.42, 0.34, 0.75),
        this.darkMetalMat
      );
      pylonPod.position.set(side * (2.15 + span * 0.38), cfg.y - 0.16, cfg.z - 0.05);
      this.bodyGroup.add(pylonPod);

      // Reinforced gimbal collar at wingtip
      const gimbalRing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.46, 0.46, 0.85, 10),
        this.darkMetalMat
      );
      gimbalRing.rotation.z = Math.PI / 2;
      gimbalRing.position.set(cfg.x - side * 0.92, cfg.y + 0.12, cfg.z);
      this.bodyGroup.add(gimbalRing);

      // Crisp glowing crimson leading-edge wing strip
      const wingStrip = new THREE.Mesh(
        new THREE.BoxGeometry(span * 0.94, 0.09, 0.13),
        this.crimsonStripMat
      );
      wingStrip.position.set(
        side * (2.15 + span * 0.5),
        cfg.y + 0.26,
        cfg.z + (cfg.isFront ? 0.84 : 0.7)
      );
      this.bodyGroup.add(wingStrip);

      // Articulated Tilt-Thruster Nacelle Pivot (rotates around local X-axis!)
      const pivot = new THREE.Group();
      pivot.position.set(cfg.x, cfg.y, cfg.z);

      // Sculpted LatheGeometry multi-stepped jet nacelle body
      const podBody = new THREE.Mesh(nacelleLatheGeo, this.hullMat);
      podBody.castShadow = true;
      podBody.receiveShadow = true;
      pivot.add(podBody);

      // Heavy vertical armored side clamp ribs flanking the turbine barrel (signature look from Carrier.jpg!)
      for (const clampAngle of [-0.55, 0.55, Math.PI - 0.55, Math.PI + 0.55]) {
        const clamp = new THREE.Mesh(
          new THREE.BoxGeometry(0.32, 2.35, 0.44),
          this.darkMetalMat
        );
        clamp.position.set(
          Math.cos(clampAngle) * 1.12,
          0.02,
          Math.sin(clampAngle) * 1.12
        );
        clamp.rotation.y = -clampAngle;
        pivot.add(clamp);
      }

      // Upper intake hot inner rim & spinning multi-blade turbine fan
      const intakeGlowRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.76, 0.075, 8, 18),
        intakeGlowMat
      );
      intakeGlowRing.rotation.x = Math.PI / 2;
      intakeGlowRing.position.y = 1.62;
      pivot.add(intakeGlowRing);

      const fanGroup = new THREE.Group();
      fanGroup.position.y = 1.56;
      const fanHub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.24, 0.25, 10),
        this.darkMetalMat
      );
      fanGroup.add(fanHub);
      for (let b = 0; b < 6; b++) {
        const blade = new THREE.Mesh(
          new THREE.BoxGeometry(0.14, 0.04, 0.68),
          this.darkMetalMat
        );
        const a = (b / 6) * Math.PI * 2;
        blade.position.set(Math.sin(a) * 0.36, 0, Math.cos(a) * 0.36);
        blade.rotation.y = a;
        blade.rotation.z = 0.35;
        fanGroup.add(blade);
      }
      pivot.add(fanGroup);
      this.turbineFans.push(fanGroup);

      // Dark charred outer exhaust nozzle shroud (authentic obsidian metal exterior!)
      const nozzleOuter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.88, 0.72, 0.58, 16, 1, true),
        this.darkMetalMat
      );
      nozzleOuter.position.y = -1.94;
      pivot.add(nozzleOuter);

      // Molten fiery orange-red INNER exhaust throat & core glow (only glows from INSIDE!)
      const nozzleMat = new THREE.MeshStandardMaterial({
        color: 0x3a1208,
        emissive: 0xff4c12,
        emissiveIntensity: 3.1,
        roughness: 0.28,
        metalness: 0.4,
        side: THREE.DoubleSide,
      });
      this.thrusterNozzleMats.push(nozzleMat);

      const nozzleInnerThroat = new THREE.Mesh(
        new THREE.CylinderGeometry(0.68, 0.62, 0.52, 14, 1, true),
        nozzleMat
      );
      nozzleInnerThroat.position.y = -1.92;
      pivot.add(nozzleInnerThroat);

      const nozzleCoreDisc = new THREE.Mesh(
        new THREE.CircleGeometry(0.64, 14),
        nozzleMat
      );
      nozzleCoreDisc.rotation.x = Math.PI / 2;
      nozzleCoreDisc.position.y = -1.78;
      pivot.add(nozzleCoreDisc);

      // Multi-layered flickering afterburner plasma plumes
      const outerGeo = new THREE.ConeGeometry(0.76, 4.2, 14, 1, true);
      outerGeo.rotateX(Math.PI);
      outerGeo.translate(0, -2.1, 0);
      const outerPlume = new THREE.Mesh(outerGeo, plumeOuterMatBase.clone());
      outerPlume.position.y = -2.02;
      pivot.add(outerPlume);
      this.plumeOuterMeshes.push(outerPlume);

      const innerGeo = new THREE.ConeGeometry(0.42, 2.85, 12);
      innerGeo.rotateX(Math.PI);
      innerGeo.translate(0, -1.42, 0);
      const innerPlume = new THREE.Mesh(innerGeo, plumeInnerMatBase.clone());
      innerPlume.position.y = -1.98;
      pivot.add(innerPlume);
      this.plumeInnerMeshes.push(innerPlume);

      this.bodyGroup.add(pivot);
      this.nacellePivots.push(pivot);
    }

    // ================= 7. DEEPLY RECESSED CRIMSON DROP BAY & HYDRAULIC VENTRAL RAMP =================
    // Glowing crimson armored interior bay cavity with structural bulkhead ribs & light bars
    const bayCeiling = new THREE.Mesh(
      new THREE.PlaneGeometry(3.0, 4.45),
      this.bayInteriorMat
    );
    bayCeiling.rotation.x = Math.PI / 2;
    bayCeiling.position.set(0, -0.18, 1.6);
    this.bodyGroup.add(bayCeiling);

    // Overhead glowing crimson interior light strips inside cargo bay
    for (let bar = 0; bar < 3; bar++) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(2.45, 0.07, 0.18),
        this.bayLightStripMat
      );
      strip.position.set(0, -0.22, 0.45 + bar * 1.15);
      this.bodyGroup.add(strip);
    }

    const bayBackWall = new THREE.Mesh(
      new THREE.PlaneGeometry(3.0, 1.25),
      this.bayInteriorMat
    );
    bayBackWall.position.set(0, -0.78, -0.62);
    this.bodyGroup.add(bayBackWall);

    for (const side of [-1, 1]) {
      const bayWall = new THREE.Mesh(
        new THREE.PlaneGeometry(4.45, 1.25),
        this.bayInteriorMat
      );
      bayWall.rotation.y = side * (-Math.PI / 2);
      bayWall.position.set(side * 1.48, -0.78, 1.6);
      this.bodyGroup.add(bayWall);

      // Vertical interior bulkhead reinforcement ribs
      for (let r = 0; r < 4; r++) {
        const rib = new THREE.Mesh(
          new THREE.BoxGeometry(0.14, 1.12, 0.16),
          this.darkMetalMat
        );
        rib.position.set(side * 1.42, -0.75, 0.05 + r * 1.05);
        this.bodyGroup.add(rib);
      }
    }

    // Hinged hydraulic ventral drop ramp (hinged at rear of bay, lowers down-forward toward nose)
    this.rampPivot.position.set(0, -1.24, -0.58);
    const rampDoor = new THREE.Mesh(
      new THREE.BoxGeometry(2.86, 0.22, 4.15),
      this.hullMat
    );
    rampDoor.position.set(0, 0, 2.08);
    rampDoor.castShadow = true;
    rampDoor.receiveShadow = true;
    this.rampPivot.add(rampDoor);

    // Transverse steel traction ribs across ramp interior floor
    for (let t = 0; t < 6; t++) {
      const tread = new THREE.Mesh(
        new THREE.BoxGeometry(2.42, 0.05, 0.12),
        this.darkMetalMat
      );
      tread.position.set(0, 0.12, 0.45 + t * 0.65);
      this.rampPivot.add(tread);
    }

    // Glowing crimson runway strips & steel hydraulic actuator rams flanking ramp
    for (const side of [-1, 1]) {
      const rampStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 0.06, 3.85),
        this.bayLightStripMat
      );
      rampStrip.position.set(side * 1.24, 0.12, 2.05);
      this.rampPivot.add(rampStrip);

      // Hydraulic cylinder piston
      const piston = new THREE.Mesh(
        new THREE.CylinderGeometry(0.085, 0.085, 1.65, 8),
        this.darkMetalMat
      );
      piston.position.set(side * 1.34, 0.56, 2.45);
      piston.rotation.x = 0.52;
      this.rampPivot.add(piston);
    }
    this.bodyGroup.add(this.rampPivot);

    // Dynamic Bay, Thruster & Warm Underside Bounce PointLights
    this.bayLight = new THREE.PointLight(0xff1430, enableLights ? 46 : 0, 28, 1.55);
    this.bayLight.position.set(0, -1.05, 2.15);
    this.bodyGroup.add(this.bayLight);

    this.thrusterLight = new THREE.PointLight(
      0xff5c18,
      enableLights ? 58 : 0,
      44,
      1.45
    );
    this.thrusterLight.position.set(0, -4.0, 0.2);
    this.bodyGroup.add(this.thrusterLight);

    // Warm fiery underside reflection light illuminating the lower hull flanks & wing bottoms
    this.underGlowLight = new THREE.PointLight(
      0xff4210,
      enableLights ? 24 : 0,
      20,
      1.6
    );
    this.underGlowLight.position.set(0, -2.5, -1.4);
    this.bodyGroup.add(this.underGlowLight);

    // ================= 8. POOLED 8-SKITTER DROPSHIP COMPLEMENT =================
    const skitterArmorMat = new THREE.MeshStandardMaterial({
      color: 0x222834,
      normalMap: maps.normalMap,
      roughness: 0.36,
      metalness: 0.84,
    });
    for (let i = 0; i < 8; i++) {
      const sk = createDropSkitterMesh(
        skitterArmorMat,
        this.darkMetalMat,
        this.crimsonStripMat
      );
      sk.group.scale.setScalar(scale * 0.96);
      sk.group.visible = false;
      this.skitterWorldGroup.add(sk.group);
      this.droppedSkitters.push({
        group: sk.group,
        legs: sk.legs,
        active: false,
        landed: false,
        bouncePhase: 0,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        yaw: 0,
        scuttlePhase: Math.random() * Math.PI * 2,
        life: 0,
        notifiedExternal: false,
      });
    }

    // ================= 9. SOFT RADIAL-SPRITE EMBER / DOWNWASH MIST / SMOKE PARTICLES =================
    const spriteCanvas = document.createElement('canvas');
    spriteCanvas.width = 64;
    spriteCanvas.height = 64;
    const sCtx = spriteCanvas.getContext('2d')!;
    const grad = sCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, 'rgba(255,255,255,0.96)');
    grad.addColorStop(0.32, 'rgba(255,255,255,0.48)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 64, 64);
    this.particleTexture = new THREE.CanvasTexture(spriteCanvas);

    this.particlePositions = new Float32Array(CarrierModel.MAX_PARTICLES * 3);
    this.particleColors = new Float32Array(CarrierModel.MAX_PARTICLES * 3);
    const ptGeo = new THREE.BufferGeometry();
    ptGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.particlePositions, 3)
    );
    ptGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.particleColors, 3)
    );
    ptGeo.setDrawRange(0, 0);

    const ptMat = new THREE.PointsMaterial({
      size: 3.1 * scale,
      map: this.particleTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.particlePoints = new THREE.Points(ptGeo, ptMat);
    this.particlePoints.frustumCulled = false;
    this.skitterWorldGroup.add(this.particlePoints);

    for (let i = 0; i < CarrierModel.MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        kind: 'ember',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        size: 1,
      });
    }
  }

  public setFlirMode(isFlir: boolean): void {
    if (this.isFlir === isFlir) return;
    this.isFlir = isFlir;
    if (isFlir) {
      this.hullMat.emissive.setHex(0xff8e24);
      this.hullMat.emissiveIntensity = 1.45;
      this.darkMetalMat.emissive.setHex(0xff6b14);
      this.darkMetalMat.emissiveIntensity = 1.1;
      this.crimsonStripMat.emissive.setHex(0xffffff);
      this.weakPointMat.emissive.setHex(0xffffff);
      this.weakPointMat.emissiveIntensity = 4.5;
    } else {
      this.hullMat.emissive.setHex(0x000000);
      this.hullMat.emissiveIntensity = 0;
      this.darkMetalMat.emissive.setHex(0x000000);
      this.darkMetalMat.emissiveIntensity = 0;
      this.crimsonStripMat.emissive.setHex(0xff0d2c);
      this.weakPointMat.emissive.setHex(0xff6d14);
      this.weakPointMat.emissiveIntensity = 3.2;
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.09;
  }

  public startDeploySequence(): void {
    this.deployPhase = 'opening';
    this.deployTimer = 0;
    this.skittersDroppedCount = 0;
    this.nextDropTime = 0.25;
  }

  public isDeployComplete(): boolean {
    return this.deployPhase === 'done';
  }

  public getRampOpenRatio(): number {
    return THREE.MathUtils.clamp(this.rampAngle / 0.74, 0, 1);
  }

  /**
   * Returns the world-space position of the Carrier's luminous dorsal vulnerability reactor core.
   */
  public getWeakPointWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.weakPointMesh.getWorldPosition(out);
  }

  /**
   * Resets all local dropped Skitters (for Showcase restarts or wave resets).
   */
  public clearDroppedSkitters(): void {
    for (const sk of this.droppedSkitters) {
      sk.active = false;
      sk.group.visible = false;
    }
    for (const pt of this.particles) {
      pt.active = false;
    }
    this.particlePoints.geometry.setDrawRange(0, 0);
  }

  /**
   * Advances heavy VTOL flight physics, nacelle thrust vectoring, hydraulic ramp,
   * 8-Skitter deployment cascade, and ember/mist/smoke particle trails.
   */
  public update(
    dt: number,
    state: CarrierFlightState,
    options: CarrierUpdateOptions = {}
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.0001, dt));
    this.elapsed += safeDt;
    this.plumeUniforms.uTime.value = this.elapsed;

    const flightSpeed = options.flightSpeed ?? 1.0;
    const hoverAltitude = options.hoverAltitude ?? 13.5;
    const groundY = options.groundY ?? 0;
    const patrolCenter = options.patrolCenter ?? _vecC.set(0, 0, 0);
    const patrolRadius = options.patrolRadius ?? 22;
    const patrolOffset = options.patrolPhaseOffset ?? 0;

    // Trigger DEPLOY_SWARM cleanly when transitioning into it
    if (state === 'DEPLOY_SWARM' && this.lastState !== 'DEPLOY_SWARM') {
      this.startDeploySequence();
    }
    this.lastState = state;

    let targetRampAngle = 0;
    let targetPitch = 0;
    let targetRoll = 0;
    let desiredVx = 0;
    let desiredVy = 0;
    let desiredVz = 0;
    let targetYaw = this.yaw;

    // ================= 1. STATE-DRIVEN HEAVY VTOL AERODYNAMICS =================
    if (state === 'HOVER_IDLE') {
      const hoverY =
        groundY + hoverAltitude + Math.sin(this.elapsed * 1.45 + patrolOffset) * 0.42;
      const driftX = patrolCenter.x + Math.sin(this.elapsed * 0.52 + patrolOffset) * 1.1;
      const driftZ = patrolCenter.z + Math.cos(this.elapsed * 0.44 + patrolOffset) * 1.1;
      desiredVx = (driftX - this.position.x) * 1.5;
      desiredVy = (hoverY - this.position.y) * 2.2;
      desiredVz = (driftZ - this.position.z) * 1.5;
      targetPitch = Math.sin(this.elapsed * 0.85) * 0.03;
      targetRoll = Math.cos(this.elapsed * 0.7) * 0.035;
    } else if (state === 'CRUISE_PATROL') {
      this.patrolAngle += safeDt * 0.42 * flightSpeed;
      const ang = this.patrolAngle + patrolOffset;
      const tx = patrolCenter.x + Math.cos(ang) * patrolRadius;
      const tz = patrolCenter.z + Math.sin(ang * 1.0) * patrolRadius * 0.82;
      const ty = groundY + hoverAltitude + 3.5 + Math.sin(ang * 2) * 1.4;

      const dx = tx - this.position.x;
      const dz = tz - this.position.z;
      const maxSpd = 16 * flightSpeed;
      const dist = Math.hypot(dx, dz) || 1;
      const spd = Math.min(maxSpd, dist * 1.6);
      desiredVx = (dx / dist) * spd;
      desiredVz = (dz / dist) * spd;
      desiredVy = (ty - this.position.y) * 2.0;

      if (spd > 1.2) {
        targetYaw = Math.atan2(desiredVx, desiredVz);
      }
      targetPitch = 0.14 * Math.min(1, spd / 15);
      targetRoll = -0.32 * Math.min(1, spd / 15);
    } else if (state === 'DEPLOY_SWARM') {
      this.deployTimer += safeDt;
      const dropAlt = Math.max(groundY + 7.2, groundY + hoverAltitude * 0.65);

      if (this.deployPhase === 'opening') {
        desiredVx = (patrolCenter.x - this.position.x) * 1.4;
        desiredVz = (patrolCenter.z - this.position.z) * 1.4;
        desiredVy = (dropAlt - this.position.y) * 2.5;
        targetPitch = -0.14; // Air-brake flare
        targetRampAngle = 0.74; // ~42° open
        if (this.rampAngle > 0.56) {
          this.deployPhase = 'dropping';
          this.nextDropTime = this.deployTimer + 0.1;
        }
      } else if (this.deployPhase === 'dropping') {
        desiredVx = (patrolCenter.x - this.position.x) * 1.8;
        desiredVz = (patrolCenter.z - this.position.z) * 1.8;
        desiredVy = (dropAlt + Math.sin(this.elapsed * 2.2) * 0.25 - this.position.y) * 2.8;
        targetPitch = -0.05;
        targetRampAngle = 0.74;

        // Drop 8 compact animated Skitters in a staggered cascade
        if (
          this.skittersDroppedCount < 8 &&
          this.deployTimer >= this.nextDropTime
        ) {
          this.releaseNextSkitter(this.skittersDroppedCount);
          this.skittersDroppedCount++;
          this.nextDropTime = this.deployTimer + 0.26;
        }

        if (
          this.skittersDroppedCount >= 8 &&
          this.deployTimer > this.nextDropTime + 0.55
        ) {
          this.deployPhase = 'closing';
        }
      } else if (this.deployPhase === 'closing') {
        desiredVy = (groundY + hoverAltitude + 3 - this.position.y) * 1.8;
        targetRampAngle = 0;
        targetPitch = 0.08;
        if (this.rampAngle < 0.05) {
          this.deployPhase = 'done';
        }
      } else {
        desiredVy = (groundY + hoverAltitude + 2 - this.position.y) * 1.6;
        targetRampAngle = 0;
      }
    } else if (state === 'ENGINE_DAMAGE') {
      const hoverY =
        groundY +
        Math.max(5.5, hoverAltitude * 0.75) +
        Math.sin(this.elapsed * 3.8) * 0.85;
      desiredVx = (patrolCenter.x + Math.sin(this.elapsed * 1.9) * 2.2 - this.position.x) * 1.2;
      desiredVz = (patrolCenter.z + Math.cos(this.elapsed * 1.5) * 2.2 - this.position.z) * 1.2;
      desiredVy = (hoverY - this.position.y) * 1.8;
      targetRoll = 0.26 + Math.sin(this.elapsed * 6.2) * 0.09;
      targetPitch = 0.1 + Math.cos(this.elapsed * 4.5) * 0.06;
    } else if (state === 'FOLLOW_CURSOR') {
      const goal = options.cursorTarget ?? patrolCenter;
      const dx = goal.x - this.position.x;
      const dz = goal.z - this.position.z;
      const dist = Math.hypot(dx, dz);
      const maxSpd = 19 * flightSpeed;
      const spd = Math.min(maxSpd, dist * 1.45);
      if (dist > 0.6) {
        desiredVx = (dx / dist) * spd;
        desiredVz = (dz / dist) * spd;
        targetYaw = Math.atan2(dx, dz);
      }
      const goalY = groundY + hoverAltitude + Math.sin(this.elapsed * 1.6) * 0.35;
      desiredVy = (goalY - this.position.y) * 2.2;
    }

    // Apply weighty heavy-VTOL exponential velocity inertia
    const accelLambda = state === 'ENGINE_DAMAGE' ? 2.2 : 3.2;
    const vAlpha = 1 - Math.exp(-accelLambda * safeDt);
    this.velocity.x += (desiredVx - this.velocity.x) * vAlpha;
    this.velocity.y += (desiredVy - this.velocity.y) * vAlpha;
    this.velocity.z += (desiredVz - this.velocity.z) * vAlpha;

    this.position.x += this.velocity.x * safeDt;
    this.position.y += this.velocity.y * safeDt;
    this.position.z += this.velocity.z * safeDt;

    // Shortest-angle yaw turn with automatic banking roll proportional to turn rate
    let yawDiff = targetYaw - this.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    const yawStep = yawDiff * (1 - Math.exp(-2.8 * safeDt));
    this.yaw += yawStep;

    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const forwardSpeed = this.velocity.x * fwdX + this.velocity.z * fwdZ;

    if (state === 'FOLLOW_CURSOR') {
      targetPitch = THREE.MathUtils.clamp(forwardSpeed * 0.012, -0.22, 0.22);
      targetRoll = THREE.MathUtils.clamp(-yawDiff * 0.45, -0.45, 0.45);
    }

    const attAlpha = 1 - Math.exp(-5.0 * safeDt);
    this.pitch += (targetPitch - this.pitch) * attAlpha;
    this.roll += (targetRoll - this.roll) * attAlpha;

    this.group.position.copy(this.position);
    this.bodyGroup.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');

    // ================= 2. ARTICULATED QUAD TILT-THRUSTER VECTORING =================
    let desiredTilt = THREE.MathUtils.clamp(forwardSpeed * 0.036, -0.28, 0.62);
    if (state === 'DEPLOY_SWARM' && this.deployPhase === 'opening') {
      desiredTilt = -0.22; // Forward air-brake vector
    }
    this.nacelleTilt += (desiredTilt - this.nacelleTilt) * (1 - Math.exp(-6.0 * safeDt));

    for (let i = 0; i < this.nacellePivots.length; i++) {
      const damagedEngine = state === 'ENGINE_DAMAGE' && i === 0;
      const jitter = damagedEngine ? Math.sin(this.elapsed * 26) * 0.12 : 0;
      this.nacellePivots[i].rotation.x = this.nacelleTilt + jitter;

      // Spin intake turbine fans
      this.turbineFans[i].rotation.y += safeDt * (damagedEngine ? 4.5 : 18.0);

      // Flickering afterburner plasma plumes
      const flicker =
        0.84 +
        Math.sin(this.elapsed * 34 + i * 2.1) * 0.14 +
        Math.cos(this.elapsed * 57 + i) * 0.07;
      const throttle =
        damagedEngine
          ? Math.sin(this.elapsed * 19) > -0.15
            ? 0.22
            : 0.95
          : 0.92 + Math.min(0.45, Math.abs(forwardSpeed) * 0.025);

      this.plumeOuterMeshes[i].scale.set(
        0.94 + flicker * 0.1,
        flicker * throttle,
        0.94 + flicker * 0.1
      );
      this.plumeInnerMeshes[i].scale.set(1, flicker * throttle * 0.96, 1);
      this.thrusterNozzleMats[i].emissiveIntensity = damagedEngine
        ? 0.6 + throttle * 2.6
        : 2.4 + flicker * 0.9;
    }

    // ================= 3. HYDRAULIC VENTRAL RAMP & SENSOR TURRET =================
    if (typeof options.rampManualOverride === 'boolean') {
      targetRampAngle = options.rampManualOverride ? 0.74 : 0;
    }
    this.rampAngle += (targetRampAngle - this.rampAngle) * (1 - Math.exp(-4.5 * safeDt));
    this.rampPivot.rotation.x = this.rampAngle;

    // Brighten crimson bay light as ramp opens
    const openRatio = this.getRampOpenRatio();
    if (this.bayLight.intensity > 0 || openRatio > 0.05) {
      this.bayLight.intensity = 16 + openRatio * 56;
    }

    // Subtle scanning sweep on ventral optical sensor turret
    this.sensorTurret.rotation.y = Math.sin(this.elapsed * 1.15) * 0.32;

    // Pulse luminous dorsal vulnerability weak point (and hit flash feedback)
    this.hitFlashTimer = Math.max(0, this.hitFlashTimer - safeDt);
    const weakPulse = 0.94 + Math.sin(this.elapsed * 5.2) * 0.1;
    this.weakPointMesh.scale.set(1.12 * weakPulse, 0.68 * weakPulse, 1.32 * weakPulse);
    if (!this.isFlir) {
      this.hullMat.emissive.setHex(this.hitFlashTimer > 0 ? 0xffffff : 0x000000);
      this.hullMat.emissiveIntensity = this.hitFlashTimer > 0 ? 0.85 : 0;
    }

    // ================= 4. DROPPED 8-SKITTER CASCADE & PARTICLES =================
    this.updateDroppedSkitters(safeDt, groundY, options.onSkitterLanded);
    this.emitThrusterParticles(safeDt, state, groundY);
    this.updateParticles(safeDt, groundY);
  }

  private releaseNextSkitter(slotIdx: number): void {
    const sk = this.droppedSkitters[slotIdx];
    if (!sk) return;

    this.group.updateMatrixWorld(true);
    const laneOffset = ((slotIdx % 3) - 1) * 0.82 * this.bodyGroup.scale.x;
    _vecA.set(laneOffset, -1.1, 2.25).applyMatrix4(this.bodyGroup.matrixWorld);

    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    const spread = ((slotIdx % 4) - 1.5) * 1.45;

    sk.active = true;
    sk.landed = false;
    sk.bouncePhase = 0;
    sk.notifiedExternal = false;
    sk.life = 0;
    sk.pos.copy(_vecA);
    sk.vel.set(
      this.velocity.x * 0.35 + fwdX * (3.4 + (slotIdx % 2) * 1.5) + rightX * spread,
      -2.0,
      this.velocity.z * 0.35 + fwdZ * (3.4 + (slotIdx % 2) * 1.5) + rightZ * spread
    );
    sk.yaw = this.yaw + (Math.random() - 0.5) * 0.55;
    sk.group.position.copy(sk.pos);
    sk.group.rotation.set(0.28, sk.yaw, 0);
    sk.group.visible = true;
  }

  private updateDroppedSkitters(
    dt: number,
    groundY: number,
    onSkitterLanded?: (worldPos: THREE.Vector3, forwardDir: THREE.Vector3) => void
  ): void {
    for (const sk of this.droppedSkitters) {
      if (!sk.active) continue;
      sk.life += dt;

      if (!sk.landed) {
        sk.vel.y -= 23 * dt;
        sk.pos.addScaledVector(sk.vel, dt);
        // Splay arachnid legs dynamically mid-air during drop
        for (let i = 0; i < sk.legs.length; i++) {
          sk.legs[i].rotation.z = Math.sin(this.elapsed * 16 + i) * 0.16;
        }
        if (sk.pos.y <= groundY) {
          sk.pos.y = groundY;
          sk.landed = true;
          sk.bouncePhase = 1.0;

          if (onSkitterLanded && !sk.notifiedExternal) {
            sk.notifiedExternal = true;
            _vecB.set(Math.sin(sk.yaw), 0, Math.cos(sk.yaw));
            onSkitterLanded(sk.pos.clone(), _vecB.clone());
            sk.active = false;
            sk.group.visible = false;
            continue;
          }
        }
      } else {
        sk.bouncePhase = Math.max(0, sk.bouncePhase - dt * 4.5);
        const hop = Math.sin(sk.bouncePhase * Math.PI) * 0.52;
        sk.scuttlePhase += dt * 19;
        const speed = 5.4;
        sk.pos.x += Math.sin(sk.yaw) * speed * dt;
        sk.pos.z += Math.cos(sk.yaw) * speed * dt;
        sk.pos.y = groundY + hop + Math.abs(Math.sin(sk.scuttlePhase)) * 0.08;

        for (let i = 0; i < sk.legs.length; i++) {
          sk.legs[i].rotation.z = Math.sin(sk.scuttlePhase + i * 1.5) * 0.34;
        }
        if (sk.life > 9.5) {
          sk.active = false;
          sk.group.visible = false;
        }
      }

      sk.group.position.copy(sk.pos);
      sk.group.rotation.set(
        sk.landed ? 0.05 : 0.34,
        sk.yaw,
        sk.landed ? Math.sin(sk.scuttlePhase) * 0.08 : 0
      );
    }
  }

  private emitThrusterParticles(
    dt: number,
    state: CarrierFlightState,
    groundY: number
  ): void {
    const scale = this.bodyGroup.scale.x;
    const altAboveGround = this.position.y - groundY;

    // Emit fiery embers from all 4 thruster pods + dark damage smoke from damaged engine
    const emitChance = dt * 68;
    if (Math.random() < emitChance) {
      const podIdx = Math.floor(Math.random() * this.nacellePivots.length);
      this.nacellePivots[podIdx].updateMatrixWorld(true);
      _vecA.set(0, -2.35, 0).applyMatrix4(this.nacellePivots[podIdx].matrixWorld);
      const isDamaged = state === 'ENGINE_DAMAGE' && podIdx === 0;
      this.spawnParticle(
        isDamaged ? 'smoke' : 'ember',
        _vecA.x + (Math.random() - 0.5) * 0.65 * scale,
        _vecA.y,
        _vecA.z + (Math.random() - 0.5) * 0.65 * scale,
        (Math.random() - 0.5) * 3.8,
        isDamaged ? 3.5 + Math.random() * 3.2 : -7.5 - Math.random() * 5.5,
        (Math.random() - 0.5) * 3.8,
        isDamaged ? 1.6 * scale : 0.45 * scale,
        isDamaged ? 1.2 : 0.48
      );
    }

    // Swirling rooftop downwash mist ring pushed outward when hovering low
    if (altAboveGround < 25 * scale && Math.random() < dt * 52) {
      const ang = Math.random() * Math.PI * 2;
      const rad = (2.6 + Math.random() * 4.8) * scale;
      const outSpd = (5.8 + Math.random() * 5.4) * scale;
      this.spawnParticle(
        'mist',
        this.position.x + Math.cos(ang) * rad,
        groundY + 0.42,
        this.position.z + Math.sin(ang) * rad,
        Math.cos(ang) * outSpd,
        0.8 + Math.random() * 1.2,
        Math.sin(ang) * outSpd,
        2.1 * scale,
        0.95
      );
    }
  }

  private spawnParticle(
    kind: CarrierParticle['kind'],
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    maxLife: number
  ): void {
    const pt = this.particles.find((p) => !p.active);
    if (!pt) return;
    pt.active = true;
    pt.kind = kind;
    pt.x = x;
    pt.y = y;
    pt.z = z;
    pt.vx = vx;
    pt.vy = vy;
    pt.vz = vz;
    pt.size = size;
    pt.life = 0;
    pt.maxLife = maxLife;
  }

  private updateParticles(dt: number, groundY: number): void {
    let count = 0;
    for (const pt of this.particles) {
      if (!pt.active) continue;
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        pt.active = false;
        continue;
      }

      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.z += pt.vz * dt;
      if (pt.kind === 'mist') {
        pt.vx *= 1 - dt * 1.2;
        pt.vz *= 1 - dt * 1.2;
        pt.y = Math.max(groundY + 0.4, pt.y);
      }

      const t = pt.life / pt.maxLife;
      const fade = 1 - t;
      const i3 = count * 3;
      this.particlePositions[i3] = pt.x;
      this.particlePositions[i3 + 1] = pt.y;
      this.particlePositions[i3 + 2] = pt.z;

      if (pt.kind === 'ember') {
        _colorScratch.setHex(t < 0.4 ? 0xffe49c : 0xff4d1a).multiplyScalar(fade * 1.35);
      } else if (pt.kind === 'smoke') {
        _colorScratch
          .setHex(this.isFlir ? 0xffaa44 : 0x5c342a)
          .multiplyScalar(fade * 0.7);
      } else {
        _colorScratch
          .setHex(this.isFlir ? 0xffc680 : 0x4c6b8e)
          .multiplyScalar(fade * 0.48);
      }

      this.particleColors[i3] = _colorScratch.r;
      this.particleColors[i3 + 1] = _colorScratch.g;
      this.particleColors[i3 + 2] = _colorScratch.b;
      count++;
    }

    const geo = this.particlePoints.geometry;
    geo.setDrawRange(0, count);
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.hullMat.dispose();
    this.darkMetalMat.dispose();
    this.crimsonStripMat.dispose();
    this.weakPointMat.dispose();
    this.bayInteriorMat.dispose();
    this.bayLightStripMat.dispose();
    for (const mat of this.thrusterNozzleMats) mat.dispose();
    this.particlePoints.geometry.dispose();
    (this.particlePoints.material as THREE.Material).dispose();
    this.particleTexture.dispose();
  }
}
