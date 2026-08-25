import React, { useState, useEffect } from "react";
import { getCachedAvatarUrl } from "../utils/imageCache";

interface CachedImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  fallback?: React.ReactNode;
}

export const CachedImage: React.FC<CachedImageProps> = ({
  src,
  alt,
  className,
  fallback,
  referrerPolicy = "no-referrer",
  ...props
}) => {
  const [displaySrc, setDisplaySrc] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [hasError, setHasError] = useState<boolean>(false);

  useEffect(() => {
    setHasError(false);
    if (!src) {
      setDisplaySrc("");
      setLoading(false);
      return;
    }

    // If it's already a data URL, we use it directly
    if (src.startsWith("data:")) {
      setDisplaySrc(src);
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);

    getCachedAvatarUrl(src)
      .then((cachedUrl) => {
        if (isMounted) {
          setDisplaySrc(cachedUrl);
          setLoading(false);
        }
      })
      .catch(() => {
        if (isMounted) {
          setDisplaySrc(src);
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [src]);

  if (!src || hasError) {
    if (fallback) {
      return <>{fallback}</>;
    }
    // Generic fallback: elegant circular placeholder with initial
    const initial = alt ? alt.trim().charAt(0).toUpperCase() : "?";
    return (
      <div className="w-full h-full flex items-center justify-center bg-indigo-950 text-indigo-300 font-extrabold text-sm select-none">
        {initial}
      </div>
    );
  }

  // While loading, we can show a fallback if provided
  if (loading && !displaySrc && fallback) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={displaySrc || src}
      alt={alt}
      className={className}
      referrerPolicy={referrerPolicy}
      onError={() => setHasError(true)}
      {...props}
    />
  );
};
