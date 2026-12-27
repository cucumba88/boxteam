import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** Fades its content in when the section changes. Played by hand, because a
 *  `key` would build the whole grid again just to restart a CSS animation. */
export default function SectionFade({ section, style, children }: { section: string; style?: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const fade = box.current?.animate({ opacity: [0, 1] }, { duration: 160, easing: "ease-out" });
    return () => fade?.cancel();
  }, [section]);
  return (
    <div ref={box} style={style}>
      {children}
    </div>
  );
}
