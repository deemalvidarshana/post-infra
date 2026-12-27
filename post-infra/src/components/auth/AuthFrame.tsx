import Image from 'next/image';
import type { ReactNode } from 'react';
import photo from './auth-studio.webp';
import './auth.css';

export default function AuthFrame({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <div className="sm-auth">
      <section className="sm-auth-side" aria-labelledby="sm-auth-title">
        <div className="sm-auth-stack">
          <div className="sm-auth-brand">
            <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="13" fill="#173e34"/><path d="M12.9 27.1a11.4 11.4 0 0 1 17.9-12.5M35.1 20.9a11.4 11.4 0 0 1-17.9 12.5" fill="none" stroke="#a4e5c4" strokeWidth="3.5" strokeLinecap="round"/><path d="m24 17 1.9 5.1L31 24l-5.1 1.9L24 31l-1.9-5.1L17 24l5.1-1.9Z" fill="#f5ffe9"/><circle cx="34.4" cy="13.6" r="2.7" fill="#a4e5c4"/><circle cx="13.6" cy="34.4" r="2.7" fill="#a4e5c4"/></svg>
            <span>Post-Infra<small>Social Operations</small></span>
          </div>
          <div className="sm-auth-card">
            <header><h1 id="sm-auth-title">{title}</h1><p>{intro}</p></header>
            {children}
          </div>
          <div className="sm-auth-foot">© Post-Infra · Social Operations</div>
        </div>
      </section>
      <aside className="sm-auth-visual" aria-hidden="true">
        <Image src={photo} alt="" fill preload sizes="(max-width: 760px) 1px, 50vw" />
        <div className="sm-auth-visual-caption"><span>POST-INFRA WORKSPACE</span><p>Plan today. Publish on time.</p></div>
      </aside>
    </div>
  );
}

export function AuthGoogleOption() {
  return <>
    <button type="button" className="sm-auth-google" disabled title="Google sign-in is not configured">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
      </svg>
      Continue with Google <small>Unavailable</small>
    </button>
    <div className="sm-auth-separator">or use email</div>
  </>;
}
