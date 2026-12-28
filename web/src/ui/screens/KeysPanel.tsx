import { Button, Dialog } from '../components/controls';
import { keysOn, screenOf } from '../keymap';
import { TEST_KEYS } from '../testKeys';
import { useActions, useModel } from '../useModel';

/** What the keys do on the screen behind it. */
export function KeysPanel() {
  const model = useActions();
  const screen = useModel(screenOf);
  const inWorkout = useModel((s) => s.workout?.state === 'running');
  const close = () => model.open(null);
  const rows = [...(screen === 'test' ? TEST_KEYS : []), ...keysOn(screen, inWorkout)];
  return (
    <Dialog class="keys" title="Keys" onClose={close}>
      <header class="sheet-head">
        <h1>Keys</h1>
        <Button autoFocus onPress={close} shortcut="Esc">
          Close
        </Button>
      </header>
      <dl class="keys-body">
        {rows.map(({ label, does }) => (
          <div key={label}>
            <dt>
              {label
                .split('`')
                .map((part, i) => (i % 2 === 1 ? <kbd key={i}>{part}</kbd> : <span key={i}>{part}</span>))}
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
