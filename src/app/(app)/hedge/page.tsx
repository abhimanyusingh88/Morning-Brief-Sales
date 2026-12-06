import { redirect } from 'next/navigation';
import { getMe } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { collectIv, getHedgeView } from '@/lib/live/hedge';
import { PageHeader } from '@/components/ui/page-header';
import { HedgeView } from '@/components/live/hedge-view';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const metadata = { title: 'Implied Vol v/s Hedge Cost' };
export default async function Page() {
  const me = await getMe();
  if (!me) redirect('/login');
  const db = await getDb();
  let view = await getHedgeView(db, me.id);
  // First visit on a fresh database: read today's option chains once so the IV column is never empty.
  if (view.rows.length && !view.rows.some((r) => r.latestIv)) {
    await collectIv(db, new Date(), AbortSignal.timeout(25000)).catch(() => undefined);
    view = await getHedgeView(db, me.id);
  }
  return (
    <div className="-mt-2 space-y-4">
      <PageHeader
        className="pb-4"
        eyebrow="Hedging"
        title="Implied Vol v/s Hedge Cost"
        description="7-day ATM implied vol against the desk's annualized hedge cost for stocks your clients hold. Click a ticker to see its history."
      />
      <HedgeView view={view} />
    </div>
  );
}
