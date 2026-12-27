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
      <main className="sm-shell-main min-w-0 flex-grow flex-col md:flex">
        {/* Content Canvas */}
        <div className="sm-content-canvas mx-auto w-full min-w-0 max-w-[1560px] flex-1 px-4 py-6 sm:px-6 md:px-8 md:py-8">
          {children}
        </div>
      </main>
    </div>
  );
}
