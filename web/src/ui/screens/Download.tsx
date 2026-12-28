import { Button } from '../components/controls';
import { useActions, useModel } from '../useModel';

/** Saves a ride's FIT file on this computer. */
export function DownloadButton({ rideId }: { rideId: string }) {
  const model = useActions();
  return <Button onPress={() => model.downloadRide(rideId)}>Download FIT</Button>;
}

/** Why the last download of this ride came to nothing. */
export function DownloadProblem({ rideId }: { rideId: string }) {
  const problem = useModel((s) => (s.download?.rideId === rideId ? s.download.problem : null));
  return problem === null ? null : (
    <p class="message message-bad" role="alert">
      {problem}
    </p>
  );
}
