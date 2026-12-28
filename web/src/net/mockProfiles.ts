import {
  parseProfile,
  type ClientCommand,
  type ErrorCode,
  type RiderProfile,
  type ServerMessage,
} from './protocol';

type Message = Pick<ServerMessage, 'type' | 'data'>;
type Refuse = (message: string, code?: ErrorCode) => void;

const GONE = "This rider isn't there any more. Choose another one.";

/** The riders of the bridge. Gone when the page is loaded again. */
export class MockProfiles {
  private profiles: RiderProfile[] = [];
  private made = 0;

  constructor(private readonly emit: (message: Message) => void) {}

  find(id: string | undefined): RiderProfile | undefined {
    return this.profiles.find((profile) => profile.id === id);
  }

  publish(): void {
    this.emit({ type: 'profiles.list', data: { profiles: this.profiles } });
  }

  /** False if the command is none of ours. */
  handle(command: ClientCommand, riding: string | null, refuse: Refuse): boolean {
    let added: string | null = null;
    switch (command.type) {
      case 'profiles.get_list':
        break;
      case 'profiles.add': {
        if (this.isTaken(command.data.name)) refuse(taken(command.data.name));
        else {
          added = `mock-${++this.made}`;
          this.profiles = [...this.profiles, parseProfile({ ...command.data, id: added })];
        }
        break;
      }
      case 'profiles.change': {
        const { profile_id, ...change } = command.data;
        if (!this.find(profile_id)) refuse(GONE);
        else if (change.name !== undefined && this.isTaken(change.name, profile_id)) {
          refuse(taken(change.name));
        } else {
          this.profiles = this.profiles.map((p) => (p.id === profile_id ? { ...p, ...change } : p));
        }
        break;
      }
      case 'profiles.remove': {
        const { profile_id } = command.data;
        if (profile_id === riding) refuse('This rider is riding. Finish the ride first.');
        else if (!this.find(profile_id)) refuse(GONE);
        else if (this.profiles.length === 1) {
          refuse("The last rider can't be removed. Add another one first.");
        } else this.profiles = this.profiles.filter(({ id }) => id !== profile_id);
        break;
      }
      default:
        return false;
    }
    this.publish();
    if (added !== null) this.emit({ type: 'profiles.added', data: { profile_id: added } });
    return true;
  }

  private isTaken(name: string, except?: string): boolean {
    return this.profiles.some(
      (p) => p.id !== except && p.name.toLowerCase() === name.toLowerCase(),
    );
  }
}

const taken = (name: string) => `There already is a rider called ${name}.`;
