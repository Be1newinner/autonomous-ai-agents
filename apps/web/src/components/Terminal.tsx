'use client';
import { useEffect, useRef } from 'react';
import { socket } from '@/lib/hub';

const theme = {
  background: '#0b0d12',
  foreground: '#e6e8ee',
  cursor: '#c4b5fd',
  selectionBackground: '#3b3f5c',
  black: '#1b1e28',
  brightBlack: '#5c6370',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e6e8ee',
};

/**
 * xterm.js view of an agent's PTY in the Hub. Output arrives over the shared
 * WebSocket; keystrokes and resizes go back the same way.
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
      const term = new XTerm({
        fontFamily: 'JetBrains Mono, ui-monospace, Menlo, Consolas, monospace',
        fontSize: 13,
        lineHeight: 1.15,
        cursorBlink: true,
        scrollback: 10_000,
        theme,
        allowProposedApi: false,
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(host.current);

      let lastSize = '';
      const fit = () => {
        try {
          fitAddon.fit();
        } catch {
          return;
        }
        const size = `${term.cols}x${term.rows}`;
        if (size !== lastSize) {
          lastSize = size;
          socket.send({ t: 'pty-resize', agentId, cols: term.cols, rows: term.rows });
        }
      };
      api.current = {
        fit: () => {
          lastSize = '';
          fit();
        },
        focus: () => term.focus(),
      };

      const input = term.onData((data) => socket.send({ t: 'pty-in', agentId, data }));
      const off = socket.onFrame((f) => {
        if (f.t === 'pty-replay' && f.agentId === agentId) {
          term.reset();
          if (f.data) term.write(f.data);
        } else if (f.t === 'pty-out' && f.agentId === agentId) term.write(f.data);
      });
      const unsub = socket.subscribe(`pty:${agentId}`);

      let raf = 0;
      const ro = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(fit);
      });
      ro.observe(host.current);
      fit();

      cleanups.push(() => ro.disconnect(), unsub, off, () => input.dispose(), () => term.dispose());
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
