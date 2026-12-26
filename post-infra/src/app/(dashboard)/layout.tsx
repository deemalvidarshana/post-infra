import React from 'react';
import './editorial.css';
import './stitch-shell.css';
import { Sidebar } from '@/components/layout/Sidebar';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="sm-workspace sm-editorial flex min-h-screen flex-col bg-background md:flex-row">
      <Sidebar />
      <main className="min-w-0 flex-grow flex-col md:ml-60 md:flex">
        {/* TopNavBar */}
        <header className="glass-header sticky top-0 z-40 flex min-h-14 w-full items-center justify-between gap-3 px-4 font-sans text-sm sm:px-6 md:px-8">
          <div className="flex min-w-0 flex-1 items-center">
            <div className="mr-6 hidden shrink-0 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 lg:block">Post-Infra</div>
            <div className="relative w-full max-w-sm group focus-within:ring-1 focus-within:ring-white/20 rounded-md">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 text-sm">search</span>
              <input 
                className="w-full bg-white/5 border border-white/10 rounded-md py-1.5 pl-9 pr-4 text-white placeholder-neutral-500 focus:outline-none focus:border-primary/50 focus:bg-white/10 transition-all text-sm h-8" 
                placeholder="Search resources..." 
                type="text"
              />
              <div className="absolute right-2 top-1/2 hidden -translate-y-1/2 items-center gap-1 sm:flex">
                <kbd className="px-1.5 py-0.5 bg-white/10 rounded text-[10px] text-neutral-400 font-code border border-white/5">⌘</kbd>
                <kbd className="px-1.5 py-0.5 bg-white/10 rounded text-[10px] text-neutral-400 font-code border border-white/5">K</kbd>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button className="text-neutral-400 hover:text-white transition-colors">
              <span className="material-symbols-outlined">notifications</span>
            </button>
            <button className="text-neutral-400 hover:text-white transition-colors">
              <span className="material-symbols-outlined">help_outline</span>
            </button>
          </div>
        </header>

        {/* Content Canvas */}
        <div className="sm-content-canvas mx-auto w-full min-w-0 max-w-[1560px] flex-1 px-4 py-6 sm:px-6 md:px-8 md:py-8">
          {children}
        </div>
      </main>
    </div>
  );
}
