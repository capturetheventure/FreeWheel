import { Button } from '../components/controls';
import { useActions, useModel } from '../useModel';

/** Ends the program behind the page. Only for one that has no terminal to do it in. */
export function QuitButton() {
  const model = useActions();
  const possible = useModel((s) => s.app !== null && s.connection.state === 'connected');
  if (!possible) return null;
  return (
    <Button onPress={() => model.quit(false)}>
      Quit FreeWheel
    </Button>
  );
}

/** A page can't close its own tab, so it says that nothing is left behind it. */
export function ClosedScreen() {
  const summary = useModel((s) => (s.fromList ? null : s.summary));
  return (
    <main class="start" aria-label="FreeWheel is closed">
      <header class="top">
        <p class="brand plate">
          <span class="wordmark">FreeWheel</span>
        </p>
      </header>
      <section class="card" role="status">
        <h1>FreeWheel is closed</h1>
        {summary?.save_error != null && (
          <p class="message message-bad">Your ride could not be saved. {summary.save_error}</p>
        )}
        {summary?.file_path != null && <p class="lead">Your ride is saved.</p>}
        <p class="lead">
          You can close this tab. To ride again, open the FreeWheel app: this page then comes back by
          itself.
        </p>
      </section>
    </main>
  );
}
