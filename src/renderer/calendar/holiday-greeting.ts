type GreetingStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function createGreetingHistory(storage: () => GreetingStorage) {
  const shown = new Set<string>();
  const key = (date: string) => 'workday.holiday.seen.' + date;
  return {
    seen(date: string) {
      if (shown.has(date)) return true;
      try { return storage().getItem(key(date)) === '1'; }
      catch { return false; }
    },
    mark(date: string) {
      shown.add(date);
      try { storage().setItem(key(date), '1'); }
      catch { /* The in-memory record still prevents repeats in this window. */ }
    },
  };
}

export const greetingDuration = { ink: 6500, particles: 9500 } as const;
const countdownMs = 5000;

export function scheduleGreeting(still: boolean, count: (seconds: number) => void, close: () => void, format: keyof typeof greetingDuration) {
  let timer: ReturnType<typeof setTimeout>;
  function countdown() {
    const end = Date.now() + countdownMs;
    function tick() {
      const left = end - Date.now();
      if (left <= 0) return close();
      const seconds = Math.ceil(left / 1000);
      count(seconds);
      timer = setTimeout(tick, left - (seconds - 1) * 1000);
    }
    tick();
  }
  if (still) countdown();
  else timer = setTimeout(countdown, greetingDuration[format]);
  return () => clearTimeout(timer);
}
