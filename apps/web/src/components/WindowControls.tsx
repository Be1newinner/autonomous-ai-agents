'use client';
import { useEffect, useState } from 'react';
import { bridge, type WindowState } from '@/lib/bridge';
import { Icon } from './icons';

/**
 * Close / minimize / maximize for Crew's frameless desktop window, stacked at the
 * bottom of the sidebar so the window needs no title bar. macOS gets its familiar
 * colored dots (the green one toggles full screen, as natively); Windows and Linux
 * get the usual glyphs. Hidden in a browser or with the system title bar on.
 */
export function WindowControls() {
  const [state, setState] = useState<WindowState | null>(null);
  useEffect(() => {
    const w = bridge()?.window;
    if (!w) return;
    let live = true;
    w.state().then((s) => live && setState(s)).catch(() => undefined);
    const off = w.onState((s) => setState(s));
    return () => {
      live = false;
      off();
    };
  }, []);

  const w = bridge()?.window;
  if (!w || !state?.frameless) return null;
  const act = (a: 'minimize' | 'maximize' | 'close') => () => void w.act(a).catch(() => undefined);

  if (state.platform === 'darwin') {
    const dot = 'no-drag group flex h-5 w-5 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500';
    const inner = 'h-3 w-3 rounded-full border border-black/15';
    return (
      <div className="flex flex-col items-center gap-0.5 pb-1" role="group" aria-label="Window">
        <button type="button" className={dot} onClick={act('close')} title="Close" aria-label="Close window">
          <span className={`${inner} bg-[#ff5f57]`} />
        </button>
        <button type="button" className={dot} onClick={act('minimize')} title="Minimize" aria-label="Minimize window">
          <span className={`${inner} bg-[#febc2e]`} />
        </button>
        <button
          type="button"
          className={dot}
          onClick={act('maximize')}
          title={state.fullScreen ? 'Exit full screen' : 'Enter full screen'}
          aria-label={state.fullScreen ? 'Exit full screen' : 'Enter full screen'}
        >
          <span className={`${inner} bg-[#28c840]`} />
        </button>
      </div>
    );
  }

  const btn =
    'no-drag flex h-7 w-9 items-center justify-center rounded text-muted transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500';
  return (
    <div className="flex flex-col items-center gap-0.5 pb-1" role="group" aria-label="Window">
      <button type="button" className={btn} onClick={act('minimize')} title="Minimize" aria-label="Minimize window">
        <Icon name="winMinimize" size={14} />
      </button>
      <button
        type="button"
        className={btn}
        onClick={act('maximize')}
        title={state.maximized ? 'Restore' : 'Maximize'}
        aria-label={state.maximized ? 'Restore window' : 'Maximize window'}
      >
        <Icon name={state.maximized ? 'winRestore' : 'winMaximize'} size={13} />
      </button>
      <button type="button" className={`${btn} hover:!bg-red-600 hover:!text-white`} onClick={act('close')} title="Close" aria-label="Close window">
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
