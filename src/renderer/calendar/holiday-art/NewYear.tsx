import { ParticleCanvas } from './ParticleCanvas';
import { createNewYearScene, wish } from './new-year-scene';

export default function NewYear({ still, year }: { still: boolean; year: string }) {
  return <ParticleCanvas still={still} year={year} label={year + '，' + wish} createScene={createNewYearScene} />;
}
