export async function GET() {
  return Response.json({
    ok: true,
    service: 'cds-vercel-relay',
    version: '0.12-test',
  });
}
