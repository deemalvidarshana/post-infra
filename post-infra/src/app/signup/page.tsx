"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import Cookies from 'js-cookie';
import AuthFrame from '../../components/auth/AuthFrame';

export default function SignUpPage() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const response = await fetch('/api/identity/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName, email, password }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        // Store token in cookie (expires in 7 days)
        try { window.localStorage.removeItem("smapi_user_id"); } catch { /* storage may be disabled */ }
        Cookies.set('auth_token', data.token, { expires: 7 });
        router.push('/'); // Redirect to dashboard
      } else {
        setError(data.message || 'Registration failed');
      }
    } catch {
      setError('Could not connect to the server');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame title="Create your account" intro="Set up your Post-Infra workspace.">
      {error && <p role="alert" className="sm-auth-error">{error}</p>}
      <form onSubmit={handleSubmit} className="sm-auth-form">
        <label htmlFor="name">Full Name</label>
        <input id="name" type="text" autoComplete="name" placeholder="Jane Doe" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        <label htmlFor="email">Email Address</label>
        <input id="email" type="email" autoComplete="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="new-password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button type="submit" disabled={loading} className="sm-auth-submit">
          {loading ? 'Creating account…' : 'Sign Up'}
        </button>
      </form>
      <p className="sm-auth-switch">Already have an account? <Link href="/login">Sign in</Link></p>
    </AuthFrame>
  );
}
