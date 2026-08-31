import { useState } from 'react';
import { api } from '../api';

export function Login({ config, onSignedIn }: { config: { google: boolean; devLogin: boolean }; onSignedIn: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="splash">
      <div className="panel panel--center">
        <h1 className="logo">
          <span className="logo__tile logo__tile--red">R</span>
          <span className="logo__tile logo__tile--blue">u</span>
          <span className="logo__tile logo__tile--yellow">m</span>
          <span className="logo__tile logo__tile--black">m</span>
          <span className="logo__tile logo__tile--red">y</span>
        </h1>
        <p className="muted">Play Rummikub with the people you actually like.</p>

        {config.google ? (
          <a className="btn btn--google" href="/auth/google">
            <GoogleMark /> Sign in with Google
          </a>
        ) : (
          <p className="error">
            Google sign-in is not configured on this server yet (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).
          </p>
        )}

        {config.devLogin && (
          <form
            className="devlogin"
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                await api.devLogin(name || 'Dev Player');
                onSignedIn();
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Could not sign in');
              }
            }}
          >
            <p className="eyebrow">local development</p>
            <div className="row">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
              <button className="btn btn--small" type="submit">
                Play as guest
              </button>
            </div>
          </form>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2.5 24 .5 14.6.5 6.5 5.8 2.6 13.6l7.8 6c1.9-5.7 7.2-10.1 13.6-10.1z" />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.2-.4-4.7H24v9h12.7c-.6 3-2.3 5.6-4.9 7.3l7.6 5.9c4.4-4.1 7.1-10.2 7.1-17.5z" />
      <path fill="#FBBC05" d="M10.4 28.4a14.5 14.5 0 010-8.8l-7.8-6a23.5 23.5 0 000 20.8l7.8-6z" />
      <path fill="#34A853" d="M24 47.5c6.2 0 11.5-2 15.4-5.5l-7.6-5.9c-2.1 1.4-4.8 2.3-7.8 2.3-6.4 0-11.7-4.3-13.6-10.1l-7.8 6C6.5 42.2 14.6 47.5 24 47.5z" />
    </svg>
  );
}
