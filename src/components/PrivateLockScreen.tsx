import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { submitPasscodeUnlock } from '../services/privateAuth';

interface PrivateLockScreenProps {
  onUnlocked: () => void;
}

export function PrivateLockScreen({ onUnlocked }: PrivateLockScreenProps) {
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const outcome = await submitPasscodeUnlock(trimmed);
      if (!outcome.ok) {
        setError(outcome.error || 'Incorrect password. Access denied.');
        return;
      }
      onUnlocked();
    } catch {
      setError('Connection error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh w-full bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl p-6 sm:p-7 space-y-6">
        <div className="flex flex-col items-center text-center space-y-3">
          <img
            src="/assets/aistudio/file_0000000034fc8208ae44a8d8764b1d87_2e94becc.png"
            alt="Live Digital BD"
            className="w-16 h-16 rounded-2xl object-contain bg-white border border-slate-700 p-1 shadow-md"
          />
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight text-white">Live Digital BD</h1>
            <p className="text-xs text-slate-400">
              Enter password to continue.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="private-passcode" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <div className="relative flex items-center">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
              <input
                id="private-passcode"
                type={showPasscode ? 'text' : 'password'}
                inputMode="text"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="current-password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter password"
                autoFocus
                className="w-full min-h-[46px] pl-10 pr-11 rounded-xl bg-slate-950 border border-slate-700 focus:border-blue-500 text-sm text-white placeholder:text-slate-500 focus:outline-none tracking-wide"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((v) => !v)}
                aria-label={showPasscode ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-200 transition-colors"
              >
                {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-950/60 border border-rose-900/70 text-xs text-rose-200"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-sm font-semibold text-white transition-colors"
          >
            {submitting ? 'Checking...' : 'Login'}
          </button>
        </form>

        <div className="flex items-start gap-2 rounded-xl bg-slate-950/70 border border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-400">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Stays unlocked for 24 hours on this device after login.
          </span>
        </div>
      </div>
    </div>
  );
}
