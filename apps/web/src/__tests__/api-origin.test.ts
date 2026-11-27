import { resolveApiOrigin } from "@/lib/apiOrigin";
import { createRoomInviteUrl } from "@/lib/roomInvites";

const publicPage = { origin: "https://quiz.example", hostname: "quiz.example", protocol: "https:" };
const localPage = { origin: "http://127.0.0.1:3100", hostname: "127.0.0.1", protocol: "http:" };

it("keeps a public frontend on its own origin when API configuration is missing", () => {
  expect(resolveApiOrigin(undefined, publicPage)).toBe(publicPage.origin);
});
it.each([
  "http://127.0.0.1:4000", "https://localhost:4000", "https://api.localhost", "https://192.168.1.4",
  "https://10.1.2.3", "https://172.16.2.1", "https://169.254.1.2", "https://[::1]", "https://[fd00::1]",
  "https://[::ffff:127.0.0.1]", "https://quiz.local", "http://api.example", "invalid origin",
])("never directs a public frontend to unsafe API origin %s", configured => {
  expect(resolveApiOrigin(configured, publicPage)).toBe(publicPage.origin);
});
it("uses an HTTPS public API origin", () => {
  expect(resolveApiOrigin("https://api.example", publicPage)).toBe("https://api.example");
  expect(resolveApiOrigin("https://fcdn.example", publicPage)).toBe("https://fcdn.example");
});
it("keeps normal loopback development connections", () => {
  expect(resolveApiOrigin(undefined, localPage)).toBe("http://127.0.0.1:4000");
  expect(resolveApiOrigin("http://localhost:3125", localPage)).toBe("http://localhost:3125");
});
it("uses the secure website for the hosted game and preserves other deployments", () => {
  const hosted = { origin: "https://saif-almaarifa.onrender.com", hostname: "saif-almaarifa.onrender.com", protocol: "https:" };
  const api = "https://saif-almaarifa-api.onrender.com";
  const insecure = { ...hosted, origin: "http://saif-almaarifa.onrender.com", protocol: "http:" };
  expect(resolveApiOrigin(api, hosted, hosted.origin)).toBe(hosted.origin);
  expect(resolveApiOrigin(api, insecure, hosted.origin)).toBe(hosted.origin);
  expect(resolveApiOrigin(api, publicPage, hosted.origin)).toBe(api);
  expect(resolveApiOrigin(api, localPage, hosted.origin)).toBe(api);
  expect(resolveApiOrigin(api, hosted, "")).toBe(api);
});
it("shares secure hosted invites and preserves local invite addresses", () => {
  const previous = process.env.NEXT_PUBLIC_GAME_SITE_ORIGIN;
  process.env.NEXT_PUBLIC_GAME_SITE_ORIGIN = "https://saif-almaarifa.onrender.com";
  try {
    expect(createRoomInviteUrl("http://saif-almaarifa.onrender.com", "AB12CD", "ar"))
      .toBe("https://saif-almaarifa.onrender.com/?join=AB12CD&lang=ar");
    expect(createRoomInviteUrl(localPage.origin, "AB12CD", "en")).toBe(`${localPage.origin}/?join=AB12CD&lang=en`);
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_GAME_SITE_ORIGIN;
    else process.env.NEXT_PUBLIC_GAME_SITE_ORIGIN = previous;
  }
});
it("does not assume SSR or a private-network frontend is loopback", () => {
  expect(resolveApiOrigin(undefined)).toBe("");
  expect(resolveApiOrigin(undefined, { ...localPage, hostname: "192.168.1.5", origin: "http://192.168.1.5:3100" })).toBe("http://192.168.1.5:3100");
});
