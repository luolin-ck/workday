import {useRef,useLayoutEffect} from 'react';
import type {BrowserCommand} from '../../shared/browser';

// A native WebContentsView sits above DOM content. Temporarily remove it whenever
// a dialog or overlapping menu needs the same pixels. This does not release control.
export function useViewport(id: string | undefined, dragging: boolean, send: (command: BrowserCommand)=>void) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !id) return;
    let last = '', frame = 0;
    const update = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const covered = dragging || !rect.width || !rect.height || !!document.querySelector('.workspace[data-resizing-sidebar=true]') ||
        Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],.mantine-Popover-dropdown,.composer-suggestions')).some(element => {
          const box = element.getBoundingClientRect();
          if (!box.width || !box.height || getComputedStyle(element).visibility === 'hidden') return false;
          return element.matches('[role="dialog"],[role="alertdialog"]') ||
            (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top);
        });
      const x = Math.ceil(rect.left), y = Math.ceil(rect.top);
      // A corner notice can remain open. Keep the native page usable above it.
      // offsetTop reflects the fixed card's final position during its entrance animation.
      const card = document.querySelector<HTMLElement>('.update-card');
      const bottom = card && card.offsetLeft < rect.right && card.offsetLeft + card.offsetWidth > rect.left &&
        card.offsetTop + card.offsetHeight > rect.top ? Math.min(rect.bottom, card.offsetTop - 8) : rect.bottom;
      const width = Math.floor(rect.right) - x, height = Math.floor(bottom) - y;
      const command: BrowserCommand = covered || width < 1 || height < 1 ? { type: 'obscure' } : { type: 'bounds', id, x, y, width, height };
      const key = JSON.stringify(command);
      if (last !== key) { last = key; send(command); }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'data-resizing-sidebar'] });
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    update();
    return () => {
      resize.disconnect();
      overlays.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      send({ type: 'obscure' });
    };
  }, [id, dragging, send]);
  return ref;
}
