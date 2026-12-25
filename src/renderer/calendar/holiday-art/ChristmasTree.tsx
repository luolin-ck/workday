import { ParticleCanvas } from './ParticleCanvas';
import { createChristmasScene, wish } from './christmas-scene';

export default function ChristmasTree({ still }: { still: boolean }) {
  return <ParticleCanvas still={still} label={wish} createScene={createChristmasScene} />;
}
