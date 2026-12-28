import { useId } from 'preact/hooks';
import { KIT_CHOICES } from '../view';
import { KITS, type JerseyDesign, type Kit, type KitName } from '../../rider/kit';
import { Button } from './controls';

/** To choose by its picture. */
export function KitPicker({
  kit,
  onChoose,
}: {
  kit: KitName;
  onChoose: (kit: KitName) => void;
}) {
  return (
    <section class="kit-choice" aria-label="Kit and bike">
      <h2>
        Kit and bike: <span class="kit-name">{KITS[kit].name}</span>
      </h2>
      <div class="kits" role="group" aria-label="Kit and bike">
        {KIT_CHOICES.map(({ value, name }) => (
          <Button
            key={value}
            class={value === kit ? 'is-on' : ''}
            aria-label={name}
            aria-pressed={value === kit}
            onPress={() => onChoose(value)}
          >
            <KitPicture kit={KITS[value].kit} />
          </Button>
        ))}
      </div>
    </section>
  );
}

const css = (colour: number) => `#${colour.toString(16).padStart(6, '0')}`;

const TORSO = 'M17 5 L13 8 V32 H35 V8 L31 5 Q24 10 17 5 Z';
/** In the accent colour, cut off at the torso's outline. */
const DESIGNS: Record<JerseyDesign, string> = {
  band: 'M13 14 h22 v5 h-22 Z',
  hoops: 'M13 11 h22 v3 h-22 Z M13 17 h22 v3 h-22 Z M13 23 h22 v3 h-22 Z',
  chevron: 'M13 11 L24 20 L35 11 V17 L24 26 L13 17 Z',
  shoulders: 'M13 5 h22 v9 h-22 Z',
};

/** Jersey and shorts from behind, over a tube of the bike's frame. */
export function KitPicture({ kit }: { kit: Kit }) {
  const id = useId(); // the same kit can be there several times
  return (
    <svg class="kit-picture" viewBox="0 0 48 50" aria-hidden="true">
      <clipPath id={id}>
        <path d={TORSO} />
      </clipPath>
      <path d="M14 7 L5 15 L10 21 L14 17 Z M34 7 L43 15 L38 21 L34 17 Z" fill={css(kit.jersey)} />
      <path
        d="M5 15 L10 21 L11.6 19.4 L6.8 13.4 Z M43 15 L38 21 L36.4 19.4 L41.2 13.4 Z"
        fill={css(kit.jerseyAccent)}
      />
      <path d={TORSO} fill={css(kit.jersey)} />
      <path d={DESIGNS[kit.design]} fill={css(kit.jerseyAccent)} clip-path={`url(#${id})`} />
      <path d="M13 32 H35 V41 H25.5 L24 37 L22.5 41 H13 Z" fill={css(kit.shorts)} />
      <path d="M6 47 H42" stroke={css(kit.frame)} stroke-width="4" />
      <path d="M19 47 H29" stroke={css(kit.frameAccent)} stroke-width="4" />
    </svg>
  );
}
