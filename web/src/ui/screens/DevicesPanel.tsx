import type { DeviceRole, DiscoveredDevice } from '../../net/protocol';
import { Button, Dialog } from '../components/controls';
import { Icon, SignalBars } from '../components/icons';
import {
  currentHolder,
  describeSignal,
  describeSlots,
  describeTrainer,
  deviceStatus,
  errorTitle,
  firstChoice,
  ROLE_NAMES,
} from '../devices';
import { useActions, useModel } from '../useModel';

export function DevicesPanel() {
  const model = useActions();
  const close = () => model.open(null);
  return (
    <Dialog class="sheet" title="Devices" onClose={close}>
      <header class="sheet-head">
        <h1>Devices</h1>
        <Button onPress={close} shortcut="Esc">
          Done
        </Button>
      </header>
      <div class="sheet-body">
        <Slots />
        <Nearby />
        <ForReports />
      </div>
    </Dialog>
  );
}

/** There is no terminal to look for it. */
function ForReports() {
  const app = useModel((s) => s.app);
  if (!app) return null;
  return (
    <p class="note for-reports">
      FreeWheel {app.version}.
      {app.log_file && ` If a device misbehaves, its log helps to find out why: ${app.log_file}`}
    </p>
  );
}

function Slots() {
  const remote = useModel((s) => s.remote);
  const sensors = useModel((s) => s.sensors);
  const telemetry = useModel((s) => s.telemetry);
  const trainer = useModel((s) => s.trainer);
  const does = describeTrainer(trainer);
  return (
    <section>
      <h2>In your ride</h2>
      <ul class="slots">
        {describeSlots(sensors, telemetry, trainer).map(({ role, who, status, tone }) => (
          <li key={role} class="slot" data-tone={tone}>
            <span class="slot-role">{ROLE_NAMES[role]}</span>
            <span class="slot-who">{who}</span>
            <span class="slot-status">{status}</span>
          </li>
        ))}
        {remote && remote.state !== 'off' && (
          <li class="slot" data-tone={remote.state === 'connected' ? 'good' : 'none'}>
            <span class="slot-role">Remote</span>
            <span class="slot-who">{remote.name ?? 'BikeControl app'}</span>
            <span class="slot-status">
              {remote.state === 'connected' ? 'Connected' : 'Not found yet'}
            </span>
          </li>
        )}
      </ul>
      {trainer?.firmware && (
        <p class="note">
          Trainer: {trainer.model ? `${trainer.model}, ` : ''}firmware {trainer.firmware}
        </p>
      )}
      {does && <p class="note">{does}</p>}
      <p class="note">
        Each job is done by one device. Giving it to another device takes it from the first.
      </p>
    </section>
  );
}

function Nearby() {
  const model = useActions();
  const connected = useModel((s) => s.connection.state === 'connected');
  const sensors = useModel((s) => s.sensors);
  const scanProblem = useModel((s) => s.notices.scan);
  const problem = useModel((s) => s.notices.devices);
  const noBluetooth = useModel((s) => s.app?.problem ?? null);
  const scanning = connected && sensors?.scanning === true;
  const devices = sensors?.devices ?? [];
  const hint = firstChoice(sensors);
  if (!connected) {
    return <p class="message message-bad">The bridge isn't connected, so devices can't change.</p>;
  }
  return (
    <section>
      <div class="nearby-head">
        <h2>{scanning ? 'Searching nearby' : 'Found devices'}</h2>
        {scanning ? (
          <Button onPress={() => model.stopScan()}>Stop searching</Button>
        ) : (
          <Button onPress={() => model.startScan()}>Search again</Button>
        )}
      </div>
      <div class="scan-line" data-on={scanning} />
      {(noBluetooth ?? scanProblem) && (
        <p class="message message-bad">
          {noBluetooth ?? `The search didn't start. ${scanProblem}`}
        </p>
      )}
      {problem && <p class="message message-bad">{problem}</p>}
      {devices.length === 0 && !scanProblem && !noBluetooth && (
        <p class="lead">
          {scanning
            ? 'Wake your devices up: turn the pedals, put the heart rate strap on.'
            : 'Nothing found. Wake your devices up, close other apps that use them, and search again.'}
        </p>
      )}
      {hint && <p class="lead">{hint}</p>}
      <ul class="devices">
        {devices.map((device) => (
          <Device key={device.id} device={device} all={devices} />
        ))}
      </ul>
      {sensors && !sensors.remembered && (
        <p class="note">The bridge forgets these choices when it stops.</p>
      )}
    </section>
  );
}

function Device({ device, all }: { device: DiscoveredDevice; all: DiscoveredDevice[] }) {
  const model = useActions();
  const inUse = device.state !== 'available';
  // What it is used as always stays switchable, even if its roles were corrected since.
  const roles = [...new Set([...device.roles, ...device.active_roles])];
  const signal = device.state === 'connected' ? null : describeSignal(device.rssi);
  const retryRole = device.active_roles[0];
  return (
    <li class="device" data-state={device.state}>
      <div class="device-head">
        <h3>{device.name}</h3>
        {signal && (
          <span class="device-signal">
            <SignalBars bars={signal.bars} /> {signal.label}
          </span>
        )}
      </div>
      <p class="device-state" role="status">
        {deviceStatus(device)}
      </p>
      {device.error && (
        <div class="device-error">
          <p>
            {device.state === 'connected' && `${errorTitle(device.error.reason)}. `}
            {device.error.message}
          </p>
          {device.state !== 'connected' && retryRole && (
            <div class="device-retry">
              <Button onPress={() => model.connectDevice(device.id, retryRole)}>Try now</Button>
              <span class="note">Also tries again by itself</span>
            </div>
          )}
        </div>
      )}
      {device.note && <p class="note">{device.note}</p>}
      {roles.length === 0 ? (
        <p class="note">FreeWheel can't use this device.</p>
      ) : (
        <div class="device-roles" role="group" aria-label={`Use ${device.name} for`}>
          {roles.map((role) => (
            <RoleToggle key={role} device={device} role={role} all={all} />
          ))}
          {inUse && device.active_roles.length > 1 && (
            <Button kind="quiet" onPress={() => model.disconnectDevice(device.id)}>
              Disconnect
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function RoleToggle({
  device,
  role,
  all,
}: {
  device: DiscoveredDevice;
  role: DeviceRole;
  all: DiscoveredDevice[];
}) {
  const model = useActions();
  const active = device.active_roles.includes(role);
  const holder = active ? null : currentHolder(all, device, role);
  return (
    <button
      type="button"
      class="role"
      aria-pressed={active}
      onClick={() =>
        active ? model.disconnectDevice(device.id, role) : model.connectDevice(device.id, role)
      }
    >
      <span class="role-name">
        <Icon name={active ? 'check' : 'plus'} />
        {ROLE_NAMES[role]}
      </span>
      <span class="role-effect">
        {active ? 'Press to remove' : holder ? `Replaces ${holder.name}` : 'Press to use'}
      </span>
    </button>
  );
}
