import { z } from 'zod';
import { getDb } from '@/lib/db';
import { loadMe, meFromRequest } from '@/lib/auth/session';
import { sameOrigin } from '@/lib/live/delivery';
import { importCosts, parseCostText } from '@/lib/live/hedge';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const Body = z.object({
  weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  text: z.string().min(1).max(20000),
  // Preview reads the file and reports what would be stored without saving anything.
  preview: z.boolean().optional(),
});
/** One week of the desk's annualized hedge costs, pasted as supplied. Only stocks held in the book are stored. */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 });
  const id = meFromRequest(request);
  if (!id || !(await loadMe(id))) return Response.json({ error: 'Sign in required' }, { status: 401 });
  const b = Body.safeParse(await request.json().catch(() => null));
  if (!b.success || Number.isNaN(Date.parse(b.data?.weekOf + 'T12:00:00Z')))
    return Response.json({ error: 'Choose the week date and paste the hedge-cost lines' }, { status: 400 });
  const parsed = parseCostText(b.data.text);
  if (!parsed.rows.length)
    return Response.json(
      {
        error: 'No cost lines found. Each line should read like "AMD  Short  -0.8%".',
        invalid: parsed.invalid.slice(0, 5),
      },
      { status: 400 },
    );
  try {
    const db = await getDb();
    if (b.data.preview) {
      // Same filter as the import, without writing.
      const held = await db.asService((q) =>
        q(
          'select distinct h.symbol,h.direction from live_holdings h join live_accounts a on a.id=h.account_id join live_clients c on c.id=a.client_id where h.active and a.active and c.active',
        ),
      );
      const set = new Set(held.map((x) => String(x.symbol) + ':' + String(x.direction)));
      const keep = parsed.rows.filter((r) => set.has(r.symbol + ':' + r.direction));
      return Response.json({
        preview: true,
        read: parsed.rows.length,
        stored: keep.length,
        rows: keep,
        invalid: parsed.invalid.slice(0, 10),
      });
    }
    const r = await importCosts(db, b.data.weekOf, b.data.text);
    return Response.json({ ok: true, ...r, invalid: r.invalid.slice(0, 10), skipped: r.skipped.length });
  } catch {
    return Response.json({ error: 'The hedge costs could not be saved. Please try again.' }, { status: 503 });
  }
}
