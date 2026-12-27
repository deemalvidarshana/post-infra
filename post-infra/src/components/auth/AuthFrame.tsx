import Image from 'next/image';
import type { ReactNode } from 'react';
import photo from './auth-countryside.webp';
import './auth.css';

export default function AuthFrame({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <div className="sm-auth">
      <section className="sm-auth-side" aria-labelledby="sm-auth-title">
        <div className="sm-auth-stack">
          <div className="sm-auth-card">
            <div className="sm-auth-brand">
            <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="13" fill="#173e34"/><path d="M12.9 27.1a11.4 11.4 0 0 1 17.9-12.5M35.1 20.9a11.4 11.4 0 0 1-17.9 12.5" fill="none" stroke="#a4e5c4" strokeWidth="3.5" strokeLinecap="round"/><path d="m24 17 1.9 5.1L31 24l-5.1 1.9L24 31l-1.9-5.1L17 24l5.1-1.9Z" fill="#f5ffe9"/><circle cx="34.4" cy="13.6" r="2.7" fill="#a4e5c4"/><circle cx="13.6" cy="34.4" r="2.7" fill="#a4e5c4"/></svg>
            <span>Post-Infra<small>Social Operations</small></span>
            </div>
            <header><h1 id="sm-auth-title">{title}</h1><p>{intro}</p></header>
            {children}
          </div>
          <div className="sm-auth-foot">© Post-Infra · Social Operations</div>
        </div>
      </section>
      <aside className="sm-auth-visual" aria-hidden="true">
        <Image src={photo} alt="" fill preload sizes="(max-width: 760px) 1px, 50vw" />

      </aside>
    </div>
  );
}
