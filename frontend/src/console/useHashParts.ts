import { useEffect, useState } from "react";

function parseHash(): string[] {
  const raw = location.hash.replace(/^#/, "");
  return raw ? raw.split("/") : [""];
}

export function useHashParts(): string[] {
  const [parts, setParts] = useState<string[]>(parseHash);

  useEffect(() => {
    const sync = () => setParts(parseHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  return parts;
}
