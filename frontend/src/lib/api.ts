import type { ConsoleScope } from "./types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function detectConsoleScope(): ConsoleScope {
  return location.pathname.startsWith("/admin") ? "admin" : "customer";
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  onUnauthorized = handler;
}

export async function apiFetch<T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
  body?: unknown,
  scope?: ConsoleScope,
): Promise<T> {
  const effectiveScope = scope ?? detectConsoleScope();
  const query = ["/login", "/me", "/logout", "/session"].includes(path)
    ? `?console=${effectiveScope}`
    : "";

  const response = await fetch(`/api${path}${query}`, {
    method,
    cache: "no-store",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (response.status === 401 && path !== "/login" && path !== "/me") {
      onUnauthorized?.();
    }
    const detail =
      payload && typeof payload === "object" && "detail" in payload && typeof payload.detail === "string"
        ? payload.detail
        : `请求失败 · ${response.status}`;
    throw new ApiError(detail, response.status);
  }

  return payload as T;
}
