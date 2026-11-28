import {buildGridfinity, type Gridfinity} from '@brim/core/gridfinity.ts';

onmessage = async ({data}: MessageEvent<Gridfinity>) => {
  try {
    const positions = await buildGridfinity(data);
    postMessage(positions, {transfer: [positions.buffer]});
  } catch (error) {
    postMessage(error instanceof Error ? error.message : String(error));
  }
};
