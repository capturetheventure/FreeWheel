import { isLocal, servedByApp, servedByBridge, visitorOf } from '../../net/whichBridge';
import { Button } from '../components/controls';
import { useActions, useCountdown, useModel } from '../useModel';

function useRetryText(): string {
  const connection = useModel((s) => s.connection);
  const seconds = useCountdown(connection.state === 'disconnected' ? connection.retryAt : null);
  return connection.state === 'disconnected' ? `Trying again in ${seconds} s` : 'Connecting…';
}

/** In place of the start screen's content while there is no bridge. */
export function Unreachable() {
  const model = useActions();
  const lost = useModel((s) => s.hasConnected);
  const firstTry = useModel((s) => !s.hasConnected && s.connection.state !== 'disconnected');
  const retry = useRetryText();
  const hosted = !isLocal(location.hostname) && !servedByBridge();
  return (
    <section class="card">
      {hosted ? (
        <FromTheInternet lost={lost} />
      ) : servedByApp() ? (
        <>
          <h1>{firstTry ? 'Starting' : 'FreeWheel isn’t running'}</h1>
          {!firstTry && (
            <p class="lead">
              Open the FreeWheel app again, and this page connects by itself. If a ride was on, it is
              saved then.
            </p>
          )}
        </>
      ) : (
        <>
          <h1>{lost ? 'Bridge connection lost' : 'Looking for the bridge'}</h1>
          {!firstTry && (
            <>
              <p class="lead">
                The bridge is the program that talks to your trainer and sensors. Start it from the
                FreeWheel folder and this page connects by itself.
              </p>
              <code class="command">
                {servedByBridge() ? 'uv run freewheel' : 'uv run freewheel-bridge'}
              </code>
            </>
          )}
        </>
      )}
      <p class="note" role="status">
        {retry}
      </p>
      {!firstTry && <Button onPress={() => model.retryConnection()}>Try now</Button>}
    </section>
  );
}

const SOURCE = 'https://github.com/capturetheventure/FreeWheel';
const INSTALL = {
  windows: 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"',
  other: 'curl -LsSf https://astral.sh/uv/install.sh | sh',
};

/** For someone who was sent a link and may have nothing of FreeWheel yet. */
function FromTheInternet({ lost }: { lost: boolean }) {
  const visitor = visitorOf(navigator.userAgent, navigator.maxTouchPoints);
  const elsewhere = new URLSearchParams(location.search).has('bridge');
  const look = (
    <p class="lead">
      No trainer at hand? <a href="?mock=1">Look around with a simulated rider</a>.
    </p>
  );
  if (visitor === 'phone' || (visitor === 'safari' && location.protocol === 'https:')) {
    return (
      <>
        <h1>{visitor === 'phone' ? 'Riding needs a computer' : 'Riding needs another browser'}</h1>
        <p class="lead">
          {visitor === 'phone'
            ? 'A program on a Mac or PC near your trainer talks to it, and this page has to be open on the same computer.'
            : 'Safari doesn’t let a page from the internet reach the program that talks to your trainer. Open this page in Chrome, Edge or Firefox.'}
        </p>
        {look}
      </>
    );
  }
  return (
    <>
      <h1>{lost ? 'The bridge has stopped' : 'Start the bridge on this computer'}</h1>
      <p class="lead">
        The bridge is a small program that talks to your trainer and sensors. No bridge answers
        {elsewhere ? ' at the address given' : ' here'} yet. As soon as it runs, this page connects
        by itself.
      </p>
      <p class="lead">
        <strong>Once:</strong> install uv, which fetches and starts it. Paste this into{' '}
        {visitor === 'windows' ? 'PowerShell' : 'the Terminal'}, then open a new window of it:
      </p>
      <code class="command">{INSTALL[visitor === 'windows' ? 'windows' : 'other']}</code>
      <p class="lead">
        <strong>For each ride:</strong> start the bridge with this page's address, as below, and leave
        that window open.
      </p>
      <code class="command">
        uvx --from {SOURCE}/archive/refs/heads/main.zip freewheel-bridge --allow-origin{' '}
        {location.origin}
      </code>
      <p class="lead">
        If the browser asks whether this page may reach apps or devices on this computer, allow it.{' '}
        <a href={`${SOURCE}/blob/main/docs/INSTALL.md#from-a-link`} target="_blank" rel="noreferrer">
          All steps, with pairing and the first ride
        </a>
        .
      </p>
      {look}
    </>
  );
}

/** Over a ride that this window can't see any more. */
export function LostDuringRide() {
  const model = useActions();
  const paused = useModel((s) => s.session === 'paused');
  const retry = useRetryText();
  return (
    <section class="lost" role="alert">
      <h2>Connection lost</h2>
      <p>
        {paused
          ? 'Your ride is still paused on the bridge. Nothing is lost.'
          : 'Keep pedalling. The bridge goes on recording your ride without this window.'}
      </p>
      <div class="lost-retry">
        <span>{retry}</span>
        <Button onPress={() => model.retryConnection()}>Try now</Button>
      </div>
    </section>
  );
}
