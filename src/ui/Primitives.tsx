'use client';

import { Clapperboard, Film, FileText, X } from 'lucide-react';
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Kind } from './model';

export function Brand() {
  return <span className="brand"><span className="brand-icon"><Clapperboard size={17} aria-hidden="true"/></span><span>Дубль</span></span>;
}

export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  const Icon = kind === 'screenplay' ? Clapperboard : kind === 'video' ? Film : FileText;
  return <Icon size={size} aria-hidden="true"/>;
}

export function IconButton({ label, children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...props}>{children}</button>;
}

export function Avatar({ name, src, color }: { name: string; src?: string | null; color?: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('').toUpperCase();
  return (
    <span className="avatar" style={color ? { background: color } : undefined} title={name}>
      {initials}
      {src?.startsWith('https://') && <img src={src} alt="" width={28} height={28} referrerPolicy="no-referrer" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }}/>}
    </span>
  );
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="dialog" aria-label={title} onClose={onClose}>
      <div className="dialog-header"><h2>{title}</h2><IconButton label="Закрыть" onClick={() => dialog.current?.close()}><X size={18}/></IconButton></div>
      {children}
    </dialog>
  );
}

export function EmptyState({ icon, title, detail, action }: { icon: ReactNode; title: string; detail?: string; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><h2>{title}</h2>{detail && <p>{detail}</p>}{action}</div>;
}
