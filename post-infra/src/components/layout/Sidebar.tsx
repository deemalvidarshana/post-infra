"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import Cookies from 'js-cookie';

const navItems = [
  { name: 'Dashboard', href: '/', icon: 'dashboard' },
  { name: 'Facebook', href: '/accounts/facebook', icon: 'public' },
  { name: 'Instagram', href: '/accounts/instagram', icon: 'photo_camera' },
  { name: 'TikTok', href: '/accounts/tiktok', icon: 'music_note' },
  { name: 'Storage', href: '/storage', icon: 'folder_managed' },
  { name: 'Settings', href: '/settings', icon: 'settings' },
];

export const Sidebar = () => {
  const pathname = usePathname();
  const router = useRouter();
  const stitchView = pathname === '/' || pathname === '/accounts/facebook';

  const mobileDrawer = useRef<HTMLDialogElement>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    mobileDrawer.current?.close();
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) mobileDrawer.current?.close();
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const openDrawer = () => {
    const dialog = mobileDrawer.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    setIsDrawerOpen(true);
  };

  const closeDrawer = () => mobileDrawer.current?.close();

  const handleLogout = () => {
    closeDrawer();
    Cookies.remove('auth_token');
    router.push('/login');
  };

  const renderNavigationLinks = (insideDrawer = false) => navItems.map((item) => {
          const isActive = pathname === item.href || (item.href === '/accounts/facebook' && pathname.startsWith('/accounts/facebook/'));
          
          return (
            <Link 
              key={item.name} 
              href={item.href}
              onClick={insideDrawer ? () => closeDrawer() : undefined}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 py-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 ${
                isActive 
                ? "bg-blue-500/15 font-semibold text-blue-100"
                : "text-slate-300 hover:bg-white/5 hover:text-white"
              }`}
            >
              {stitchView ? <StitchNavIcon name={item.icon} /> : <span className="material-symbols-outlined">{item.icon}</span>}
              {item.name}
              {(item.name === "Instagram" || item.name === "TikTok") && <span className="sm-nav-soon">Soon</span>}
            </Link>
          );
  });

  const renderAccount = () => (
      <div className="border-t border-white/10 px-3 py-2 md:mt-auto md:p-4">
        <div className="flex items-center justify-between gap-2 md:flex-col md:items-stretch">
          <div className="flex items-center gap-2 px-2 py-1 md:rounded-lg md:border md:border-white/10 md:bg-white/5 md:px-3 md:py-2">
            <div className="w-6 h-6 rounded-full bg-surface-container-highest border border-white/10 overflow-hidden">
              <img 
                alt="User Avatar" 
                className="w-full h-full object-cover" 
                src="https://lh3.googleusercontent.com/aida-public/AB6AXuDnn9I2zHGXXlMdio7188CkVMEAawGL-fBBCGasCVwvaxyoW8fOOrSQQuQ4zAou7ICTjHZFEtyiaBPbxNkpZk0EXQMTcH0-BEAaJs0RtOZy2569akntFt-Oomc_3ZbhQAZKYts4Z24MTOvIAmy1lcyOsSkLGoGGPA75Y71vxzJKu2fAbnOCBe-zjZGvey-cvSxXyVlSlk17JQXtcglAqniuZUhpTauzC70y29LeVlRa3mqGdkIxZrVx6YBT55dxBgsZ3NQx10FH5neg" 
              />
            </div>
            <div className="flex flex-col">
              <span className="text-white text-xs font-medium">J. Doe</span>
              <span className="text-neutral-500 text-[10px]">Admin</span>
            </div>
          </div>
          <button 
            onClick={handleLogout}
            className="flex items-center gap-3 px-4 py-2 text-red-400 hover:text-red-300 hover:bg-red-500/5 rounded-lg transition-colors text-xs font-medium"
          >
            {stitchView ? <StitchNavIcon name="logout" /> : <span className="material-symbols-outlined text-sm">logout</span>}
            Logout
          </button>
        </div>
      </div>
  );

  return (
    <>
      <header className="sm-mobile-topbar">
        <button type="button" className="sm-mobile-menu-button" aria-label="Open navigation"
          aria-haspopup="dialog" aria-expanded={isDrawerOpen} aria-controls="sm-mobile-drawer" onClick={openDrawer}>
          <MobileRailIcon />
        </button>
        <div className="sm-mobile-brand"><strong>Post-Infra</strong><span>Social Operations</span></div>
      </header>

      <dialog ref={mobileDrawer} id="sm-mobile-drawer" className="sm-mobile-drawer"
        aria-labelledby="sm-mobile-drawer-title" onClose={() => setIsDrawerOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) closeDrawer(); }}>
        <nav aria-label="Primary navigation" className="sm-editorial-rail glass-nav sm-mobile-drawer-panel">
          <div className="sm-mobile-drawer-heading">
            <div className="sm-mobile-brand"><strong id="sm-mobile-drawer-title">Post-Infra</strong><span>Social Operations</span></div>
            <button type="button" className="sm-mobile-menu-button" aria-label="Close navigation" onClick={closeDrawer}>
              <MobileRailIcon close />
            </button>
          </div>
          <div className="sm-mobile-drawer-links">{renderNavigationLinks(true)}</div>
          <div className="sm-mobile-drawer-account">{renderAccount()}</div>
        </nav>
      </dialog>

    <nav aria-label="Primary navigation" className="sm-desktop-rail sm-editorial-rail glass-nav z-50 flex w-full flex-col pt-3 font-sans text-[13px] antialiased md:fixed md:inset-y-0 md:left-0 md:w-60 md:pt-6">
      <div className="mb-3 px-4 md:mb-7 md:px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-blue-400/25 bg-blue-500/15 text-blue-200">
            <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>rocket_launch</span>
          </div>
          <div>
            <h1 className="text-base font-semibold leading-tight tracking-tight text-white">Post-Infra</h1>
            <p className="mt-0.5 text-[10px] uppercase tracking-wider text-slate-400">Social Operations</p>
          </div>
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto px-3 pb-2 md:mt-2 md:flex-col md:overflow-x-visible md:px-3">
        {renderNavigationLinks()}
      </div>

      {renderAccount()}
    </nav>
    </>
  );
};

function MobileRailIcon({ close = false }: { close?: boolean }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d={close ? "M6 6l12 12M18 6L6 18" : "M4 6h16M4 12h16M4 18h16"} />
  </svg>;
}

function StitchNavIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    dashboard: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
    public: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z",
    photo_camera: "M3 7h4l2-3h6l2 3h4v13H3z M15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
    music_note: "M10 17V5l9-2v13 M10 17a3 3 0 1 1-3-3h3m9 2a3 3 0 1 1-3-3h3",
    folder_managed: "M3 5h7l2 3h9v12H3z",
    settings: "M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2m0-12-2 2m-8 8-2 2m12-6a6 6 0 1 1-12 0 6 6 0 0 1 12 0z",
    logout: "M11 3H4v18h7m-1-9h11m-4-4 4 4-4 4",
  };
  return <svg aria-hidden="true" width="16" height="16" className="shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
