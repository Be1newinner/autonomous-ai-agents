'use client';
import { useEffect, useRef } from 'react';
import { socket } from '@/lib/hub';
import { onThemeChange, readTheme } from '@/lib/theme';
import { MIN_CONTRAST, terminalTheme } from '@/lib/terminalTheme';

/**
 * xterm.js view of an agent's PTY in the Hub. Output arrives over the shared
 * WebSocket; keystrokes and resizes go back the same way. Its colors follow
 * the app's light or dark theme, live.
 */
export function Terminal({ agentId, running, focused }: { agentId: string; running: boolean; focused?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<{ fit: () => void; focus: () => void } | null>(null);

  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];

    (async () => {
      const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !host.current) return;
      const mode = readTheme();
      const term = new XTerm({
        fontFamily: 'JetBrains Mono, ui-monospace, Menlo, Consolas, monospace',
        fontSize: 13,
        lineHeight: 1.15,
        cursorBlink: true,
        scrollback: 10_000,
        theme: terminalTheme(mode),
        minimumContrastRatio: MIN_CONTRAST[mode],
        allowProposedApi: false,
      });
      const offTheme = onThemeChange((t) => {
        term.options.theme = terminalTheme(t);
        term.options.minimumContrastRatio = MIN_CONTRAST[t];
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(host.current);

      // xterm resizes at once; the PTY only after the size settles. Each PTY resize makes
      // Claude Code redraw, and a burst of them (dragging a divider) leaves stale copies of
      // its screen behind.
      let lastSize = '';
      let sendTimer: ReturnType<typeof setTimeout> | undefined;
      const sendSize = (delay: number) => {
        clearTimeout(sendTimer);
        sendTimer = setTimeout(() => {
          if (disposed) return;
          const size = `${term.cols}x${term.rows}`;
          if (size === lastSize) return;
          lastSize = size;
          socket.send({ t: 'pty-resize', agentId, cols: term.cols, rows: term.rows });
        }, delay);
      };
      const fit = (delay = 150) => {
        try {
          fitAddon.fit();
        } catch {
          return;
        }
        sendSize(delay);
      };
      api.current = {
        fit: () => {
          lastSize = '';
          fit(0);
        },
        focus: () => term.focus(),
      };

      const input = term.onData((data) => socket.send({ t: 'pty-in', agentId, data }));
      const off = socket.onFrame((f) => {
        if (f.t === 'pty-replay' && f.agentId === agentId) {
          term.reset();
          if (f.data) term.write(f.data);
          // A replay follows (re)subscribing, e.g. after the Hub restarted: tell it our size again.
          api.current?.fit();
        } else if (f.t === 'pty-out' && f.agentId === agentId) term.write(f.data);
      });
      const unsub = socket.subscribe(`pty:${agentId}`);

      let raf = 0;
      const ro = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => fit());
      });
      ro.observe(host.current);
      fit();

      cleanups.push(offTheme, () => clearTimeout(sendTimer), () => ro.disconnect(), unsub, off, () => input.dispose(), () => term.dispose());
    })();

    return () => {
      disposed = true;
      api.current = null;
      for (const c of cleanups.reverse()) c();
    };
  }, [agentId]);

  // When the agent (re)starts, tell the new PTY our size.
  useEffect(() => {
    if (running) setTimeout(() => api.current?.fit(), 50);
  }, [running]);

  useEffect(() => {
    if (focused) setTimeout(() => api.current?.focus(), 50);
  }, [focused]);

  return <div ref={host} className="h-full w-full overflow-hidden" />;
}
