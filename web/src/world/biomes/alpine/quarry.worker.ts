import { atOnce } from '../../slices';
import { carve, type Block } from './carve';

/** Carves massifs away from the page. One message each way per massif. */
self.onmessage = ({ data }: MessageEvent<Block>) => {
  const rock = atOnce(carve(data));
  self.postMessage(rock, { transfer: [rock.position.buffer, rock.normal.buffer, rock.relief.buffer, rock.index.buffer] });
};
