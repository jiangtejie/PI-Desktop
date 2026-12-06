import { useCallback, useEffect, useRef, useState } from "react";

let observer: IntersectionObserver | null = null;
const callbacks = new Map<Element, () => void>();

function sharedObserver(): IntersectionObserver {
  if (observer) return observer;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callback = callbacks.get(entry.target);
        if (!callback) continue;
        callbacks.delete(entry.target);
        observer?.unobserve(entry.target);
        callback();
      }
    },
    { rootMargin: "160px" },
  );
  return observer;
}

/**
 * Arm once when a row approaches the viewport. One shared observer serves every
 * contact row, so a 500-row directory does not create 500 observers; a browser
 * without IntersectionObserver arms immediately. The node detaches on unmount.
 */
export function useVisibleOnce(enabled = true): {
  ref: (node: HTMLElement | null) => void;
  armed: boolean;
} {
  const [armed, setArmed] = useState(false);
  const nodeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!enabled || armed) return;
    const node = nodeRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setArmed(true);
      return;
    }
    const callback = () => setArmed(true);
    callbacks.set(node, callback);
    const shared = sharedObserver();
    shared.observe(node);
    return () => {
      callbacks.delete(node);
      shared.unobserve(node);
    };
  }, [enabled, armed]);

  const ref = useCallback((node: HTMLElement | null) => {
    nodeRef.current = node;
  }, []);

  return { ref, armed };
}
