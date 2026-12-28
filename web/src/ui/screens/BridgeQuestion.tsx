import { render } from 'preact';
import { useState } from 'preact/hooks';
import { allowedBridges, forgetBridge, readBridge, withoutBridge } from '../../net/bridgeConsent';
import { Button, Dialog } from '../components/controls';
import { browserStorage } from '../settings';

/** Asks before there is anything else on the page. */
export function askAboutBridge(host: string): Promise<boolean> {
  const root = document.createElement('div');
  root.className = 'ui';
  document.body.append(root);
  return new Promise((resolve) => {
    const answer = (yes: boolean) => {
      render(null, root);
      root.remove();
      resolve(yes);
    };
    render(<BridgeQuestion host={host} onAnswer={answer} />, root);
  });
}

function BridgeQuestion({ host, onAnswer }: { host: string; onAnswer: (yes: boolean) => void }) {
  return (
    <Dialog class="confirm bridge-question" title="Connect to another computer?" onClose={() => onAnswer(false)}>
      <h1>Connect to another computer?</h1>
      <p class="lead">The link you opened uses the bridge at</p>
      <p class="bridge-address">{host}</p>
      <p class="lead">
        It will be sent your name, weight, height and FTP, and the rides you do with it, pictures
        included. Connect only if you know whose computer that is.
      </p>
      <p class="note">This browser remembers a yes. You can take it back under Settings.</p>
      <div class="confirm-actions">
        <Button kind="primary" class="button-big" autoFocus onPress={() => onAnswer(false)}>
          Don't connect
        </Button>
        <Button class="button-big" onPress={() => onAnswer(true)}>
          Connect
        </Button>
      </div>
    </Dialog>
  );
}

/** Where a yes is taken back. Nothing, for all who never gave one. */
export function AllowedBridges() {
  const store = browserStorage();
  const [bridges, setBridges] = useState(() => allowedBridges(store));
  if (bridges.length === 0) return null;
  const takeBack = (bridge: string) => {
    forgetBridge(store, bridge);
    const named = new URLSearchParams(location.search).get('bridge');
    if (named && readBridge(named, location)?.origin === bridge) location.replace(withoutBridge(location.href));
    else setBridges(allowedBridges(store));
  };
  return (
    <section class="setting" aria-label="Bridges on other computers">
      <h2>Bridges on other computers</h2>
      <p class="note">This page connects to them without asking if a link says so.</p>
      <ul class="allowed-bridges">
        {bridges.map((bridge) => (
          <li key={bridge}>
            <span>{bridge}</span>
            <Button aria-label={`Take back the yes for ${bridge}`} onPress={() => takeBack(bridge)}>
              Take back
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
