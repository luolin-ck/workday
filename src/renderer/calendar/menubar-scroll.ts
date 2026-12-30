import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';

export function agendaListFade({scrollHeight,clientHeight,scrollTop}:Pick<Element,'scrollHeight'|'clientHeight'|'scrollTop'>) {
  if(scrollHeight<=clientHeight+1)return undefined;
  if(scrollTop<=1)return 'bottom';
  return scrollTop+clientHeight>=scrollHeight-1?'top':'both';
}

export function useMenuListFade(list: RefObject<HTMLElement | null>, followEnd = false) {
  const [fade, setFade] = useState<ReturnType<typeof agendaListFade>>();
  const measure = useCallback(() => {
    if (list.current) setFade(agendaListFade(list.current));
  }, [list]);
  const refresh = useCallback(() => {
    // Restoring the user's display density can reflow a newly opened transcript.
    if (followEnd && list.current) list.current.scrollTop = list.current.scrollHeight;
    measure();
  }, [followEnd, list, measure]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(refresh);
    observer.observe(list.current!);
    return () => observer.disconnect();
  }, [list, refresh]);
  return { fade, measure, refresh };
}
