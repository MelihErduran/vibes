import { useState } from 'react';

export interface ArtworkProps {
  url: string | null;
  className: string;
}

/**
 * Album art from Spotify's CDN (the only image host the UI's CSP allows: src/main/security/
 * csp.ts), or a neutral square when there is none or it fails to load. Sent without a Referer:
 * the CDN has no need to know which app asked.
 */
export function Artwork({ url, className }: ArtworkProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url === null || url === failedUrl) {
    return <div className={`${className} art-placeholder`} aria-hidden="true" />;
  }
  return (
    <img
      key={url}
      className={className}
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      decoding="async"
      draggable={false}
      onError={() => {
        setFailedUrl(url);
      }}
    />
  );
}
