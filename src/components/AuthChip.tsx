// The header's account corner: Steam sign-in when signed out, avatar + name
// (linking to your ladder profile) when signed in.
//
// Renders nothing until mounted: the header is part of the prerendered shell,
// and an /api/auth/steam anchor in static HTML would send the build's link
// crawler into the auth flow.

import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { loadMe } from '../lib/auth';
import { signInHref } from '../lib/return-to';
import type { Me } from '../lib/ladder-types';

async function signOut() {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // Cookie clearing failed (offline?) — the reload will show the truth.
  }
  window.location.href = '/';
}

export function AuthChip() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    loadMe().then((m) => alive && setMe(m));
    return () => {
      alive = false;
    };
  }, []);

  if (me === undefined) return null;

  if (!me) {
    return (
      <a className="steam-signin" href={signInHref()}>
        Sign in<span className="signin-long"> through Steam</span>
      </a>
    );
  }

  return (
    <div className="auth-chip">
      {me.openMatchId && (
        <Link to="/ladder/match/$matchId" params={{ matchId: me.openMatchId }} className="match-link">
          Your match
        </Link>
      )}
      {/* Tournaments is in the main nav; this is the way to your own
          matches, like "Your match" for the ladder. */}
      {me.tournamentMatches > 0 && (
        <Link
          to="/tournaments"
          className="match-link t-matches-link"
          title="Your open tournament matches"
          aria-label={`${me.tournamentMatches} open tournament match${me.tournamentMatches === 1 ? '' : 'es'}`}
        >
          <svg viewBox="0 0 16 16" width={13} height={13} aria-hidden="true" fill="currentColor">
            <path d="M4 1h8v1.5h2.5V5a3 3 0 0 1-3 3h-.1A4 4 0 0 1 8.8 10.4V12H11v2H5v-2h2.2v-1.6A4 4 0 0 1 4.6 8h-.1a3 3 0 0 1-3-3V2.5H4V1Zm0 3H3v1a1.5 1.5 0 0 0 1 1.4V4Zm8 0v2.4A1.5 1.5 0 0 0 13 5V4h-1Z" />
          </svg>
          <span className="t-matches-word">Matches</span>
          <span className="nav-count">{me.tournamentMatches}</span>
        </Link>
      )}
      {me.isAdmin && (
        <Link to="/ladder/admin" className="navlink" activeProps={{ className: 'navlink active' }}>
          Admin
        </Link>
      )}
      <Link to="/ladder/player/$steamId" params={{ steamId: me.steamId }} className="auth-me">
        {me.avatarUrl && <img src={me.avatarUrl} alt="" width={22} height={22} />}
        <span>{me.personaName}</span>
      </Link>
      <button type="button" className="linkish" onClick={signOut}>
        Sign out
      </button>
    </div>
  );
}
