import { useState } from 'preact/hooks';
import { Button, Dialog } from '../components/controls';
import { formatDistance, formatDuration } from '../format';
import { useActions, useModel } from '../useModel';

export function StopDialog() {
  const model = useActions();
  const connected = useModel((s) => s.connection.state === 'connected');
  const paused = useModel((s) => s.session === 'paused');
  const distance = useModel((s) => formatDistance(s.telemetry?.distance_m ?? null));
  const time = useModel((s) => formatDuration(s.telemetry?.session_elapsed_s ?? null));
  const isApp = useModel((s) => s.app !== null);
  const [discarding, setDiscarding] = useState(false);
  const close = () => model.open(null);
  const back = paused ? 'Stay paused' : 'Keep riding';

  if (discarding) {
    return (
      <Dialog class="confirm" title="Discard this ride?" onClose={close}>
        <h1>Discard this ride?</h1>
        <p class="lead">
          {distance} km in {time} will be gone for good.
        </p>
        <div class="confirm-actions">
          <Button
            key="no"
            kind="primary"
            class="button-big"
            autoFocus
            onPress={() => setDiscarding(false)}
          >
            Don't discard
          </Button>
          <Button
            key="yes"
            kind="danger"
            class="button-big"
            disabled={!connected}
            onPress={() => model.stopRide(false)}
          >
            Discard for good
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog class="confirm" title="Finish this ride?" onClose={close}>
      <h1>Finish this ride?</h1>
      <p class="lead">
        {distance} km in {time}
        {!paused && ', still recording'}
      </p>
      <div class="confirm-actions">
        <Button
          key="save"
          kind="primary"
          class="button-big"
          autoFocus
          disabled={!connected}
          onPress={() => model.stopRide(true)}
        >
          Save ride
        </Button>
        <Button key="back" class="button-big" onPress={close} shortcut="Esc">
          {back}
        </Button>
        {isApp && (
          <Button key="quit" kind="quiet" disabled={!connected} onPress={() => model.quit(true)}>
            Save ride and quit FreeWheel
          </Button>
        )}
        <Button
          key="discard"
          kind="quiet"
          disabled={!connected}
          onPress={() => setDiscarding(true)}
        >
          Discard ride
        </Button>
      </div>
    </Dialog>
  );
}
