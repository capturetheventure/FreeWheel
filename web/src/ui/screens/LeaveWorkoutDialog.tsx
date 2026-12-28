import { Button, Dialog } from '../components/controls';
import { useActions, useModel } from '../useModel';

export function LeaveWorkoutDialog() {
  const model = useActions();
  const connected = useModel((s) => s.connection.state === 'connected');
  const close = () => model.open(null);
  return (
    <Dialog class="confirm" title="Leave the workout?" onClose={close}>
      <h1>Leave the workout?</h1>
      <p class="lead">
        The ride goes on, and the road sets the resistance. You can't come back to the workout.
      </p>
      <div class="confirm-actions">
        <Button
          kind="primary"
          class="button-big"
          autoFocus
          disabled={!connected}
          onPress={() => model.leaveWorkout()}
        >
          Leave workout
        </Button>
        <Button class="button-big" onPress={close} shortcut="Esc">
          Go on with it
        </Button>
      </div>
    </Dialog>
  );
}
