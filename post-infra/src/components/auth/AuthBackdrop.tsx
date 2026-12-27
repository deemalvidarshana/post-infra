'use client';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import poster from './auth-tuscany-poster.webp';

export default function AuthBackdrop() {
  const [enabled, setEnabled] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 761px) and (prefers-reduced-motion: no-preference)');
    const sync = () => { setEnabled(media.matches); if (!media.matches) setPlaying(false); };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return (
    <aside className="sm-auth-visual" aria-label="Scenic video">
      <Image src={poster} alt="" fill sizes="(max-width: 760px) 1px, 50vw" />
      {enabled && !failed && <>
        <video ref={ref} src="/auth-tuscany.mp4" autoPlay loop muted playsInline preload="metadata"
          aria-hidden="true" disablePictureInPicture disableRemotePlayback
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => setFailed(true)} />
        <button type="button" className="sm-auth-video-toggle" aria-label={playing ? 'Pause background video' : 'Play background video'}
          onClick={() => { const video = ref.current; if (!video) return; if (video.paused) void video.play().catch(() => setPlaying(false)); else video.pause(); }}>
          <span className="material-symbols-outlined" aria-hidden="true">{playing ? 'pause' : 'play_arrow'}</span>
        </button>
      </>}
    </aside>
  );
}
