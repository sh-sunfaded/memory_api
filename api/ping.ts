export default async function (req: Request) {
  return new Response(JSON.stringify({
    pong: true,
    hasDb: (process.env.DATABASE_URL ?? "").length > 0,
    node: process.version,
    url: req.url,
  }), { headers: { "content-type": "application/json" } });
}
export const config = { runtime: "nodejs" };
