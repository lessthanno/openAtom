import { apiFetch } from "@/lib/apiUrl";

export class StudioSessionCreateError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "StudioSessionCreateError";
  }
}

export async function createStudioAppSession(input: { message: string }): Promise<{ sid: string }> {
  const response = await apiFetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ buildType: "app", mode: "orchestrate", message: input.message.trim() }),
  });
  const body = (await response.json().catch(() => ({}))) as { session?: { id?: string }; error?: { code?: string; message?: string } };
  if (!response.ok) throw new StudioSessionCreateError(body.error?.message ?? "Could not create the project. Try again.", body.error?.code);
  const sid = body.session?.id;
  if (!sid) throw new StudioSessionCreateError("Could not create the project. Try again.");
  return { sid };
}
