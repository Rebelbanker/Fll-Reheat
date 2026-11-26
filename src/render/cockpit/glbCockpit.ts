import {
  CanvasTexture, CircleGeometry, Group, LinearFilter, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace,
  type Object3D, type Texture, Vector3,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../../data/binary';
import { HeadUpDisplay } from './headUp';
import { InstrumentAtlas } from './instruments';
import { Mfd, MovingMap, type CockpitContext } from './mfd';
import type { CockpitBuild, CockpitEye } from './tsr2Cockpit';

// Real imported Strike Fighters 2 3D cockpit loader (e.g. Sundowner's GR3C_Pit.LOD -> tsr2-gr3a-cockpit.glb).
// The GLB is exported with --no-center so its origin (0,0,0) sits at the exact SF2 pilot eye point.
// Overlays our live collimated HeadUpDisplay in the real 3D HUD frame, plus a live circular green-phosphor
// radar CRT mapped directly into the round center radar scope and a live circular RWR scope beside it.

export function buildGlbCockpit(
  _eye: CockpitEye,
  cockpitUrl: string,
  opts: { envMap?: Texture; maxAnisotropy?: number } = {},
): CockpitBuild {
  const aniso = opts.maxAnisotropy ?? 4;
  const root = new Group();
  root.name = 'glb-cockpit';
  const art = new Group();
  root.add(art);
  const pickables: Object3D[] = [];

  // Live collimated Head-Up Display sitting cleanly in the imported 3D HUD metal frame
  const hud = new HeadUpDisplay();
  root.add(hud.mesh);

  // Live circular green-phosphor Radar CRT seated cleanly inside GR3C_Pit's round center radar bezel
  const map = new MovingMap();
  const radarMfd = new Mfd('RADAR', false, 'RDR', map, 512);
  const mfds: Mfd[] = [radarMfd];
  {
    const radarMesh = new Mesh(new CircleGeometry(0.049, 36), new MeshBasicMaterial({ map: radarMfd.texture, toneMapped: false }));
    radarMesh.position.set(0.0, -0.184, -0.562);
    radarMesh.rotation.x = -0.08;
    radarMesh.userData.click = () => 'do:radarModeNext';
    art.add(radarMesh);
    pickables.push(radarMesh);
  }

  // Live circular RWR scope seated directly inside the round RWR bezel right of the radar scope
  const atlas = new InstrumentAtlas();
  const atlasGlow = new MeshBasicMaterial({ map: atlas.texture, toneMapped: false });
  {
    const [u0, v0, u1, v1] = atlas.uvRect('rwr');
    const g = new CircleGeometry(0.032, 32);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    const rwrMesh = new Mesh(g, atlasGlow);
    rwrMesh.position.set(0.095, -0.220, -0.576);
    art.add(rwrMesh);
  }

  // Clickable Exterior Navigation Lights switch placard on the right instrument coaming (so nav lights can always be turned OFF in-cockpit)
  const navCanvas = document.createElement('canvas');
  navCanvas.width = 160;
  navCanvas.height = 56;
  const navCtx = navCanvas.getContext('2d')!;
  const navTex = new CanvasTexture(navCanvas);
  navTex.colorSpace = SRGBColorSpace;
  navTex.minFilter = LinearFilter;
  navTex.generateMipmaps = false;
  let lastNavKey = '';
  const drawNavPlacard = (mode: string) => {
    if (mode === lastNavKey) return;
    lastNavKey = mode;
    navCtx.fillStyle = '#0e1114';
    navCtx.fillRect(0, 0, 160, 56);
    navCtx.strokeStyle = mode === 'off' ? 'rgba(180,190,200,0.45)' : '#52ff88';
    navCtx.lineWidth = 3;
    navCtx.strokeRect(2, 2, 156, 52);
    navCtx.fillStyle = '#9bb2c2';
    navCtx.font = '700 13px "Helvetica Neue", Arial, sans-serif';
    navCtx.textAlign = 'center';
    navCtx.textBaseline = 'middle';
    navCtx.fillText('EXT NAV LTS [CLICK]', 80, 17);
    navCtx.fillStyle = mode === 'off' ? '#8c949c' : '#6bff99';
    navCtx.font = '700 18px "Helvetica Neue", Arial, sans-serif';
    navCtx.fillText(mode === 'off' ? 'OFF' : mode === 'flash' ? 'FLASH' : 'STEADY', 80, 39);
    navTex.needsUpdate = true;
  };
  drawNavPlacard('flash');
  {
    const navSwitchMesh = new Mesh(
      new PlaneGeometry(0.068, 0.024),
      new MeshBasicMaterial({ map: navTex, toneMapped: false }),
    );
    navSwitchMesh.position.set(0.145, -0.172, -0.548);
    navSwitchMesh.rotation.y = -0.22;
    navSwitchMesh.userData.click = () => 'do:navLights';
    art.add(navSwitchMesh);
    pickables.push(navSwitchMesh);
  }

  interface CockpitCtrl {
    obj: Object3D;
    axis: Vector3;
    basePos: Vector3;
  }
  const ctrls = new Map<string, CockpitCtrl>();

  // Async-load the real SF2 3D cockpit GLB into `art`
  void loadBinary(cockpitUrl, '3D cockpit model').then(async (buf) => {
    const gltf = await new GLTFLoader().parseAsync(buf, '');
    gltf.scene.traverse((o) => {
      const role = typeof o.userData?.sf2Control === 'string'
        ? (o.userData.sf2Control as string)
        : o.name.startsWith('sf2_ctrl_')
          ? o.name.slice('sf2_ctrl_'.length)
          : null;
      if (role) {
        const rawAxis = o.userData?.axis as [number, number, number] | undefined;
        const axis = rawAxis ? new Vector3(rawAxis[0], rawAxis[1], rawAxis[2]).normalize() : new Vector3(1, 0, 0);
        ctrls.set(role, { obj: o, axis, basePos: o.position.clone() });
      }
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.castShadow = false;
      m.receiveShadow = true;
      const mat = m.material as MeshStandardMaterial;
      if (mat.map) {
        mat.map.anisotropy = aniso;
        // Subtle warm cockpit instrument backlighting so gauges & placards stay readable at dawn/dusk/night!
        const nm = (mat.name || '').toLowerCase();
        if (nm.includes('guage') || nm.includes('gauge') || nm.includes('panel') || nm.includes('attitude') || nm.includes('mfd') || nm.includes('rwr') || nm.includes('light') || nm.includes('sign')) {
          mat.emissiveMap = mat.map;
          mat.emissive.set('#6a584a');
          mat.emissiveIntensity = 0.55;
        }
        if (nm.includes('mirror')) {
          mat.metalness = 0.92;
          mat.roughness = 0.06;
        }
      }
      mat.needsUpdate = true;
    });
    // Slight seat eye nudge matching TSR2_COCKPIT.ini Offset=(0, -0.15, 0) -> push pit slightly forward/down for ideal view
    gltf.scene.applyMatrix4(new Matrix4().makeTranslation(0, 0.015, 0.03));
    art.add(gltf.scene);
  }).catch((err) => {
    console.warn('Could not load imported 3D cockpit GLB:', err);
  });

  let lastDraw = -1e9;
  let lastRdr = -1e9;
  const update = (c: CockpitContext) => {
    // Animate real 3D SF2 cockpit controls (control column, twin throttles, rudder pedals, gear handle)
    if (ctrls.size > 0) {
      const inp = c.s.lastInput;
      const stickRoll = ctrls.get('stick_roll');
      if (stickRoll) stickRoll.obj.quaternion.setFromAxisAngle(stickRoll.axis, -inp.roll * 0.24);
      const stickPitch = ctrls.get('stick_pitch');
      if (stickPitch) {
        const p = Math.max(-1, Math.min(1, inp.pitch / 0.72));
        stickPitch.obj.quaternion.setFromAxisAngle(stickPitch.axis, p * 0.26);
      }
      const throtOffset = 0.045 - inp.throttle * 0.095; // idle aft (+Z), full reheat forward (-Z)
      const throtL = ctrls.get('throttle_l');
      if (throtL) throtL.obj.position.z = throtL.basePos.z + throtOffset;
      const throtR = ctrls.get('throttle_r');
      if (throtR) throtR.obj.position.z = throtR.basePos.z + throtOffset;
      const pedalL = ctrls.get('pedal_l');
      if (pedalL) pedalL.obj.position.z = pedalL.basePos.z + inp.yaw * 0.045;
      const pedalR = ctrls.get('pedal_r');
      if (pedalR) pedalR.obj.position.z = pedalR.basePos.z - inp.yaw * 0.045;
      const gearLever = ctrls.get('gear_lever');
      if (gearLever) gearLever.obj.quaternion.setFromAxisAngle(gearLever.axis, inp.gearDown ? -0.45 : 0.45);
    }

    drawNavPlacard(c.navLights ?? 'off');
    hud.draw(c);
    if (c.now - lastDraw > 66) {
      lastDraw = c.now;
      atlas.draw(c);
    }
    if (c.now - lastRdr > 33) {
      lastRdr = c.now;
      radarMfd.draw(c);
    }
  };

  return { root, art, hud, mfds, atlas, pickables, update };
}
