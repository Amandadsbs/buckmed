import { auth } from "@/lib/firebase/client";

/** fetch for our own API routes, with the signed-in user's token. */
export async function apiFetch(path: string, method = "GET", body?: unknown): Promise<Response> {
    const token = await auth.currentUser?.getIdToken();
    return fetch(path, {
        method,
        headers: {
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

/** Same as apiFetch, but returns the JSON and throws when the answer is an error. */
export async function apiJson<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const res = await apiFetch(path, method, body);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "Falha na requisição.");
    return data as T;
}
