/**
 * Which drawing programs the graphics chip had to build, and when (`?pipes=1`, for the check tools).
 *
 * A program built after the loading screen has gone holds up the picture, so this list is how we find what
 * prepareShaders.ts still misses. Read it as `window.__pipes`.
 */
export interface PipelineRecord { t: number; what: string; ready: boolean; ms: number; code: string }

interface RenderObjectLike { pipeline: { fragmentProgram: { code: string }; vertexProgram: { code: string } }; object: { name: string; type: string; parent: { name: string } | null }; material: { name: string; type: string }; context: { renderTarget: { texture: { name: string }; width: number } | null } }
type Create = (o: RenderObjectLike, promises: unknown) => void;

export function logPipelines(renderer: unknown, isReady: () => boolean): PipelineRecord[] {
  const backend = (renderer as { backend: { createRenderPipeline: Create } }).backend;
  const made: PipelineRecord[] = [];
  const create = backend.createRenderPipeline.bind(backend) as Create;
  backend.createRenderPipeline = (o, promises) => {
    const t = performance.now();
    create(o, promises);
    const rt = o.context.renderTarget;
    made.push({
      code: `${o.pipeline.vertexProgram.code}\n//////\n${o.pipeline.fragmentProgram.code}`, t, ms: performance.now() - t, ready: isReady(),
      what: `${o.object.parent?.name || '-'}/${o.object.name || o.object.type} | ${o.material.name || o.material.type} | ${rt ? `${rt.texture?.name || 'target'} ${rt.width}` : 'screen'}${promises ? ' | prepared' : ''}`,
    });
  };
  return made;
}
