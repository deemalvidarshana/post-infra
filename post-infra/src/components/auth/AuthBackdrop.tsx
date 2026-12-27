import Image from 'next/image';
import photo from './auth-tuscan-creators.webp';

export default function AuthBackdrop() {
  return <aside className="sm-auth-visual" aria-hidden="true">
    <Image src={photo} alt="" fill preload sizes="(max-width: 760px) 1px, 50vw" />
  </aside>;
}
