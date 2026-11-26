import {
  BoxGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, SphereGeometry, Vector3,
} from 'three';
import type { EjectionState } from '../sim';
import { toThree } from './frames';
import type { EffectSink } from './strikeView';

// 3D visual representation of the Martin-Baker ejection seat, pilot figure, rocket plume, and striped parachute canopy.

export class EjectionView {
  readonly group = new Group();
  private readonly pilotGroup = new Group();
  private readonly seatMesh: Group;
  private readonly chuteGroup = new Group();
  private readonly canopyMesh: Mesh;
  private readonly tmp = new Vector3();
  private lastSmokeAt = -1e9;

  constructor(private readonly fx: EffectSink) {
    this.group.name = 'ejection-view';
    this.group.visible = false;

    const flightSuit = new MeshLambertMaterial({ color: '#4c5942' });
    const helmetMat = new MeshLambertMaterial({ color: '#eef2f5' });
    const visorMat = new MeshLambertMaterial({ color: '#1b232b' });
    const seatMat = new MeshLambertMaterial({ color: '#2b2e33' });
    const yellowMat = new MeshLambertMaterial({ color: '#e4b824' });

    // Pilot torso, legs, arms, helmet
    const torso = new Mesh(new BoxGeometry(0.42, 0.65, 0.26), flightSuit);
    torso.position.y = 0.2;
    const legs = new Mesh(new BoxGeometry(0.36, 0.72, 0.22), flightSuit);
    legs.position.y = -0.46;
    const helmet = new Mesh(new SphereGeometry(0.17, 12, 10), helmetMat);
    helmet.position.y = 0.68;
    const visor = new Mesh(new SphereGeometry(0.15, 10, 8), visorMat);
    visor.position.set(0, 0.68, -0.05);
    this.pilotGroup.add(torso, legs, helmet, visor);

    // Martin-Baker seat frame (detaches once main chute opens)
    this.seatMesh = new Group();
    const back = new Mesh(new BoxGeometry(0.52, 1.25, 0.14), seatMat);
    back.position.set(0, 0.25, 0.2);
    const headbox = new Mesh(new BoxGeometry(0.46, 0.24, 0.22), yellowMat);
    headbox.position.set(0, 0.94, 0.18);
    this.seatMesh.add(back, headbox);
    this.pilotGroup.add(this.seatMesh);

    // Striped orange-and-white Mk 8/H7 main parachute canopy + shroud lines
    const canopyGeo = new SphereGeometry(4.4, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52);
    const canopyMat = new MeshLambertMaterial({ color: '#f26522', side: DoubleSide });
    this.canopyMesh = new Mesh(canopyGeo, canopyMat);
    this.canopyMesh.position.y = 6.2;

    const bandMat = new MeshLambertMaterial({ color: '#f4f6f8', side: DoubleSide });
    const band = new Mesh(new SphereGeometry(4.43, 18, 6, 0, Math.PI * 2, Math.PI * 0.22, Math.PI * 0.14), bandMat);
    band.position.y = 6.2;

    const lineMat = new MeshBasicMaterial({ color: '#d8dde2' });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const line = new Mesh(new CylinderGeometry(0.015, 0.015, 6.2, 4), lineMat);
      line.position.set(Math.cos(a) * 1.9, 3.6, Math.sin(a) * 1.9);
      line.rotation.z = Math.cos(a) * 0.56;
      line.rotation.x = -Math.sin(a) * 0.56;
      this.chuteGroup.add(line);
    }
    this.chuteGroup.add(this.canopyMesh, band);
    this.chuteGroup.visible = false;

    this.pilotGroup.add(this.chuteGroup);
    this.group.add(this.pilotGroup);
  }

  update(state: EjectionState, nowS: number): void {
    const show = state.phase !== 'idle';
    this.group.visible = show;
    if (!show) return;

    toThree(state.pos, this.pilotGroup.position);
    this.pilotGroup.rotation.set(0, 0, state.swayRad);

    // Rocket plume & bright white rocket trail during seat boost
    if (state.phase === 'rocket') {
      this.seatMesh.visible = true;
      this.chuteGroup.visible = false;
      if (state.ageS < 0.65 && nowS - this.lastSmokeAt > 0.03) {
        this.lastSmokeAt = nowS;
        this.tmp.copy(this.pilotGroup.position);
        this.tmp.y -= 0.7;
        this.fx.glow(this.tmp, nowS, 0.18, 3.5, 1.4);
        this.fx.smoke(this.tmp, nowS, 2.8, 3.2, 0.9);
      }
    } else {
      // Seat separates as main chute blooms
      this.seatMesh.visible = state.chuteOpen < 0.25;
      this.chuteGroup.visible = state.chuteOpen > 0.02;
      const s = Math.max(0.05, state.chuteOpen);
      this.chuteGroup.scale.set(s, 0.4 + 0.6 * s, s);
    }
  }
}
