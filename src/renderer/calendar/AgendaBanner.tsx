import type { WeatherPreference } from '../../shared/types';
import { WeatherBlock } from '../weather/weather';
import { IChingGame } from './IChingGame';
import { InkLandscape } from './InkLandscape';

// Change the featured activity here. Only the game resets when the selected day changes.
const featuredActivity = {
  id: 'iching',
  title: '周易一卦',
  Entry: IChingGame,
  Artwork: InkLandscape,
};

export function AgendaBanner({ date, dayLabel, weatherPreference }: {
  date: string;
  dayLabel: string;
  weatherPreference: WeatherPreference;
}) {
  const { id, title, Entry, Artwork } = featuredActivity;
  return <div className="section-heading day-heading" data-activity={id}>
    <Entry date={date} dayLabel={dayLabel} title={title}><Artwork /></Entry>
    <WeatherBlock date={date} preference={weatherPreference} />
  </div>;
}
