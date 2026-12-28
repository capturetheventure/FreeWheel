import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// What is in `dependencies` ends up in the built page, and most licences ask that
// their text goes with it. When this fails, add the package's licence there.
it('names every package that is bundled into the page', () => {
  const notices = read('../public/THIRD_PARTY_NOTICES.txt').toLowerCase();
  const { dependencies } = JSON.parse(read('../package.json')) as { dependencies: object };
  for (const name of Object.keys(dependencies)) expect(notices).toContain(name);
});
