import { useEffect, useState } from 'react';
import { DateTime } from 'luxon';
import { localDate } from '../shared/ui';

// Re-arm on focus as well as midnight: a sleeping laptop may have changed time zones.
export function useLocalDay() {
  const [today, setToday] = useState(localDate);
  useEffect(() => {
    let timer: number;
    function refresh() {
      clearTimeout(timer);
      setToday(localDate());
      const midnight = DateTime.local().plus({ days: 1 }).startOf('day').toMillis();
      timer = window.setTimeout(refresh, Math.max(1, midnight - Date.now()));
    }
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return today;
}
