// Works out the trolling score away from the screen, so the chart never stalls.
import { scoreWater, type ScoreInput } from './score';

const worker = self as unknown as Worker;
worker.onmessage = (e: MessageEvent<{ id: number; input: ScoreInput }>) => {
  try {
    const result = scoreWater(e.data.input);
    worker.postMessage({ id: e.data.id, result }, [result.score.buffer, result.zone.buffer]);
  } catch (error) {
    worker.postMessage({ id: e.data.id, error: String(error) });
  }
};
