export function localDateParts(seconds, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric',hourCycle:'h23' }).formatToParts(new Date(seconds * 1000));
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}

export function firstAtNineAfter(seconds, timeZone) {
  const p = localDateParts(seconds, timeZone);
  const wall = Date.UTC(p.year, p.month, 1, 9);
  let value = wall;
  for (let i=0;i<3;i++) {
    const a = localDateParts(value / 1000, timeZone);
    value += wall - Date.UTC(a.year,a.month-1,a.day,a.hour,a.minute,a.second);
  }
  return value / 1000;
}

/** A one-off, explicitly dated bridge. Current paid coverage is never shortened. */
export function calendarAlignmentPlan(sub, approvedCents, timeZone) {
  if (sub.items.data.length !== 1 || sub.items.has_more) throw Error('Only one monthly item is supported.');
  const item = sub.items.data[0], price = item.price;
  if (price.recurring?.interval !== 'month' || price.recurring.interval_count !== 1 || (item.quantity ?? 1) !== 1) throw Error('Not a simple monthly subscription.');
  if (!['active','past_due'].includes(sub.status) || sub.cancel_at_period_end || sub.cancel_at || sub.pause_collection || sub.pending_update || sub.trial_end > Date.now()/1000) throw Error('Subscription state needs manual review.');
  if (sub.schedule) throw Error('An existing schedule must be reviewed separately.');
  if (sub.collection_method !== 'charge_automatically' || sub.automatic_tax?.enabled || sub.default_tax_rates?.length || sub.discounts?.length || item.discounts?.length || sub.billing_thresholds) throw Error('Nonstandard billing settings need manual review.');
  if (!Number.isInteger(approvedCents) || approvedCents <= 0 || price.unit_amount !== approvedCents || price.currency !== 'cad') throw Error('Stripe price does not match approved CAD tuition.');
  const start = item.current_period_start, end = item.current_period_end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= Date.now()/1000) throw Error('Current billing period is not in the future.');
  if (localDateParts(end,timeZone).day === 1) return null;
  const anchor = firstAtNineAfter(end,timeZone);
  // Match Stripe's normal monthly proration denominator: the natural monthly
  // period starting at the bridge's start. Preserve its local billing time.
  const d = new Date(end*1000), next = new Date(d);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth()+1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(),next.getUTCMonth()+1,0)).getUTCDate();
  next.setUTCDate(Math.min(d.getUTCDate(),lastDay));
  const naturalSeconds = next.getTime()/1000-end;
  const bridgeCents = Math.round(approvedCents*(anchor-end)/naturalSeconds);
  if (!(bridgeCents > 0 && bridgeCents < approvedCents)) throw Error('Invalid bridge amount.');
  const product = typeof price.product === 'string' ? price.product : price.product.id;
  const phaseMeta = { calendar_alignment:'v1', calendar_alignment_bridge_start:String(end), calendar_alignment_bridge_end:String(anchor), calendar_alignment_original_price:price.id };
  const phases = [
    { start_date:start,end_date:end,items:[{price:price.id,quantity:1}],proration_behavior:'none' },
    { start_date:end,end_date:anchor,billing_cycle_anchor:'phase_start',proration_behavior:'none',
      items:[{price_data:{currency:price.currency,product,unit_amount:0,recurring:{interval:'month'}},quantity:1}],
      add_invoice_items:[{price_data:{currency:price.currency,product,unit_amount:bridgeCents},quantity:1,period:{start:{type:'timestamp',timestamp:end},end:{type:'timestamp',timestamp:anchor}}}],
      metadata:{...phaseMeta,calendar_alignment_phase:'bridge'},
    },
    { start_date:anchor,duration:{interval:'month',interval_count:1},items:[{price:price.id,quantity:1}],billing_cycle_anchor:'phase_start',proration_behavior:'none',
      metadata:{calendar_alignment:'v1',calendar_alignment_phase:'normal',calendar_alignment_bridge_start:'',calendar_alignment_bridge_end:'',calendar_alignment_original_price:''},
    },
  ];
  return { start,end,anchor,bridgeCents,approvedCents,priceId:price.id,currency:price.currency,phases };
}
