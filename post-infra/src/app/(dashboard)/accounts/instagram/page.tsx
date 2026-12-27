"use client";
import React from 'react';
import '../facebook/facebook-editorial.css';

export default function InstagramAccountsPage() {
  return (
    <div className="sm-editorial-facebook min-w-0"><section className="sm-account-workspace" style={{ gridTemplateColumns: "minmax(0,1fr)" }} aria-label="Instagram workspace"><div className="sm-fb-main">
      <header className="sm-facebook-heading sm-stitch-heading"><div><p className="sm-fb-kicker">Instagram</p><h1 className="sm-facebook-title">Instagram Accounts</h1></div></header>
      <p className="mt-2 text-sm text-neutral-400">Manage your Instagram business profiles here.</p>
      <section className="sm-account-index mt-4" aria-label="Instagram account status"><div className="px-4 py-12 text-center">
        <span className="material-symbols-outlined text-5xl text-neutral-600 mb-4">photo_camera</span>
        <p className="text-neutral-400">Instagram integration is coming soon.</p>
      </div></section>
    </div></section></div>
  );
}
