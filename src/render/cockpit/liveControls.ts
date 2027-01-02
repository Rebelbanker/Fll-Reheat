import {
  Group, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, type Vector3,
} from 'three';

/** What a control needs to know of the panel it sits on. */
export interface PanelFace {
  readonly right: Vector3;
  readonly up: Vector3;
  readonly normal: Vector3;
  /** The point at (u, v) on the face, `w` metres proud of it. */
  at(u: number, v: number, w?: number): Vector3;
}

// Controls that move and lamps that change (build W1): the terrain-following and armament switches on the consoles. Everything else on the
// panels is painted once and merged; these are separate small objects so they can be turned and redrawn as the switches change.

/** A group sitting on a panel's face at (u, v), `w` metres proud, turned to the panel's own axes (x right, y up, z out of the face). */
function onPanel(panel: PanelFace, u: number, v: number, w = 0): Group {
  const g = new Group();
  g.position.copy(panel.at(u, v, w));
  g.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(panel.right, panel.up, panel.normal));
  return g;
}

export interface LiveLine { t: string; c?: string }

/** An invisible click target over a patch of panel. `token` is what `click` returns: a message, or `do:<action>` for the main loop to carry out. */
export function clickPad(panel: PanelFace, u: number, v: number, w: number, h: number, token: string | (() => string | null), label?: string): Mesh {
  const pick = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ visible: false }));
  const g = onPanel(panel, u, v, 0.012);
  pick.position.copy(g.position);
  pick.quaternion.copy(g.quaternion);
  pick.userData.click = () => (typeof token === 'string' ? token : token());
  if (label) pick.userData.label = label;
  return pick;
}
