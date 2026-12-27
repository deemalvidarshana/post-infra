"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import Cookies from 'js-cookie';
import AuthFrame from '../../components/auth/AuthFrame';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    setSessionExpired(new URLSearchParams(window.location.search).get('reason') === 'session-expired');
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const response = await fetch('/api/identity/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        // Store token in cookie (expires in 7 days)
        try { window.localStorage.removeItem("smapi_user_id"); } catch { /* storage may be disabled */ }
        Cookies.set('auth_token', data.token, { expires: 7 });
        router.push(sessionExpired ? '/accounts/facebook' : '/');
      } else {
        setError(data.message || 'Login failed');
      }
    } catch {
      setError('Could not connect to the server');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame title="Welcome back" intro="Use your work email to sign in.">
      {sessionExpired && !error && <p role="status" className="sm-auth-help">
        Your Post-Infra session expired. Sign in again. Your Facebook Pages are still connected.
      </p>}
      {error && <p role="alert" className="sm-auth-error">{error}</p>}
      <form onSubmit={handleSubmit} className="sm-auth-form">
        <label htmlFor="email">Email Address</label>
        <input id="email" type="email" autoComplete="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="current-password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button type="submit" disabled={loading} className="sm-auth-submit">
          {loading ? 'Signing in…' : 'Sign In'}
        </button>
      </form>
      <p className="sm-auth-help"><a href="#">Forgot password?</a></p>
      <p className="sm-auth-switch">Don&apos;t have an account? <Link href="/signup">Sign up</Link></p>
    </AuthFrame>
  );
}
