import { Group, Mesh, Scene, type EventDispatcher } from 'three/webgpu';
import { expect, it } from 'vitest';
import { forgetHidden } from './hidden';

it('lets go of what is hidden, by itself or with its parent, and of nothing else', () => {
  const [shown, hidden, within] = [new Mesh(), new Mesh(), new Mesh()];
  hidden.visible = false;
  const away = new Group().add(within);
  away.visible = false;
  const gone: string[] = [];
  for (const [name, mesh] of Object.entries({ shown, hidden, within })) {
    (mesh as unknown as EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => gone.push(name));
  }
  forgetHidden(new Scene().add(shown, hidden, away));
  expect(gone).toEqual(['hidden', 'within']);
});
