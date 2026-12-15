'use client';
import type { AgentStatus } from '@crew/shared/types';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export const STATUS: Record<AgentStatus, { label: string; dot: string; text: string }> = {
  stopped: { label: 'Stopped', dot: 'bg-zinc-600', text: 'text-zinc-400' },
  starting: { label: 'Starting', dot: 'bg-sky-400 animate-pulse', text: 'text-sky-300' },
  idle: { label: 'Idle', dot: 'bg-emerald-400', text: 'text-emerald-300' },
  working: { label: 'Working', dot: 'bg-violet-400 animate-pulse', text: 'text-violet-300' },
  'waiting-on-human': { label: 'Needs you', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300' },
  'waiting-on-agent': { label: 'Waiting on teammate', dot: 'bg-cyan-400', text: 'text-cyan-300' },
  'rate-limited': { label: 'Usage limit', dot: 'bg-orange-500 animate-pulse', text: 'text-orange-300' },
  error: { label: 'Error', dot: 'bg-red-500', text: 'text-red-300' },
};

export function StatusDot({ status }: { status: AgentStatus }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS[status].dot}`} />;
}

type Variant = 'primary' | 'ghost' | 'danger' | 'subtle';
const variants: Record<Variant, string> = {
  primary: 'bg-violet-600 hover:bg-violet-500 text-white',
  ghost: 'hover:bg-white/5 text-muted hover:text-fg',
  danger: 'bg-red-600/15 text-red-300 hover:bg-red-600/25',
  subtle: 'bg-white/5 hover:bg-white/10 text-fg',
};

export function Button({
  variant = 'subtle',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={`no-drag inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-40 ${variants[variant]} ${className}`}
    />
  );
}

/** A square button that shows only an icon; `label` is its tooltip and accessible name. */
export function IconButton({
  label,
  className = '',
  active,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...props}
      className={`no-drag inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-white/10 text-fg' : ''} ${className}`}
    />
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={onClose}>
      <div
        className={`flex max-h-[90vh] w-full ${wide ? 'max-w-5xl' : 'max-w-lg'} flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button onClick={onClose} className="text-muted hover:text-fg" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="overflow-auto p-4">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted/70">{hint}</span>}
    </label>
  );
}

export const inputCls =
  'w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-sm outline-none placeholder:text-muted/50 focus:border-violet-500';

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-300">{children}</p>;
}
