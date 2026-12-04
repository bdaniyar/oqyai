import { useEffect, useState } from "react";

export type Route = "/" | "/learn" | "/progress";

function current(): Route {
  const path = window.location.pathname;
  return path === "/learn" || path === "/progress" ? path : "/";
}

export function navigate(route: Route, replace = false) {
  if (window.location.pathname === route) return;
  if (replace) window.history.replaceState(null, "", route);
  else window.history.pushState(null, "", route);
  window.dispatchEvent(new Event("oqyai:navigate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(current);
  useEffect(() => {
    const update = () => setRoute(current());
    window.addEventListener("popstate", update);
    window.addEventListener("oqyai:navigate", update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener("oqyai:navigate", update);
    };
  }, []);
  return route;
}
